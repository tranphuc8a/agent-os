import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { apiResultSchema, runControlListSchema, type ApiResult } from "../../src/shared/contracts/index.js";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";
import { command, get } from "./helpers/agentsKit.js";
import {
  chain,
  controlData,
  controlOf,
  endSession,
  launch,
  manualScheduler,
  nodeOf,
  nodeState,
  quiesce,
  readRun,
  rowCount,
  schedulerOf,
  schedulerErrors,
  sessionIdsOf,
  setupScheduler,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

const codeOf = (body: ApiResult<unknown>): string => (body.ok ? "ok" : body.error.code);

describe("workflow.run.pause and workflow.run.resume with a live session", () => {
  it("pause closes the gate with evidence, confirms the control, pauses the run, and touches no process", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(running, "build").sessionId!;

    const res = await controlOf(env, "pause", run.run.runId);
    expect(res.status).toBe(200);
    const result = controlData(res.body);
    expect(result.control).toMatchObject({ operation: "pause", outcome: "confirmed", gateState: "closed" });
    expect(result.control.evidence.every((item) => item.status === "verified" && item.eventId !== undefined)).toBe(true);
    expect(result.gate).toMatchObject({ state: "closed" });
    expect(result.gate.evidence.length).toBeGreaterThan(0);
    expect(result.run.status).toBe("paused");

    await quiesce(env);
    const paused = await readRun(env, run.run.runId);
    expect(paused.run.status).toBe("paused");
    expect(paused.gate.state).toBe("closed");
    expect(paused.controls[0]).toMatchObject({ controlId: result.control.controlId, outcome: "confirmed" });
    expect(paused.activeWork.map((work) => [work.nodeKey, work.nodeState, work.sessionId])).toEqual([["build", "running", sessionId]]);
    expect(nodeState(paused, "build").state).toBe("running");
    expect(env.fake.calls.stop).toEqual([]);
    expect(env.fake.aliveSessionIds()).toEqual([sessionId]);
    const row = env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId) as { lifecycle: string };
    expect(row.lifecycle).toBe("running");
  });

  it("while paused, evidence is still followed but nothing new is dispatched; resume opens the gate and the next node starts", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    controlData((await controlOf(env, "pause", run.run.runId)).body);
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(running, "build").sessionId!);
    const held = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "completed", "the evidence is followed while paused");
    expect(held.run.status).toBe("paused");
    expect(nodeState(held, "review").state).toBe("pending");
    expect(held.activeWork).toEqual([]);
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(1);
    expect(env.fake.calls.start).toHaveLength(1);

    const res = await controlOf(env, "resume", run.run.runId);
    const result = controlData(res.body);
    expect(result.control).toMatchObject({ operation: "resume", outcome: "confirmed", gateState: "open" });
    expect(result.gate.state).toBe("open");
    const resumed = await until(env, run.run.runId, (read) => nodeState(read, "review").state === "running", "review runs after resume");
    expect(resumed.run.status).toBe("running");
    expect(resumed.controls.map((control) => [control.operation, control.outcome])).toEqual([["resume", "confirmed"], ["pause", "confirmed"]]);
    expect(env.fake.calls.start).toHaveLength(2);
    expect(env.fake.calls.stop).toEqual([]);
  });

  it("a replay of the same commandId answers the stored result and writes nothing twice", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const commandId = randomUUID();
    const first = await controlOf(env, "pause", run.run.runId, commandId);
    const before = { controls: rowCount(env, "run_controls"), outcomes: rowCount(env, "run_control_outcomes"), gate: rowCount(env, "run_dispatch_gate_history"), events: env.h.container.journal.latestSeq() };
    const replay = await controlOf(env, "pause", run.run.runId, commandId);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect({ controls: rowCount(env, "run_controls"), outcomes: rowCount(env, "run_control_outcomes"), gate: rowCount(env, "run_dispatch_gate_history"), events: env.h.container.journal.latestSeq() }).toEqual(before);
    const reused = await controlOf(env, "resume", run.run.runId, commandId);
    expect([reused.status, codeOf(reused.body)]).toEqual([409, "COMMAND_ID_REUSED"]);
  });
});

const cancel = (runId: string, extra: Record<string, unknown> = {}) => command(env.h, env.auth, "workflow.run.cancel", { runId, ...extra });

describe("controls outside their allowed states are 409 with a typed code", () => {
  it("a queued run cannot be resumed; a paused run cannot be paused again nor cancelled (it has started)", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const resumeQueued = await controlOf(env, "resume", run.run.runId);
    expect([resumeQueued.status, codeOf(resumeQueued.body)]).toEqual([409, "RUN_NOT_RESUMABLE"]);
    controlData((await controlOf(env, "pause", run.run.runId)).body);
    const pauseAgain = await controlOf(env, "pause", run.run.runId);
    expect([pauseAgain.status, codeOf(pauseAgain.body)]).toEqual([409, "RUN_NOT_PAUSABLE"]);
    expect((await cancel(run.run.runId)).status).toBe(409);
    controlData((await controlOf(env, "resume", run.run.runId)).body);
    const resumeRunning = await controlOf(env, "resume", run.run.runId);
    expect([resumeRunning.status, codeOf(resumeRunning.body)]).toEqual([409, "RUN_NOT_RESUMABLE"]);
  });

  it("a cancelled run can be neither paused nor resumed, an unknown run is 404 and an unknown field is 400", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect((await cancel(run.run.runId)).status).toBe(200);
    const pause = await controlOf(env, "pause", run.run.runId);
    expect([pause.status, codeOf(pause.body)]).toEqual([409, "RUN_NOT_PAUSABLE"]);
    const resume = await controlOf(env, "resume", run.run.runId);
    expect([resume.status, codeOf(resume.body)]).toEqual([409, "RUN_NOT_RESUMABLE"]);
    const missing = await controlOf(env, "pause", randomUUID());
    expect([missing.status, codeOf(missing.body)]).toEqual([404, "RUN_NOT_FOUND"]);
    const unknownField = await command(env.h, env.auth, "workflow.run.pause", { runId: run.run.runId, state: "paused" });
    expect(unknownField.status).toBe(400);
    expect(rowCount(env, "run_controls")).toBe(0);
  });
});

describe("the gate holds dispatch", () => {
  it("a queued run paused before its first dispatch dispatches nothing until it is resumed", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const paused = controlData((await controlOf(env, "pause", run.run.runId)).body);
    expect(paused.run.status).toBe("paused");
    const scheduler = manualScheduler(env);
    scheduler.pass();
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    expect(rowCount(env, "node_attempts")).toBe(0);
    expect(rowCount(env, "sessions")).toBe(0);
    expect(env.fake.calls.start).toEqual([]);
    const held = await readRun(env, run.run.runId);
    expect(held.run.status).toBe("paused");
    expect(held.nodes.map((node) => node.state)).toEqual(["pending", "pending"]);
    controlData((await controlOf(env, "resume", run.run.runId)).body);
    scheduler.pass();
    const going = await readRun(env, run.run.runId);
    expect(going.run.status).toBe("running");
    expect(nodeState(going, "build").state).toBe("queued");
    expect(rowCount(env, "node_attempts")).toBe(1);
  });

  it("a terminal run is never dispatched, however often the scheduler passes", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect((await cancel(run.run.runId)).status).toBe(200);
    const scheduler = manualScheduler(env);
    scheduler.pass();
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    expect(rowCount(env, "node_attempts")).toBe(0);
    expect(rowCount(env, "sessions")).toBe(0);
    expect((await readRun(env, run.run.runId)).run.status).toBe("cancelled");
  });
});

describe("a gate that cannot be verified", () => {
  it("leaves the control unknown and the run where it was; a later pass settles it once the gate can be read", async () => {
    let readable = false;
    const observeGate: GateObserver = (db, runId) => (readable ? readGateObservation(db, runId) : "unknown");
    env = await setupScheduler({ orchestration: { observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const asked = await controlOf(env, "pause", run.run.runId);
    const unknown = controlData(asked.body);
    expect(unknown.control.outcome).toBe("unknown");
    expect(unknown.control.gateState).toBeUndefined();
    expect(unknown.run.status).toBe("running");
    expect(unknown.gate.state).toBe("open");
    expect(unknown.control.evidence.some((item) => item.status === "unknown")).toBe(true);

    const second = await controlOf(env, "pause", run.run.runId);
    expect([second.status, codeOf(second.body)]).toEqual([409, "RUN_NOT_PAUSABLE"]);
    const resume = await controlOf(env, "resume", run.run.runId);
    expect([resume.status, codeOf(resume.body)]).toEqual([409, "RUN_NOT_RESUMABLE"]);

    readable = true;
    schedulerOf(env).wake();
    const settled = await until(env, run.run.runId, (read) => read.controls[0]?.outcome === "confirmed", "the control is confirmed");
    expect(settled.run.status).toBe("paused");
    expect(settled.gate.state).toBe("closed");
    expect(settled.controls[0]).toMatchObject({ operation: "pause", outcome: "confirmed", gateState: "closed" });
  });

  it("a gate observer that throws is `unknown`, never a confirmation", async () => {
    const observeGate: GateObserver = () => {
      throw new Error("cannot read");
    };
    env = await setupScheduler({ ...MANUAL, orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const result = controlData((await controlOf(env, "pause", run.run.runId)).body);
    expect(result.control.outcome).toBe("unknown");
    expect(result.run.status).toBe("queued");
    expect(result.gate.state).toBe("open");
  });
});

describe("the read model of controls", () => {
  it("lists controls newest first with stable cursors, and the run detail shows gate, controls and active work", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const ids: string[] = [];
    for (const operation of ["pause", "resume", "pause", "resume", "pause"] as const) {
      ids.push(controlData((await controlOf(env, operation, run.run.runId)).body).control.controlId);
    }
    const page = async (query: string) => {
      const res = await get(env.h, env.auth, `/api/runs/${run.run.runId}/controls${query}`);
      const parsed = apiResultSchema(runControlListSchema).parse(res.body);
      if (!parsed.ok) throw new Error(parsed.error.code);
      return parsed.data;
    };
    const first = await page("?limit=2");
    expect(first.controls.map((control) => control.controlId)).toEqual([ids[4], ids[3]]);
    expect(first.nextCursor).toBeDefined();
    const second = await page(`?limit=2&cursor=${first.nextCursor}`);
    expect(second.controls.map((control) => control.controlId)).toEqual([ids[2], ids[1]]);
    controlData((await controlOf(env, "resume", run.run.runId)).body);
    const again = await page(`?limit=2&cursor=${first.nextCursor}`);
    expect(again.controls.map((control) => control.controlId)).toEqual([ids[2], ids[1]]);
    const last = await page(`?limit=2&cursor=${second.nextCursor}`);
    expect(last.controls.map((control) => control.controlId)).toEqual([ids[0]]);
    expect(last.nextCursor).toBeUndefined();
    const bad = await get(env.h, env.auth, `/api/runs/${run.run.runId}/controls?cursor=abc`);
    expect(bad.status).toBe(400);
    const missing = await get(env.h, env.auth, `/api/runs/${randomUUID()}/controls`);
    expect(missing.status).toBe(404);

    const detail = await readRun(env, run.run.runId);
    expect(detail.controls).toHaveLength(6);
    expect(detail.gate.state).toBe("open");
    expect(detail.activeWork).toEqual([]);
  });

  it("two nodes at once are shown as active work apart from the run's own state", async () => {
    env = await setupScheduler({ extraTasks: 1 });
    const shape = { nodes: [nodeOf("a", env.taskA, env.agentA), nodeOf("b", env.extraTasks[0]!, env.agentA)], edges: [] };
    const run = await launch(env, shape, { concurrencyLimit: 2 });
    await until(env, run.run.runId, (read) => read.activeWork.length === 2, "both run");
    controlData((await controlOf(env, "pause", run.run.runId)).body);
    const paused = await readRun(env, run.run.runId);
    expect(paused.run.status).toBe("paused");
    expect(paused.activeWork.map((work) => work.nodeKey).sort()).toEqual(["a", "b"]);
    expect(paused.activeWork.every((work) => work.attemptState === "running" || work.attemptState === "pending")).toBe(true);
  });
});
