import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { apiResultSchema, instructionOutcomeSchema, type ApiResult } from "../../src/shared/contracts/index.js";
import type { SessionInstructionPort } from "../../src/server/application/orchestration/index.js";
import { createRunSessionInstruction } from "../../src/server/application/sessions/runInstruction.js";
import { command } from "./helpers/agentsKit.js";
import {
  chain,
  controlOf,
  endSession,
  launch,
  nodeState,
  quiesce,
  rowCount,
  setupScheduler,
  stopOf,
  until,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

const SECRET = "use the staging key sk-test-0000 for the next step";
const codeOf = (body: ApiResult<unknown>): string => (body.ok ? "ok" : body.error.code);

type Mode = { capability: "verified" | "unknown" | "unsupported" };

/** The real sessions port over the harness's supervisor, with the capability the test decides (MOD-01 verifies none yet). */
async function setup(mode: Mode, withPort = true): Promise<{ mode: Mode; runId: string; sessionId: string }> {
  const wired: { real?: SessionInstructionPort } = {};
  const port: SessionInstructionPort = {
    capability: () => mode.capability,
    deliver: (sessionId, message) => {
      if (wired.real === undefined) throw new Error("the port is not wired yet");
      return wired.real.deliver(sessionId, message);
    },
  };
  env = await setupScheduler(withPort ? { orchestration: { instruction: port } } : {});
  wired.real = createRunSessionInstruction({ db: env.h.container.db, supervisor: env.h.container.sessions.supervisor });
  const run = await launch(env, chain(env), { concurrencyLimit: 1 });
  const runId = run.run.runId;
  const running = await until(env, runId, (read) => nodeState(read, "build").state === "running", "build runs");
  return { mode, runId, sessionId: nodeState(running, "build").sessionId! };
}

const waitUntilWaiting = async (sessionId: string): Promise<void> => {
  env.fake.state(sessionId, "waiting");
  const { vi } = await import("vitest");
  await vi.waitFor(
    () => {
      const row = env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId) as { lifecycle: string };
      expect(row.lifecycle).toBe("waiting");
    },
    { timeout: 15_000, interval: 10 },
  );
};

const instruct = (runId: string, nodeKey: string, message: string, commandId: string = randomUUID()) =>
  command(env.h, env.auth, "workflow.node.instruct", { runId, nodeKey, message }, commandId);

const instructionRows = () =>
  env.h.container.db.prepare("SELECT * FROM node_instructions ORDER BY seq").all() as {
    delivery: string;
    content_sha256: string;
    length: number;
    evidence_json: string;
    attempt_id: string;
    session_id: string;
  }[];

describe("workflow.node.instruct (WO-014)", () => {
  it("verified capability and a waiting session: the text is sent once, the record keeps a hash and length, never the text", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    await waitUntilWaiting(sessionId);
    const res = await instruct(runId, "build", SECRET);
    expect(res.status).toBe(200);
    const parsed = apiResultSchema(instructionOutcomeSchema).parse(res.body);
    expect(parsed.ok && parsed.data).toMatchObject({ runId, nodeKey: "build", sessionId, delivery: "sent", length: SECRET.length });
    expect(env.fake.calls.send.map((call) => call.text)).toEqual([SECRET]);
    const rows = instructionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ delivery: "sent", length: SECRET.length, session_id: sessionId });
    expect(rows[0]!.content_sha256).toMatch(/^[0-9a-f]{64}$/);
    const everything = JSON.stringify([
      res.body,
      rows,
      env.h.container.db.prepare("SELECT payload_json FROM events").all(),
      env.h.container.db.prepare("SELECT * FROM commands").all(),
      
    ]);
    expect(everything).not.toContain("sk-test-0000");
    expect(everything).not.toContain("staging key");
  });

  it("unverified or unsupported capability, or no port at all: 409 CAPABILITY_UNVERIFIED, nothing sent, nothing recorded", async () => {
    for (const capability of ["unknown", "unsupported"] as const) {
      const { runId, sessionId } = await setup({ capability });
      await waitUntilWaiting(sessionId);
      const recorded = () => env.h.container.db.prepare("SELECT count(*) AS n FROM events WHERE event_type = 'NodeInstructionRecorded'").get() as { n: number };
      const res = await instruct(runId, "build", SECRET);
      expect([res.status, codeOf(res.body)]).toEqual([409, "CAPABILITY_UNVERIFIED"]);
      expect(env.fake.calls.send).toHaveLength(0);
      expect(rowCount(env, "node_instructions")).toBe(0);
      expect(recorded().n).toBe(0);
      await env.cleanup();
    }
    const { runId, sessionId } = await setup({ capability: "verified" }, false);
    await waitUntilWaiting(sessionId);
    const res = await instruct(runId, "build", SECRET);
    expect([res.status, codeOf(res.body)]).toEqual([409, "CAPABILITY_UNVERIFIED"]);
    expect(env.fake.calls.send).toHaveLength(0);
  });

  it("the real sessions port never claims a verified capability (MOD-01 has no send evidence)", async () => {
    env = await setupScheduler();
    const port = createRunSessionInstruction({ db: env.h.container.db, supervisor: env.h.container.sessions.supervisor });
    expect(port.capability(randomUUID())).toBe("unknown");
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    await waitUntilWaiting(nodeState(running, "build").sessionId!);
    const res = await instruct(run.run.runId, "build", SECRET);
    expect([res.status, codeOf(res.body)]).toEqual([409, "CAPABILITY_UNVERIFIED"]);
    expect(env.fake.calls.send).toHaveLength(0);
  });

  it("a session that is not waiting does not take input: 409 NODE_INSTRUCTION_NOT_ACCEPTED, nothing sent or recorded", async () => {
    const { runId } = await setup({ capability: "verified" });
    const res = await instruct(runId, "build", SECRET);
    expect([res.status, codeOf(res.body)]).toEqual([409, "NODE_INSTRUCTION_NOT_ACCEPTED"]);
    expect(env.fake.calls.send).toHaveLength(0);
    expect(rowCount(env, "node_instructions")).toBe(0);
  });

  it("the runtime refusing the message is recorded as failed (verified refusal); an unexpected error as unknown with unverified evidence", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    await waitUntilWaiting(sessionId);
    env.fake.sendMode = "reject";
    const failed = apiResultSchema(instructionOutcomeSchema).parse((await instruct(runId, "build", SECRET)).body);
    expect(failed.ok && failed.data.delivery).toBe("failed");
    const supervisor = env.h.container.sessions.supervisor;
    const original = supervisor.send.bind(supervisor);
    supervisor.send = () => Promise.reject(new Error("socket closed"));
    const unknown = apiResultSchema(instructionOutcomeSchema).parse((await instruct(runId, "build", SECRET)).body);
    supervisor.send = original;
    expect(unknown.ok && unknown.data.delivery).toBe("unknown");
    expect(unknown.ok && unknown.data.evidence.every((item) => item.status !== "verified")).toBe(true);
    expect(instructionRows().map((row) => row.delivery)).toEqual(["failed", "unknown"]);
  });

  it("is idempotent by commandId: a replay sends nothing again and records nothing again", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    await waitUntilWaiting(sessionId);
    const commandId = randomUUID();
    const first = await instruct(runId, "build", SECRET, commandId);
    const replay = await instruct(runId, "build", SECRET, commandId);
    expect(replay.body).toEqual(first.body);
    expect(env.fake.calls.send).toHaveLength(1);
    expect(rowCount(env, "node_instructions")).toBe(1);
  });

  it("rejects an empty, blank, oversized or control-laden message and unknown fields with 400; unknown run or node with 404", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    await waitUntilWaiting(sessionId);
    for (const message of ["", "   ", "x".repeat(4001), "bad\u0000text"]) {
      const res = await instruct(runId, "build", message);
      expect([res.status, codeOf(res.body)]).toEqual([400, "VALIDATION_FAILED"]);
    }
    const extra = await command(env.h, env.auth, "workflow.node.instruct", { runId, nodeKey: "build", message: "ok", sessionId }, randomUUID());
    expect(extra.status).toBe(400);
    const noNode = await instruct(runId, "ghost", "ok");
    expect([noNode.status, codeOf(noNode.body)]).toEqual([404, "NODE_NOT_FOUND"]);
    const noRun = await instruct(randomUUID(), "build", "ok");
    expect(noRun.status).toBe(404);
    expect(env.fake.calls.send).toHaveLength(0);
    expect(rowCount(env, "node_instructions")).toBe(0);
  });

  it("a node without a live attempt (not started yet) and a finished run take no instruction", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    const waitingNode = await instruct(runId, "review", "ok");
    expect([waitingNode.status, codeOf(waitingNode.body)]).toEqual([409, "NODE_INSTRUCTION_NOT_ACCEPTED"]);
    await waitUntilWaiting(sessionId);
    expect((await stopOf(env, runId)).status).toBe(200);
    await endSession(env, sessionId, "stopped");
    await until(env, runId, (read) => read.run.status === "cancelled", "the run is cancelled");
    const ended = await instruct(runId, "build", "ok");
    expect([ended.status, codeOf(ended.body)]).toEqual([409, "NODE_INSTRUCTION_NOT_ACCEPTED"]);
    expect(env.fake.calls.send).toHaveLength(0);
    expect(rowCount(env, "node_instructions")).toBe(0);
  });

  it("the same request arriving twice at once sends the message once: one record, the same answer", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    await waitUntilWaiting(sessionId);
    const original = env.fake.send.bind(env.fake);
    env.fake.send = async (handle, text) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return original(handle, text);
    };
    const commandId = randomUUID();
    const [first, second] = await Promise.all([instruct(runId, "build", SECRET, commandId), instruct(runId, "build", SECRET, commandId)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toEqual(first.body);
    expect(env.fake.calls.send).toHaveLength(1);
    expect(rowCount(env, "node_instructions")).toBe(1);
    const late = await instruct(runId, "build", SECRET, commandId);
    expect(late.body).toEqual(first.body);
    expect(env.fake.calls.send).toHaveLength(1);
    const other = await instruct(runId, "build", SECRET);
    expect(other.status).toBe(200);
    expect(env.fake.calls.send).toHaveLength(2);
  });

  it("a run the user paused, or is stopping, takes no instruction: 409, nothing sent, nothing recorded", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    await waitUntilWaiting(sessionId);
    expect((await controlOf(env, "pause", runId)).status).toBe(200);
    const paused = await instruct(runId, "build", SECRET);
    expect([paused.status, codeOf(paused.body)]).toEqual([409, "NODE_INSTRUCTION_NOT_ACCEPTED"]);
    expect((await controlOf(env, "resume", runId)).status).toBe(200);
    env.fake.stopMode = "unknown";
    expect((await stopOf(env, runId)).status).toBe(200);
    await quiesce(env);
    const stopping = await instruct(runId, "build", SECRET);
    expect([stopping.status, codeOf(stopping.body)]).toEqual([409, "NODE_INSTRUCTION_NOT_ACCEPTED"]);
    expect(stopping.body.ok ? "" : stopping.body.error.message).toContain("stopped");
    expect(env.fake.calls.send).toHaveLength(0);
    expect(rowCount(env, "node_instructions")).toBe(0);
  });

  it("the DB refuses a `sent` record without verified evidence and makes the table append-only", async () => {
    const { runId, sessionId } = await setup({ capability: "verified" });
    await waitUntilWaiting(sessionId);
    await instruct(runId, "build", SECRET);
    const db = env.h.container.db;
    const row = db.prepare("SELECT * FROM node_instructions").get() as Record<string, unknown>;
    const insert = (overrides: Record<string, unknown>) => {
      const next = { ...row, ...overrides };
      delete next.seq;
      const columns = Object.keys(next);
      db.prepare(`INSERT INTO node_instructions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(next));
    };
    const unverified = JSON.stringify([{ source: "session", occurredAt: "2026-01-01T00:00:00Z", status: "unknown" }]);
    expect(() => insert({ instruction_id: randomUUID(), evidence_json: unverified })).toThrow(/verified evidence/);
    expect(() => insert({ instruction_id: randomUUID(), delivery: "unknown", evidence_json: unverified })).not.toThrow();
    expect(() => insert({ instruction_id: randomUUID(), event_id: "missing" })).toThrow(/names an event/);
    expect(() => insert({ instruction_id: randomUUID(), session_id: randomUUID() })).toThrow();
    expect(() => db.prepare("UPDATE node_instructions SET length = 1").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM node_instructions").run()).toThrow(/append-only/);
  });
});
