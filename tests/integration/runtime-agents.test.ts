import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDbCapabilityReader } from "../../src/server/application/runtime/capabilityReader.js";
import {
  agentCompatibilityResultSchema,
  apiResultSchema,
} from "../../src/shared/contracts/index.js";
import { makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { createAgent, get } from "./helpers/agentsKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import {
  CLAUDE_OK,
  fakeRuntimeDeps,
  makeExecutable,
  probeRuntime,
  record,
  registerRuntime,
} from "./helpers/runtimeKit.js";
import { createContainer } from "../../src/server/bootstrap/container.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { recordCapabilityEvidence } from "../../src/server/application/runtime/capabilityEvidence.js";

let h: Harness;
let auth: Auth;
let dir: TempDir;
let runtimeId: string;

beforeEach(async () => {
  dir = makeTempDir("agent-os-rtagent-");
  const fake = fakeRuntimeDeps({ "claude-code": { probe: CLAUDE_OK } });
  h = await startHarness({ runtime: fake.deps });
  auth = await h.login();
  runtimeId = (await registerRuntime(h, auth, "claude-code", makeExecutable(dir.root, "claude"))).runtimeId;
});

afterEach(async () => {
  await h.close();
  dir.cleanup();
});

async function compat(agentRuntime: string, query: string) {
  const agent = await createAgent(h, auth, { runtimeId: agentRuntime, name: `Agent ${randomUUID()}` });
  const res = await get(h, auth, `/api/agents/${agent.agentId}/compatibility?runtimeId=${agentRuntime}${query}`);
  const body = apiResultSchema(agentCompatibilityResultSchema).parse(res.body);
  if (!body.ok) throw new Error("expected ok");
  return body.data;
}

describe("MOD-02 compatibility reads MOD-01 evidence", () => {
  it("is unknown for a registered runtime with no evidence, and for ids that are no runtime", async () => {
    expect(await compat(runtimeId, "&start=true&output=true&stop=true")).toMatchObject({ compatible: "unknown" });
    expect(await compat("runtime-a", "&start=true")).toMatchObject({ compatible: "unknown" });
    expect(await compat(randomUUID(), "&start=true")).toMatchObject({ compatible: "unknown" });
  });

  it("is compatible only when every required capability is supported with verified evidence", async () => {
    record(h, runtimeId, "start", "supported");
    expect(await compat(runtimeId, "&start=true")).toMatchObject({ compatible: "compatible" });
    expect(await compat(runtimeId, "&start=true&output=true")).toMatchObject({ compatible: "unknown" });
    record(h, runtimeId, "output", "supported");
    const result = await compat(runtimeId, "&start=true&output=true");
    expect(result.compatible).toBe("compatible");
    expect(result.evidence.some((e) => e.status === "verified")).toBe(true);
  });

  it("is incompatible when a required capability is verified unsupported", async () => {
    record(h, runtimeId, "start", "supported");
    record(h, runtimeId, "stop", "unsupported");
    expect(await compat(runtimeId, "&start=true&stop=true")).toMatchObject({ compatible: "incompatible" });
    expect(await compat(runtimeId, "&start=true")).toMatchObject({ compatible: "compatible" });
  });

  it("does not depend on lifecycle: a probe that fails changes neither evidence nor verdict", async () => {
    record(h, runtimeId, "start", "supported");
    await probeRuntime(h, auth, runtimeId);
    expect(await compat(runtimeId, "&start=true")).toMatchObject({ compatible: "compatible" });
  });
});

describe("createDbCapabilityReader", () => {
  it("maps supported -> verified and unsupported -> unsupported, and reports non-UUID ids as unknown", () => {
    record(h, runtimeId, "start", "supported");
    record(h, runtimeId, "output", "unsupported");
    const reader = createDbCapabilityReader(h.container.db);
    const report = reader.read(runtimeId);
    expect(report.capabilities).toEqual({ start: "verified", output: "unsupported", stop: "unknown" });
    expect(reader.read("runtime-a").capabilities).toEqual({});
  });

  it("treats a stored 'supported' row without a verified reference as unknown (defence in depth)", () => {
    h.container.db
      .prepare(
        `INSERT INTO capability_evidence (runtime_id, capability, state, evidence_json, observed_at, event_id, correlation_id)
         VALUES (?, 'start', 'supported', '[]', '2026-12-05T10:00:00.000Z', 'e', 'c')`,
      )
      .run(runtimeId);
    expect(createDbCapabilityReader(h.container.db).read(runtimeId).capabilities).toEqual({});
  });
});

describe("startup", () => {
  it("never runs a runtime CLI at startup and demotes a persisted ready runtime until the next probe", async () => {
    await h.close();
    const file = path.join(dir.root, "agent-os.db");
    const first = fakeRuntimeDeps({ "claude-code": { probe: CLAUDE_OK } });
    h = await startHarness({ dbPath: file, runtime: first.deps });
    auth = await h.login();
    const id = (await registerRuntime(h, auth, "claude-code", makeExecutable(dir.root, "claude"))).runtimeId;
    await probeRuntime(h, auth, id);
    for (const capability of ["start", "output", "stop"] as const) record(h, id, capability, "supported");
    const ready = h.container.db.prepare("SELECT lifecycle FROM runtimes").get() as { lifecycle: string };
    expect(ready.lifecycle).toBe("ready");
    await h.close();

    const second = fakeRuntimeDeps({ "claude-code": { probe: CLAUDE_OK } });
    const container = createContainer(
      { host: "127.0.0.1", port: 4321, dataDir: dir.root, dbPath: file },
      { runtime: second.deps },
    );
    try {
      expect(container.runtimesNeedingReprobe).toBe(1);
      for (const adapter of Object.values(second.adapters)) {
        expect(adapter.calls).toMatchObject({ discover: 0, readVersion: [], probe: [] });
      }
      const row = container.db.prepare("SELECT lifecycle, probe_state, reason_code FROM runtimes").get();
      expect(row).toEqual({ lifecycle: "unknown", probe_state: null, reason_code: "RUNTIME_REPROBE_REQUIRED" });
      // Evidence from before is kept, but cannot revive `ready` without a new probe.
      withTransaction(container, (tx) =>
        recordCapabilityEvidence(tx, { now: () => new Date().toISOString(), correlationId: randomUUID() }, {
          runtimeId: id,
          capability: "start",
          state: "supported",
          observedAt: new Date().toISOString(),
          evidence: [{ source: "t", occurredAt: new Date().toISOString(), status: "verified" }],
        }),
      );
      expect((container.db.prepare("SELECT lifecycle FROM runtimes").get() as { lifecycle: string }).lifecycle).toBe("unknown");
      expect(createDbCapabilityReader(container.db).read(id).capabilities).toMatchObject({ start: "verified" });
      const checks = container.db.prepare("SELECT check_type FROM runtime_checks ORDER BY rowid").all();
      expect(checks.map((c) => (c as { check_type: string }).check_type)).toEqual([
        "register",
        "probe",
        "capability",
        "restart",
      ]);
    } finally {
      container.close();
    }
  });
});
