import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiResultSchema,
  runtimeVerificationSchema,
  type CapabilityName,
  type RuntimeVerification,
} from "../../src/shared/contracts/index.js";
import type {
  CapabilityVerifier,
  VerificationObservation,
} from "../../src/server/application/runtime/capabilityVerifier.js";
import type { CliProbeFacts } from "../../src/server/domain/runtime/lifecycle.js";
import type { RuntimeModuleDeps } from "../../src/server/application/runtime/ports.js";
import { nodeExecutableFs } from "../../src/server/infrastructure/filesystem/executableInspector.js";
import { createFakeAdapters } from "../../src/server/infrastructure/runtime-adapters/fakeAdapter.js";
import { createClaudeCapabilityVerifier } from "../../src/server/infrastructure/runtime-adapters/claudeCapabilityVerifier.js";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { eventually, isGone, makeFakeClaude, type FakeClaude } from "../helpers/claudeKit.js";
import { isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import {
  capabilityResult,
  CLAUDE_OK,
  makeExecutable,
  record,
  registerRuntime,
  run,
} from "./helpers/runtimeKit.js";

const verificationResult = apiResultSchema(runtimeVerificationSchema);
const OPERATION = "runtime.verifyCapabilities";

let h: Harness;
let auth: Auth;
let dir: TempDir;
let tempRoot: string;
let published: StoredEvent[];
let adapters: ReturnType<typeof createFakeAdapters>;

type Boot = {
  scenario?: string;
  verifier?: CapabilityVerifier | "real" | "none";
  verifierOptions?: Parameters<typeof createClaudeCapabilityVerifier>[0];
  probe?: Partial<CliProbeFacts>;
  cost?: number;
};

async function boot(options: Boot = {}): Promise<{ fake: FakeClaude; runtimeId: string; verifier: CapabilityVerifier | undefined }> {
  const fake = makeFakeClaude(dir.root, {
    scenario: options.scenario ?? "ok",
    ...(options.cost === undefined ? {} : { cost: options.cost }),
  });
  adapters = createFakeAdapters({
    "claude-code": { probe: { ...CLAUDE_OK, ...options.probe } },
    "gemini-cli": { probe: { ...CLAUDE_OK } },
  });
  const verifier =
    options.verifier === "none"
      ? undefined
      : options.verifier === undefined || options.verifier === "real"
        ? createClaudeCapabilityVerifier({
            tempRoot,
            stop: { graceMs: 300, verifyTimeoutMs: 5000 },
            ...options.verifierOptions,
          })
        : options.verifier;
  const deps: RuntimeModuleDeps = {
    adapters,
    platform: process.platform,
    files: nodeExecutableFs,
    ...(verifier === undefined ? {} : { verifier }),
  };
  h = await startHarness({ runtime: deps });
  h.container.bus.subscribe((event) => {
    published.push(event);
  });
  auth = await h.login();
  const descriptor = await registerRuntime(h, auth, "claude-code", fake.file);
  return { fake, runtimeId: descriptor.runtimeId, verifier };
}

const verify = (runtimeId: string, commandId?: string, payload: unknown = { runtimeId, acknowledgeCost: true }) =>
  run(h, auth, OPERATION, payload, commandId);

function expectVerification(body: unknown): RuntimeVerification {
  const parsed = verificationResult.parse(body);
  if (!parsed.ok) throw new Error(`expected ok, got ${parsed.error.code}`);
  return parsed.data;
}

const errorCode = (body: unknown): string => {
  const parsed = verificationResult.parse(body);
  if (parsed.ok) throw new Error("expected a failure");
  return parsed.error.code;
};

async function capabilities(runtimeId: string) {
  const res = await h.app.inject({
    method: "GET",
    url: `/api/runtimes/${runtimeId}/capabilities`,
    headers: { host: "127.0.0.1:4321", cookie: auth.cookie },
  });
  const parsed = capabilityResult.parse(res.json());
  if (!parsed.ok) throw new Error("capabilities failed");
  return parsed;
}

const evidenceRows = (runtimeId: string) =>
  h.container.db
    .prepare("SELECT capability, state, note FROM capability_evidence WHERE runtime_id = ? ORDER BY evidence_id")
    .all(runtimeId) as { capability: CapabilityName; state: string; note: string | null }[];

beforeEach(() => {
  dir = makeTempDir("agent-os-verify-");
  tempRoot = path.join(dir.root, "tmp");
  fs.mkdirSync(tempRoot);
  published = [];
});

afterEach(async () => {
  await h.close();
  dir.cleanup();
});

function deferredVerifier(): {
  verifier: CapabilityVerifier;
  verify: ReturnType<typeof vi.fn>;
  release(observation: VerificationObservation): void;
} {
  let release: (observation: VerificationObservation) => void = () => undefined;
  const gate = new Promise<VerificationObservation>((resolve) => {
    release = resolve;
  });
  const verifyFn = vi.fn(() => gate);
  return { verifier: { verify: verifyFn }, verify: verifyFn, release };
}

const allObserved = (costUsd?: number): VerificationObservation => {
  const at = new Date().toISOString();
  const seen = (note: string) => ({ observed: true as const, observedAt: at, note });
  return {
    capabilities: { start: seen("s"), output: seen("o"), stop: seen("p") },
    ...(costUsd === undefined ? {} : { costUsd }),
  };
};

describe.skipIf(isWindows)("runtime.verifyCapabilities: contract", () => {
  it("requires the explicit cost acknowledgement and a strict payload (400)", async () => {
    const { runtimeId } = await boot({ verifier: "none" });
    expect((await verify(runtimeId, undefined, { runtimeId })).status).toBe(400);
    expect((await verify(runtimeId, undefined, { runtimeId, acknowledgeCost: false })).status).toBe(400);
    expect((await verify(runtimeId, undefined, { runtimeId, acknowledgeCost: "true" })).status).toBe(400);
    expect((await verify(runtimeId, undefined, { runtimeId, acknowledgeCost: true, model: "opus" })).status).toBe(400);
    expect((await verify("not-a-uuid", undefined, { runtimeId: "not-a-uuid", acknowledgeCost: true })).status).toBe(400);
    expect(adapters["claude-code"].calls.probe).toEqual([]);
  });

  it("answers 404 for an unknown runtime and refuses kinds that have no CLI to verify without recording anything", async () => {
    const spy = deferredVerifier();
    await boot({ verifier: spy.verifier });
    const missing = await verify(randomUUID());
    expect(missing.status).toBe(404);
    expect(errorCode(missing.body)).toBe("RUNTIME_NOT_FOUND");

    const gemini = makeExecutable(dir.root, "gemini");
    const registered = await registerRuntime(h, auth, "gemini-cli", gemini);
    const res = await verify(registered.runtimeId);
    expect(errorCode(res.body)).toBe("RUNTIME_CAPABILITY_UNKNOWN");
    expect(spy.verify).not.toHaveBeenCalled();
    expect(evidenceRows(registered.runtimeId)).toEqual([]);
    expect(adapters["gemini-cli"].calls.probe).toEqual([]);
  });

  it("refuses with a clear code when this build has no verifier", async () => {
    const { runtimeId } = await boot({ verifier: "none" });
    const res = await verify(runtimeId);
    expect(errorCode(res.body)).toBe("RUNTIME_CAPABILITY_UNKNOWN");
    expect(evidenceRows(runtimeId)).toEqual([]);
  });
});

describe.skipIf(isWindows)("runtime.verifyCapabilities: login gate", () => {
  it.each([
    ["required", "RUNTIME_AUTH_REQUIRED"],
    ["expired", "RUNTIME_AUTH_REQUIRED"],
  ] as const)("a %s login runs nothing: probe recorded, error with the next step", async (authentication, code) => {
    const spy = deferredVerifier();
    const { runtimeId } = await boot({
      verifier: spy.verifier,
      probe: { execution: "ok", authentication, authenticationCheck: "ok" },
    });
    const res = await verify(runtimeId);
    expect(errorCode(res.body)).toBe(code);
    expect(spy.verify).not.toHaveBeenCalled();
    expect(evidenceRows(runtimeId)).toEqual([]);
    const listed = await h.app.inject({
      method: "GET",
      url: "/api/runtimes",
      headers: { host: "127.0.0.1:4321", cookie: auth.cookie },
    });
    expect(listed.json<{ data: { runtimes: { lifecycle: string }[] } }>().data.runtimes[0]?.lifecycle).toBe(
      "authentication_required",
    );
  });

  it("an unreadable login state runs nothing either", async () => {
    const spy = deferredVerifier();
    const { runtimeId } = await boot({
      verifier: spy.verifier,
      probe: { execution: "ok", authentication: "unknown", authenticationCheck: "failed" },
    });
    const res = await verify(runtimeId);
    expect(errorCode(res.body)).toBe("RUNTIME_PROBE_FAILED");
    expect(spy.verify).not.toHaveBeenCalled();
  });

  it("a registered path that stopped being a valid executable runs nothing", async () => {
    const spy = deferredVerifier();
    const { runtimeId, fake } = await boot({ verifier: spy.verifier });
    fs.rmSync(fake.file);
    const res = await verify(runtimeId);
    expect(errorCode(res.body)).toBe("RUNTIME_PATH_NOT_FOUND");
    expect(spy.verify).not.toHaveBeenCalled();
  });
});

describe.skipIf(isWindows)("runtime.verifyCapabilities: a real session through ClaudeSessionRuntime (fake CLI)", { timeout: 60_000 }, () => {
  it("records start/output/stop as supported with verified evidence, makes the runtime ready and reports the cost", async () => {
    const { runtimeId, fake } = await boot({ cost: 0.0123 });
    const res = await verify(runtimeId);
    expect(res.status).toBe(200);
    const data = expectVerification(res.body);
    expect(data).toMatchObject({
      runtimeId,
      lifecycle: "ready",
      capabilities: { start: "supported", output: "supported", stop: "supported" },
      observed: ["start", "output", "stop"],
      costUsd: 0.0123,
    });

    const report = await capabilities(runtimeId);
    expect(report.data.capabilities).toEqual({ start: "supported", output: "supported", stop: "supported" });
    const verifyEvidence = report.data.evidence.filter((ref) => ref.source === "runtime.verify");
    expect(verifyEvidence).toHaveLength(3);
    expect(verifyEvidence.every((ref) => ref.status === "verified")).toBe(true);

    const rows = evidenceRows(runtimeId);
    expect(rows.map((row) => [row.capability, row.state])).toEqual([
      ["start", "supported"],
      ["output", "supported"],
      ["stop", "supported"],
    ]);
    for (const row of rows) expect(row.note).toContain("0.0123 USD");
    expect(rows[0]?.note).toContain("system/init");
    expect(JSON.stringify(rows)).not.toContain("OK #1");

    expect(published.filter((event) => event.eventType === "RuntimeCapabilityRecorded")).toHaveLength(3);
    expect(published.some((event) => event.eventType === "RuntimeLifecycleChanged")).toBe(true);

    const launched = fake.record();
    expect(launched.args).toEqual(
      expect.arrayContaining(["--safe-mode", "--strict-mcp-config", "--max-budget-usd", "0.05"]),
    );
    expect(launched.args[launched.args.indexOf("--model") + 1]).toBe("haiku");
    expect(launched.args[launched.args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(path.dirname(launched.cwd)).toBe(fs.realpathSync(tempRoot));
    expect(isGone(launched.pid)).toBe(true);
    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });

  it("records only what was observed: a turn with no answer text leaves output unknown and the runtime unready", async () => {
    const { runtimeId } = await boot({ scenario: "silent-turn" });
    const data = expectVerification((await verify(runtimeId)).body);
    expect(data.observed).toEqual(["start", "stop"]);
    expect(data.capabilities).toEqual({ start: "supported", output: "unknown", stop: "supported" });
    expect(data.lifecycle).toBe("unready");
    expect(data.reason?.code).toBe("RUNTIME_CAPABILITY_UNKNOWN");
    expect(evidenceRows(runtimeId).map((row) => row.capability)).toEqual(["start", "stop"]);
  });

  it("a turn that never finishes hits the time limit: start and output are kept, stop is not claimed, nothing is left running", async () => {
    const { runtimeId, fake } = await boot({ scenario: "no-result", verifierOptions: { totalTimeoutMs: 800 } });
    const data = expectVerification((await verify(runtimeId)).body);
    expect(data.observed).toEqual(["start", "output"]);
    expect(data.capabilities.stop).toBe("unknown");
    await eventually(() => isGone(fake.pid()), "verification process stopped");
    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });

  it("total failure (no init) records nothing, keeps every earlier state and says so", async () => {
    const { runtimeId } = await boot({ scenario: "no-init", verifierOptions: { initTimeoutMs: 400 } });
    const res = await verify(runtimeId);
    expect(res.status).toBe(422);
    expect(errorCode(res.body)).toBe("RUNTIME_VERIFICATION_FAILED");
    expect(evidenceRows(runtimeId)).toEqual([]);
    expect((await capabilities(runtimeId)).data.capabilities).toEqual({
      start: "unknown",
      output: "unknown",
      stop: "unknown",
    });
    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });

  it("a failed verification never turns an earlier verified capability into unknown or unsupported", async () => {
    const { runtimeId } = await boot({ scenario: "auth-failed" });
    record(h, runtimeId, "start", "supported");
    record(h, runtimeId, "output", "supported");
    record(h, runtimeId, "stop", "supported");
    const before = evidenceRows(runtimeId).length;
    const res = await verify(runtimeId);
    expect(expectVerification(res.body).capabilities.start).toBe("supported");
    const report = (await capabilities(runtimeId)).data.capabilities;
    expect(report).toEqual({ start: "supported", output: "supported", stop: "supported" });
    expect(evidenceRows(runtimeId).filter((row) => row.state === "unsupported")).toEqual([]);
    expect(evidenceRows(runtimeId).length).toBeGreaterThanOrEqual(before);
  });
});

describe.skipIf(isWindows)("runtime.verifyCapabilities: cost control", () => {
  it("allows one verification per runtime at a time and answers 409 to a different command meanwhile", async () => {
    const gate = deferredVerifier();
    const { runtimeId } = await boot({ verifier: gate.verifier });
    const first = verify(runtimeId);
    await eventually(() => gate.verify.mock.calls.length === 1, "verifier started");

    const second = await verify(runtimeId);
    expect(second.status).toBe(409);
    expect(errorCode(second.body)).toBe("RUNTIME_VERIFICATION_IN_PROGRESS");

    gate.release(allObserved(0.01));
    const done = await first;
    expect(expectVerification(done.body).lifecycle).toBe("ready");
    expect(gate.verify).toHaveBeenCalledTimes(1);

    const later = await verify(runtimeId);
    expect(later.status).toBe(200);
  });

  it("a retry of the same commandId while it runs joins the running verification instead of failing or paying twice", async () => {
    const gate = deferredVerifier();
    const { runtimeId } = await boot({ verifier: gate.verifier });
    const commandId = randomUUID();
    const first = verify(runtimeId, commandId);
    await eventually(() => gate.verify.mock.calls.length === 1, "verifier started");
    const retry = verify(runtimeId, commandId);
    gate.release(allObserved(0.02));
    const [a, b] = await Promise.all([first, retry]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(expectVerification(b.body)).toEqual(expectVerification(a.body));
    expect(gate.verify).toHaveBeenCalledTimes(1);
    expect(evidenceRows(runtimeId)).toHaveLength(3);
  });

  it("a replayed commandId returns the stored outcome and does not run (or probe) again", async () => {
    const spy = { verify: vi.fn(() => Promise.resolve(allObserved(0.03))) } satisfies CapabilityVerifier;
    const { runtimeId } = await boot({ verifier: spy });
    const commandId = randomUUID();
    const first = await verify(runtimeId, commandId);
    const probes = adapters["claude-code"].calls.probe.length;
    const replay = await verify(runtimeId, commandId);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect(spy.verify).toHaveBeenCalledTimes(1);
    expect(adapters["claude-code"].calls.probe).toHaveLength(probes);
    expect(evidenceRows(runtimeId)).toHaveLength(3);
  });

  it("a verifier that throws is a failed verification, not a 500, and releases the single-flight lock", async () => {
    const failing = { verify: vi.fn(() => Promise.reject(new Error("boom"))) } satisfies CapabilityVerifier;
    const { runtimeId } = await boot({ verifier: failing });
    const res = await verify(runtimeId);
    expect(errorCode(res.body)).toBe("RUNTIME_VERIFICATION_FAILED");
    const again = await verify(runtimeId);
    expect(errorCode(again.body)).toBe("RUNTIME_VERIFICATION_FAILED");
    expect(failing.verify).toHaveBeenCalledTimes(2);
  });

  it("the cost is only a number in the result and the evidence note, never raw model text", async () => {
    const spy = { verify: vi.fn(() => Promise.resolve(allObserved(0.0456))) } satisfies CapabilityVerifier;
    const { runtimeId } = await boot({ verifier: spy });
    const data = expectVerification((await verify(runtimeId)).body);
    expect(data.costUsd).toBe(0.0456);
    for (const row of evidenceRows(runtimeId)) expect(row.note).toContain("0.0456");
  });
});
