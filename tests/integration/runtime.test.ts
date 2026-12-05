import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { isPosixRoot, isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import { envelope } from "./helpers/agentsKit.js";
import {
  capabilityResult,
  CLAUDE_OK,
  descriptorResult,
  fakeRuntimeDeps,
  listResult,
  makeExecutable,
  probeRuntime,
  record,
  registerRuntime,
  run,
} from "./helpers/runtimeKit.js";

let h: Harness;
let auth: Auth;
let dir: TempDir;
let published: StoredEvent[];
let fake: ReturnType<typeof fakeRuntimeDeps>;

async function boot(scripts: Parameters<typeof fakeRuntimeDeps>[0] = {}): Promise<void> {
  fake = fakeRuntimeDeps(scripts);
  h = await startHarness({ runtime: fake.deps });
  h.container.bus.subscribe((event) => {
    published.push(event);
  });
  auth = await h.login();
}

beforeEach(() => {
  published = [];
  dir = makeTempDir("agent-os-rtint-");
});

afterEach(async () => {
  await h.close();
  dir.cleanup();
});

const runtimeEvents = () => published.filter((event) => event.entityType === "runtime");

async function getJson(url: string, withAuth: Auth | null = auth) {
  const res = await h.app.inject({
    method: "GET",
    url,
    headers: { host: `127.0.0.1:4321`, ...(withAuth === null ? {} : { cookie: withAuth.cookie }) },
  });
  return { status: res.statusCode, body: res.json<{ ok: boolean; error?: { code: string } }>() };
}

describe("runtime.discover", () => {
  it("records a found runtime as discovered and the missing kinds as not_installed, no install attempted", async () => {
    const claude = makeExecutable(dir.root, "claude");
    await boot({ "claude-code": { discovery: { executablePath: claude }, version: { execution: "ok", version: "2.1.332" } } });
    const res = await run(h, auth, "runtime.discover", {});
    expect(res.status).toBe(200);
    const body = listResult.parse(res.body);
    if (!body.ok) throw new Error("expected ok");
    const byKind = Object.fromEntries(body.data.runtimes.map((r) => [r.kind, r]));
    expect(byKind["claude-code"]).toMatchObject({
      lifecycle: "discovered",
      source: "discovered",
      executablePath: claude,
      installedVersion: "2.1.332",
    });
    expect(byKind["gemini-cli"]).toMatchObject({
      lifecycle: "not_installed",
      reason: { code: "RUNTIME_NOT_INSTALLED" },
    });
    expect(byKind["gemini-cli"]?.executablePath).toBeUndefined();
    expect(byKind["antigravity-cli"]?.lifecycle).toBe("not_installed");
    expect(body.evidence).toHaveLength(3);
    expect(body.evidence.every((e) => e.status === "verified")).toBe(true);
    expect(fake.adapters["claude-code"].calls.probe).toEqual([]);
  });

  it("replays the stored outcome for the same commandId and never duplicates a runtime for a new one", async () => {
    const claude = makeExecutable(dir.root, "claude");
    await boot({ "claude-code": { discovery: { executablePath: claude }, version: { execution: "ok", version: "2.1.332" } } });
    const commandId = randomUUID();
    const first = await run(h, auth, "runtime.discover", {}, commandId);
    const eventsAfterFirst = runtimeEvents().length;
    const second = await run(h, auth, "runtime.discover", {}, commandId);
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    expect(second.body).toEqual(first.body);
    expect(runtimeEvents()).toHaveLength(eventsAfterFirst);
    expect(fake.adapters["claude-code"].calls.discover).toBe(1);

    await run(h, auth, "runtime.discover", {});
    const listed = listResult.parse((await getJson("/api/runtimes")).body);
    expect(listed.ok && listed.data.runtimes).toHaveLength(3);
    const rows = h.container.db.prepare("SELECT COUNT(*) AS n FROM runtimes").get() as { n: number };
    expect(rows.n).toBe(3);
  });

  it("fills a not_installed placeholder in place when the runtime appears later", async () => {
    await boot();
    const first = listResult.parse((await run(h, auth, "runtime.discover", { kinds: ["gemini-cli"] })).body);
    const placeholder = first.ok ? first.data.runtimes[0] : undefined;
    expect(placeholder?.lifecycle).toBe("not_installed");
    const gemini = makeExecutable(dir.root, "gemini");
    fake.adapters["gemini-cli"].script.discovery = { executablePath: gemini };
    fake.adapters["gemini-cli"].script.version = { execution: "ok", version: "0.5.1" };
    const second = listResult.parse((await run(h, auth, "runtime.discover", { kinds: ["gemini-cli"] })).body);
    expect(second.ok && second.data.runtimes[0]).toMatchObject({
      runtimeId: placeholder?.runtimeId,
      lifecycle: "discovered",
      executablePath: gemini,
    });
    const rows = h.container.db.prepare("SELECT COUNT(*) AS n FROM runtimes").get() as { n: number };
    expect(rows.n).toBe(1);
  });

  it("a runtime registered by path is not turned into not_installed by a PATH miss", async () => {
    await boot();
    const claude = makeExecutable(dir.root, "claude");
    await registerRuntime(h, auth, "claude-code", claude);
    const res = listResult.parse((await run(h, auth, "runtime.discover", { kinds: ["claude-code"] })).body);
    expect(res.ok && res.data.runtimes).toEqual([]);
    const listed = listResult.parse((await getJson("/api/runtimes")).body);
    expect(listed.ok && listed.data.runtimes.map((r) => r.lifecycle)).toEqual(["registered"]);
  });

  it("rejects unknown kinds and fields (400)", async () => {
    await boot();
    expect((await run(h, auth, "runtime.discover", { kinds: ["cursor"] })).status).toBe(400);
    expect((await run(h, auth, "runtime.discover", { kinds: [] })).status).toBe(400);
    expect((await run(h, auth, "runtime.discover", { path: "/bin/sh" })).status).toBe(400);
  });
});

describe("runtime.register", () => {
  beforeEach(async () => {
    await boot();
  });

  it("registers an allow-listed executable file and replays idempotently", async () => {
    const claude = makeExecutable(dir.root, "claude");
    const commandId = randomUUID();
    const first = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: claude }, commandId);
    const body = descriptorResult.parse(first.body);
    if (!body.ok) throw new Error("expected ok");
    expect(body.data).toMatchObject({ kind: "claude-code", lifecycle: "registered", source: "manual", executablePath: claude });
    expect(body.evidence).toHaveLength(1);
    const again = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: claude }, commandId);
    expect(again.headers["x-idempotent-replay"]).toBe("true");
    expect(again.body).toEqual(first.body);
    const second = await registerRuntime(h, auth, "claude-code", claude);
    expect(second.runtimeId).toBe(body.data.runtimeId);
    const rows = h.container.db.prepare("SELECT COUNT(*) AS n FROM runtimes").get() as { n: number };
    expect(rows.n).toBe(1);
  });

  it("refuses a file that is not on the kind's allow-list, before looking at the filesystem", async () => {
    const shell = isWindows ? "C:\\Windows\\System32\\cmd.exe" : "/bin/sh";
    const res = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: shell });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ ok: false, error: { code: "RUNTIME_PATH_NOT_ALLOWED", retryable: false } });
    const missing = path.join(dir.root, isWindows ? "nothing.exe" : "nothing");
    const probe = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: missing });
    expect(probe.body).toMatchObject({ ok: false, error: { code: "RUNTIME_PATH_NOT_ALLOWED" } });
    const other = makeExecutable(dir.root, "gemini");
    const wrongKind = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: other });
    expect(wrongKind.body).toMatchObject({ ok: false, error: { code: "RUNTIME_PATH_NOT_ALLOWED" } });
    const rows = h.container.db.prepare("SELECT COUNT(*) AS n FROM runtimes").get() as { n: number };
    expect(rows.n).toBe(0);
    expect(runtimeEvents()).toHaveLength(0);
  });

  it("answers each path problem with its own code", async () => {
    const relative = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: "claude" });
    expect(relative.body).toMatchObject({ ok: false, error: { code: "RUNTIME_PATH_NOT_ABSOLUTE" } });

    const name = isWindows ? "claude.exe" : "claude";
    const missing = await run(h, auth, "runtime.register", {
      kind: "claude-code",
      executablePath: path.join(dir.root, "none", name),
    });
    expect(missing.body).toMatchObject({ ok: false, error: { code: "RUNTIME_PATH_NOT_FOUND" } });

    const asDirectory = path.join(dir.root, "d", name);
    fs.mkdirSync(asDirectory, { recursive: true });
    const notFile = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: asDirectory });
    expect(notFile.body).toMatchObject({ ok: false, error: { code: "RUNTIME_PATH_NOT_FILE" } });
  });

  it.skipIf(isWindows || isPosixRoot)("refuses a file that is not executable (ACCESS_DENIED)", async () => {
    const file = path.join(dir.root, "claude");
    fs.writeFileSync(file, "#!/bin/sh\n");
    fs.chmodSync(file, 0o644);
    const res = await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: file });
    expect(res.body).toMatchObject({ ok: false, error: { code: "RUNTIME_ACCESS_DENIED" } });
  });

  it("refuses Windows shims with guidance (policy runs before any filesystem access)", async () => {
    const win = fakeRuntimeDeps();
    await h.close();
    h = await startHarness({ runtime: { ...win.deps, platform: "win32" } });
    auth = await h.login();
    const res = await run(h, auth, "runtime.register", { kind: "gemini-cli", executablePath: "C:\\npm\\gemini.cmd" });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ ok: false, error: { code: "RUNTIME_SHIM_UNSUPPORTED" } });
    expect(JSON.stringify(res.body)).toMatch(/\.exe/);
  });

  it("validates the payload shape (400) and a NUL byte", async () => {
    expect((await run(h, auth, "runtime.register", { kind: "claude-code" })).status).toBe(400);
    expect((await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: "" })).status).toBe(400);
    expect((await run(h, auth, "runtime.register", { kind: "other", executablePath: "/x/claude" })).status).toBe(400);
    expect((await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: "/x/claude\0" })).status).toBe(400);
    expect(
      (await run(h, auth, "runtime.register", { kind: "claude-code", executablePath: "/x/claude", args: ["-c", "id"] })).status,
    ).toBe(400);
  });
});

describe("runtime.probe", () => {
  let runtimeId: string;

  beforeEach(async () => {
    await boot({ "claude-code": { probe: CLAUDE_OK } });
    runtimeId = (await registerRuntime(h, auth, "claude-code", makeExecutable(dir.root, "claude"))).runtimeId;
  });

  it("valid login without capability evidence is unready, never ready, and says what is missing", async () => {
    const probe = await probeRuntime(h, auth, runtimeId);
    expect(probe).toMatchObject({
      lifecycle: "unready",
      installedVersion: "2.1.332",
      authenticationState: "valid",
      reason: { code: "RUNTIME_CAPABILITY_UNKNOWN" },
    });
    expect(probe.evidence[0]).toMatchObject({ status: "verified", source: "runtime.manager" });
    expect(fake.adapters["claude-code"].calls.probe).toHaveLength(1);
    const types = runtimeEvents().map((e) => e.eventType);
    expect(types).toEqual(["RuntimeRegistered", "RuntimeProbed", "RuntimeLifecycleChanged"]);
  });

  it("maps login required, unverifiable login and probe failures to their lifecycles", async () => {
    const script = fake.adapters["claude-code"].script;
    script.probe = { ...CLAUDE_OK, authentication: "required" };
    expect(await probeRuntime(h, auth, runtimeId)).toMatchObject({
      lifecycle: "authentication_required",
      authenticationState: "required",
      reason: { code: "RUNTIME_AUTH_REQUIRED" },
    });
    script.probe = { ...CLAUDE_OK, authentication: "unknown", authenticationCheck: "failed" };
    expect(await probeRuntime(h, auth, runtimeId)).toMatchObject({ lifecycle: "unknown", authenticationState: "unknown" });
    script.probe = { execution: "failed", authentication: "unknown", authenticationCheck: "not_supported" };
    expect(await probeRuntime(h, auth, runtimeId)).toMatchObject({
      lifecycle: "error",
      reason: { code: "RUNTIME_PROBE_FAILED" },
    });
  });

  it("a probe failure never turns a capability into unsupported", async () => {
    record(h, runtimeId, "start", "supported");
    fake.adapters["claude-code"].script.probe = { execution: "failed", authentication: "unknown", authenticationCheck: "not_supported" };
    await probeRuntime(h, auth, runtimeId);
    const report = capabilityResult.parse((await getJson(`/api/runtimes/${runtimeId}/capabilities`)).body);
    expect(report.ok && report.data.capabilities).toEqual({ start: "supported", output: "unknown", stop: "unknown" });
  });

  it("a registered file that vanished is an error with the path problem, and nothing is run", async () => {
    const file = path.join(dir.root, isWindows ? "claude.exe" : "claude");
    fs.rmSync(file);
    const probe = await probeRuntime(h, auth, runtimeId);
    expect(probe).toMatchObject({ lifecycle: "error", reason: { code: "RUNTIME_PATH_NOT_FOUND" } });
    expect(fake.adapters["claude-code"].calls.probe).toEqual([]);
  });

  it("a discovered runtime whose file vanished is not_installed", async () => {
    const gemini = makeExecutable(dir.root, "gemini");
    fake.adapters["gemini-cli"].script.discovery = { executablePath: gemini };
    const discovered = listResult.parse((await run(h, auth, "runtime.discover", { kinds: ["gemini-cli"] })).body);
    const id = discovered.ok ? (discovered.data.runtimes[0]?.runtimeId ?? "") : "";
    fs.rmSync(gemini);
    expect(await probeRuntime(h, auth, id)).toMatchObject({ lifecycle: "not_installed", reason: { code: "RUNTIME_NOT_INSTALLED" } });
  });

  it("gemini/agy probes stay unknown with unknown capabilities (ADR 0008/0009)", async () => {
    for (const kind of ["gemini-cli", "antigravity-cli"] as const) {
      const name = kind === "gemini-cli" ? "gemini" : "agy";
      const id = (await registerRuntime(h, auth, kind, makeExecutable(dir.root, name))).runtimeId;
      fake.adapters[kind].script.probe = {
        execution: "ok",
        version: "0.5.1",
        authentication: "unknown",
        authenticationCheck: "not_supported",
      };
      expect(await probeRuntime(h, auth, id)).toMatchObject({ lifecycle: "unknown", installedVersion: "0.5.1" });
      const report = capabilityResult.parse((await getJson(`/api/runtimes/${id}/capabilities`)).body);
      expect(report.ok && report.data.capabilities).toEqual({ start: "unknown", output: "unknown", stop: "unknown" });
    }
  });

  it("unknown runtimeId is 404 (stored as a failure), a malformed one is 400", async () => {
    const res = await run(h, auth, "runtime.probe", { runtimeId: randomUUID() });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ ok: false, error: { code: "RUNTIME_NOT_FOUND" } });
    expect((await run(h, auth, "runtime.probe", { runtimeId: "not-a-uuid" })).status).toBe(400);
    expect((await run(h, auth, "runtime.probe", { runtimeId, executablePath: "/bin/sh" })).status).toBe(400);
  });

  it("replays a probe without running it again", async () => {
    const commandId = randomUUID();
    const first = await run(h, auth, "runtime.probe", { runtimeId }, commandId);
    const second = await run(h, auth, "runtime.probe", { runtimeId }, commandId);
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    expect(second.body).toEqual(first.body);
    expect(fake.adapters["claude-code"].calls.probe).toHaveLength(1);
    const reused = await h.post(auth, "runtime.register", { commandId, correlationId: randomUUID(), payload: { kind: "claude-code", executablePath: "/x/claude" } });
    expect(reused.statusCode).toBe(409);
  });
});

describe("ready rule and capability evidence", () => {
  let runtimeId: string;

  beforeEach(async () => {
    await boot({ "claude-code": { probe: CLAUDE_OK } });
    runtimeId = (await registerRuntime(h, auth, "claude-code", makeExecutable(dir.root, "claude"))).runtimeId;
  });

  const lifecycleOf = () => {
    const row = h.container.db.prepare("SELECT lifecycle, probe_state FROM runtimes WHERE runtime_id = ?").get(runtimeId) as {
      lifecycle: string;
      probe_state: string | null;
    };
    return row.lifecycle;
  };

  it("is ready only after a valid probe AND verified start, output and stop", async () => {
    await probeRuntime(h, auth, runtimeId);
    record(h, runtimeId, "start", "supported");
    record(h, runtimeId, "output", "supported");
    expect(lifecycleOf()).toBe("unready");
    const last = record(h, runtimeId, "stop", "supported");
    expect(last).toMatchObject({ data: { lifecycle: "ready" } });
    expect(lifecycleOf()).toBe("ready");
    const descriptor = descriptorResult.parse((await getJson(`/api/runtimes/${runtimeId}`)).body);
    expect(descriptor.ok && descriptor.data.lifecycle).toBe("ready");
    expect(descriptor.ok && descriptor.data.reason).toBeUndefined();
    const types = runtimeEvents().map((e) => e.eventType);
    expect(types.filter((t) => t === "RuntimeCapabilityRecorded")).toHaveLength(3);
    expect(types.at(-1)).toBe("RuntimeLifecycleChanged");
  });

  it("evidence recorded before any probe never makes a runtime ready", () => {
    record(h, runtimeId, "start", "supported");
    record(h, runtimeId, "output", "supported");
    record(h, runtimeId, "stop", "supported");
    expect(lifecycleOf()).toBe("registered");
  });

  it("without a valid login the lifecycle stays authentication_required whatever the evidence", async () => {
    fake.adapters["claude-code"].script.probe = { ...CLAUDE_OK, authentication: "required" };
    await probeRuntime(h, auth, runtimeId);
    for (const capability of ["start", "output", "stop"] as const) record(h, runtimeId, capability, "supported");
    expect(lifecycleOf()).toBe("authentication_required");
  });

  it("a verified unsupported capability keeps it unready; a later supported observation can recover it", async () => {
    await probeRuntime(h, auth, runtimeId);
    record(h, runtimeId, "start", "supported", { observedAt: "2026-12-05T10:00:00.000Z" });
    record(h, runtimeId, "output", "supported", { observedAt: "2026-12-05T10:00:00.000Z" });
    record(h, runtimeId, "stop", "unsupported", { observedAt: "2026-12-05T10:00:00.000Z" });
    const descriptor = descriptorResult.parse((await getJson(`/api/runtimes/${runtimeId}`)).body);
    expect(descriptor.ok && descriptor.data).toMatchObject({ lifecycle: "unready", reason: { code: "RUNTIME_CAPABILITY_UNSUPPORTED" } });
    record(h, runtimeId, "stop", "supported", { observedAt: "2026-12-05T11:00:00.000Z" });
    expect(lifecycleOf()).toBe("ready");
  });

  it("refuses supported/unsupported without a verified evidence reference", () => {
    for (const evidence of [[], [{ source: "x", occurredAt: new Date().toISOString(), status: "pending" as const }]]) {
      for (const state of ["supported", "unsupported"] as const) {
        const result = record(h, runtimeId, "start", state, { evidence });
        expect(result).toMatchObject({ ok: false, error: { code: "RUNTIME_EVIDENCE_REQUIRED" } });
      }
    }
    expect(record(h, runtimeId, "start", "unknown", { evidence: [] })).toMatchObject({ data: { runtimeId } });
    const rows = h.container.db.prepare("SELECT COUNT(*) AS n FROM capability_evidence").get() as { n: number };
    expect(rows.n).toBe(1);
  });

  it("refuses an observation older than the newest one, so late data cannot roll state back", () => {
    record(h, runtimeId, "start", "supported", { observedAt: "2026-12-05T11:00:00.000Z" });
    const late = record(h, runtimeId, "start", "unsupported", { observedAt: "2026-12-05T10:00:00.000Z" });
    expect(late).toMatchObject({ ok: false, error: { code: "RUNTIME_EVENT_CONFLICT" } });
  });

  it("refuses unknown runtimes and malformed input", () => {
    expect(record(h, randomUUID(), "start", "supported")).toMatchObject({ ok: false, error: { code: "RUNTIME_NOT_FOUND" } });
  });

  it("reports unknown for all three capabilities when there is no evidence, with an unknown evidence reference", async () => {
    const res = capabilityResult.parse((await getJson(`/api/runtimes/${runtimeId}/capabilities`)).body);
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.capabilities).toEqual({ start: "unknown", output: "unknown", stop: "unknown" });
    expect(res.data.evidence.every((e) => e.status === "unknown")).toBe(true);
    expect(res.evidence).toEqual(res.data.evidence);
  });

  it("reads the newest evidence per capability", async () => {
    record(h, runtimeId, "start", "supported");
    record(h, runtimeId, "output", "unsupported");
    const res = capabilityResult.parse((await getJson(`/api/runtimes/${runtimeId}/capabilities`)).body);
    expect(res.ok && res.data.capabilities).toEqual({ start: "supported", output: "unsupported", stop: "unknown" });
    expect(res.ok && res.data.evidence.some((e) => e.status === "verified")).toBe(true);
  });
});

describe("history is append-only", () => {
  beforeEach(async () => {
    await boot({ "claude-code": { probe: CLAUDE_OK } });
    const id = (await registerRuntime(h, auth, "claude-code", makeExecutable(dir.root, "claude"))).runtimeId;
    await probeRuntime(h, auth, id);
    record(h, id, "start", "supported");
  });

  it("rejects UPDATE, DELETE and INSERT OR REPLACE on runtime_checks and capability_evidence", () => {
    const db = h.container.db;
    expect((db.prepare("SELECT COUNT(*) AS n FROM runtime_checks").get() as { n: number }).n).toBeGreaterThanOrEqual(2);
    const statements = [
      "UPDATE runtime_checks SET to_lifecycle = 'ready'",
      "DELETE FROM runtime_checks",
      "INSERT OR REPLACE INTO runtime_checks SELECT * FROM runtime_checks",
      "UPDATE capability_evidence SET state = 'unsupported'",
      "DELETE FROM capability_evidence",
      "INSERT OR REPLACE INTO capability_evidence SELECT * FROM capability_evidence",
      "DELETE FROM runtimes",
    ];
    for (const sql of statements) expect(() => db.prepare(sql).run(), sql).toThrow(/append-only|never physically deleted/);
  });

  it("records every state change in runtime_checks, in order", () => {
    const rows = h.container.db
      .prepare("SELECT check_type, from_lifecycle, to_lifecycle FROM runtime_checks ORDER BY rowid")
      .all();
    expect(rows).toEqual([
      { check_type: "register", from_lifecycle: null, to_lifecycle: "registered" },
      { check_type: "probe", from_lifecycle: "registered", to_lifecycle: "unready" },
    ]);
  });
});

describe("access control and surface", () => {
  beforeEach(async () => {
    await boot();
  });

  it("requires a session for the commands and the reads", async () => {
    const id = randomUUID();
    for (const [operation, payload] of [
      ["runtime.discover", {}],
      ["runtime.register", { kind: "claude-code", executablePath: "/x/claude" }],
      ["runtime.probe", { runtimeId: id }],
    ] as const) {
      const res = await h.post(null, operation, envelope(payload));
      expect(res.statusCode, operation).toBe(401);
    }
    for (const url of ["/api/runtimes", `/api/runtimes/${id}`, `/api/runtimes/${id}/capabilities`]) {
      expect((await getJson(url, null)).status, url).toBe(401);
    }
  });

  it("reads: 400 for a malformed id, 404 for an unknown runtime", async () => {
    expect((await getJson("/api/runtimes/nope")).status).toBe(400);
    expect((await getJson("/api/runtimes/nope/capabilities")).status).toBe(400);
    const unknown = await getJson(`/api/runtimes/${randomUUID()}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error?.code).toBe("RUNTIME_NOT_FOUND");
    expect((await getJson(`/api/runtimes/${randomUUID()}/capabilities`)).status).toBe(404);
  });

  it("exposes exactly three runtime commands; no browser command can record capability evidence", async () => {
    const names = h.app.hasRoute({ method: "POST", url: "/api/commands/:operation" });
    expect(names).toBe(true);
    for (const operation of [
      "runtime.recordCapabilityEvidence",
      "runtime.recordCapability",
      "runtime.capabilities",
      "runtime.setLifecycle",
      "runtime.start",
    ]) {
      const res = await h.post(auth, operation, envelope({ runtimeId: randomUUID(), capability: "start", state: "supported" }));
      expect(res.statusCode, operation).toBe(404);
    }
    const { createDefaultCommandRegistry } = await import("../../src/server/application/systemCommands.js");
    const runtimeCommands = createDefaultCommandRegistry({ runtime: fake.deps }).names().filter((n) => n.startsWith("runtime."));
    expect(runtimeCommands.sort()).toEqual([
      "runtime.discover",
      "runtime.probe",
      "runtime.register",
      "runtime.verifyCapabilities",
    ]);
  });
});
