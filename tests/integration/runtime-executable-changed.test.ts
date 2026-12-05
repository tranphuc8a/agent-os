import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RUNTIME_EVENT_TYPES } from "../../src/shared/contracts/index.js";
import { latestCapabilities } from "../../src/server/infrastructure/sqlite/runtimeRepository.js";
import { isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import { CLAUDE_OK, fakeRuntimeDeps, probeRuntime, record, registerRuntime } from "./helpers/runtimeKit.js";

let h: Harness;
let auth: Auth;
let dir: TempDir;

beforeEach(async () => {
  dir = makeTempDir("agent-os-exe-changed-");
  h = await startHarness({ runtime: fakeRuntimeDeps({ "claude-code": { probe: CLAUDE_OK } }).deps });
  auth = await h.login();
});

afterEach(async () => {
  await h.close();
  dir.cleanup();
});

function script(body: string): string {
  const file = path.join(dir.root, "claude");
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

const changedEvents = (runtimeId: string) =>
  h.container.db
    .prepare("SELECT event_type, payload_json FROM events WHERE entity_id = ? AND event_type = ?")
    .all(runtimeId, RUNTIME_EVENT_TYPES.executableChanged) as { event_type: string; payload_json: string }[];

const states = (runtimeId: string) => latestCapabilities(h.container.db, runtimeId).states;

async function readyRuntime(file: string) {
  const registered = await registerRuntime(h, auth, "claude-code", file);
  await probeRuntime(h, auth, registered.runtimeId);
  for (const capability of ["start", "output", "stop"] as const) {
    expect(record(h, registered.runtimeId, capability, "supported").ok).not.toBe(false);
  }
  return registered.runtimeId;
}

describe.skipIf(isWindows)("capability evidence of a binary that was replaced", () => {
  it("a probe after the file changed drops supported to unknown and appends an executable_changed event", async () => {
    const file = script("exit 0 # original");
    const runtimeId = await readyRuntime(file);
    expect(states(runtimeId)).toEqual({ start: "supported", output: "supported", stop: "supported" });
    const checksBefore = h.container.db.prepare("SELECT COUNT(*) AS n FROM capability_evidence WHERE runtime_id = ?").get(runtimeId) as { n: number };

    fs.writeFileSync(file, "#!/bin/sh\nexit 0 # replaced by another build, other size\n", { mode: 0o755 });
    const probed = await probeRuntime(h, auth, runtimeId);

    expect(states(runtimeId)).toEqual({ start: "unknown", output: "unknown", stop: "unknown" });
    expect(probed.lifecycle).not.toBe("ready");
    const events = changedEvents(runtimeId);
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]?.payload_json ?? "{}")).toMatchObject({ runtimeId, capabilities: ["start", "output", "stop"] });
    expect(events[0]?.payload_json).not.toContain(dir.root);
    const after = h.container.db.prepare("SELECT COUNT(*) AS n FROM capability_evidence WHERE runtime_id = ?").get(runtimeId) as { n: number };
    expect(after.n).toBe(checksBefore.n + 3);
  });

  it("the old evidence stays in the append-only table; only the newest reading per capability changed", async () => {
    const file = script("exit 0 # original");
    const runtimeId = await readyRuntime(file);
    fs.writeFileSync(file, "#!/bin/sh\nexit 0 # replaced by another build, other size\n", { mode: 0o755 });
    await probeRuntime(h, auth, runtimeId);
    const rows = h.container.db
      .prepare("SELECT capability, state FROM capability_evidence WHERE runtime_id = ? AND capability = 'stop' ORDER BY evidence_id")
      .all(runtimeId);
    expect(rows).toEqual([{ capability: "stop", state: "supported" }, { capability: "stop", state: "unknown" }]);
  });

  it("probing the same file again keeps the evidence and records no executable_changed event", async () => {
    const file = script("exit 0 # original");
    const runtimeId = await readyRuntime(file);
    await probeRuntime(h, auth, runtimeId);
    expect(states(runtimeId)).toEqual({ start: "supported", output: "supported", stop: "supported" });
    expect(changedEvents(runtimeId)).toHaveLength(0);
  });

  it("the first probe of a row that had no pin keeps the evidence (nothing proves the file changed)", async () => {
    const file = script("exit 0 # original");
    const runtimeId = await readyRuntime(file);
    h.container.db.prepare("UPDATE runtimes SET executable_identity = NULL WHERE runtime_id = ?").run(runtimeId);
    await probeRuntime(h, auth, runtimeId);
    expect(states(runtimeId)).toEqual({ start: "supported", output: "supported", stop: "supported" });
    expect(changedEvents(runtimeId)).toHaveLength(0);
  });

  it("a pin written before ctime existed is upgraded by a probe without losing the evidence", async () => {
    const file = script("exit 0 # original");
    const runtimeId = await readyRuntime(file);
    const row = h.container.db.prepare("SELECT executable_identity AS id FROM runtimes WHERE runtime_id = ?").get(runtimeId) as { id: string };
    const legacy = row.id.split(":").slice(0, 4).join(":");
    h.container.db.prepare("UPDATE runtimes SET executable_identity = ? WHERE runtime_id = ?").run(legacy, runtimeId);
    await probeRuntime(h, auth, runtimeId);
    expect(states(runtimeId)).toEqual({ start: "supported", output: "supported", stop: "supported" });
    const after = h.container.db.prepare("SELECT executable_identity AS id FROM runtimes WHERE runtime_id = ?").get(runtimeId) as { id: string };
    expect(after.id).toBe(row.id);
  });

  it("registering a changed file again also drops the old evidence", async () => {
    const file = script("exit 0 # original");
    const runtimeId = await readyRuntime(file);
    fs.writeFileSync(file, "#!/bin/sh\nexit 0 # replaced by another build, other size\n", { mode: 0o755 });
    await registerRuntime(h, auth, "claude-code", file);
    expect(states(runtimeId)).toEqual({ start: "unknown", output: "unknown", stop: "unknown" });
    expect(changedEvents(runtimeId)).toHaveLength(1);
  });
});
