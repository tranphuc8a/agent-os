import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult } from "../../src/shared/contracts/index.js";
import { command } from "./helpers/agentsKit.js";
import {
  chain,
  controlData,
  controlOf,
  endSession,
  launch,
  liveSessionCount,
  manualScheduler,
  nodeOf,
  nodeState,
  quiesce,
  readRun,
  rowCount,
  schedulerErrors,
  setupScheduler,
  stopOf,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";
import { createRunSessionStop } from "../../src/server/application/sessions/runStop.js";
import type { SessionSupervisor } from "../../src/server/application/sessions/sessionSupervisor.js";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";

let env: SchedulerEnv;
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

const codeOf = (body: ApiResult<unknown>): string => (body.ok ? "ok" : body.error.code);
const sessionRow = (sessionId: string) =>
  env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId) as { lifecycle: string };
const stopControls = () => env.h.container.db.prepare("SELECT control_id, origin FROM run_controls WHERE operation = 'stop'").all() as { control_id: string; origin: string }[];

async function runningBuild() {
  const run = await launch(env, chain(env), { concurrencyLimit: 1 });
  const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
  return { runId: run.run.runId, sessionId: nodeState(running, "build").sessionId! };
}

describe("workflow.run.stop with a session that stops", () => {
  it("closes the gate, stops the session through MOD-05 (reason run_stop), and ends the run cancelled only after the attempt ended", async () => {
    env = await setupScheduler();
    const { runId, sessionId } = await runningBuild();
    const res = await stopOf(env, runId, { reason: "no longer needed" });
    expect(res.status).toBe(200);
    const first = controlData(res.body);
    expect(first.control).toMatchObject({ operation: "stop", origin: "user", outcome: "pending" });
    expect(first.control.gateState).toBeUndefined();
    expect(first.gate.state).toBe("closed");
    expect(first.gate.evidence.length).toBeGreaterThan(0);
    expect(first.run.status).not.toBe("cancelled");

    await quiesce(env);
    const done = await readRun(env, runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.history.at(-1)?.cause).toEqual({ kind: "stopped_by_user" });
    expect(done.controls[0]).toMatchObject({ controlId: first.control.controlId, operation: "stop", outcome: "confirmed", gateState: "closed" });
    expect(done.controls[0]?.evidence.every((item) => item.status === "verified" || item.status === "pending")).toBe(true);
    expect(done.nodes.map((node) => node.state)).toEqual(["cancelled", "cancelled"]);
    expect(nodeState(done, "build").attempts.map((attempt) => attempt.state)).toEqual(["cancelled"]);
    expect(done.activeWork).toEqual([]);
    expect(sessionRow(sessionId).lifecycle).toBe("stopped");
    expect(env.fake.calls.stop.map((call) => call.reason)).toEqual(["run_stop"]);
    expect(env.fake.calls.start).toHaveLength(1);
    expect(liveSessionCount(env)).toBe(0);
    expect(rowCount(env, "active_run_tasks")).toBe(0);
    expect(rowCount(env, "active_run_attempts")).toBe(0);
  });

  it("is idempotent by commandId: the replay answers the same and stops nothing twice", async () => {
    env = await setupScheduler();
    const { runId } = await runningBuild();
    const commandId = randomUUID();
    const first = await stopOf(env, runId, { commandId });
    await quiesce(env);
    const stops = env.fake.calls.stop.length;
    const again = await stopOf(env, runId, { commandId });
    expect(again.status).toBe(first.status);
    expect(again.body).toEqual(first.body);
    await quiesce(env);
    expect(env.fake.calls.stop).toHaveLength(stops);
    expect(stopControls()).toHaveLength(1);
  });

  it("a run without a live attempt (queued) is stopped at once: confirmed, cancelled, no session was ever touched", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const res = await stopOf(env, run.run.runId);
    const result = controlData(res.body);
    expect(result.control).toMatchObject({ outcome: "confirmed", gateState: "closed" });
    expect(result.run.status).toBe("cancelled");
    expect(env.fake.calls.stop).toEqual([]);
    expect(rowCount(env, "sessions")).toBe(0);
    expect(rowCount(env, "active_run_tasks")).toBe(0);
  });

  it("a paused run (gate already closed by the pause) is stopped and cancelled", async () => {
    env = await setupScheduler();
    const { runId, sessionId } = await runningBuild();
    controlData((await controlOf(env, "pause", runId)).body);
    const res = await stopOf(env, runId);
    expect(res.status).toBe(200);
    await quiesce(env);
    const done = await readRun(env, runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.controls.map((control) => [control.operation, control.outcome])).toEqual([
      ["stop", "confirmed"],
      ["pause", "confirmed"],
    ]);
    expect(sessionRow(sessionId).lifecycle).toBe("stopped");
  });

  it("never dispatches again once the stop closed the gate, even when a node is ready", async () => {
    env = await setupScheduler();
    const run = await launch(
      env,
      { nodes: [nodeOf("a", env.taskA, env.agentA), nodeOf("b", env.taskB, env.agentB)], edges: [] },
      { concurrencyLimit: 1 },
    );
    await until(env, run.run.runId, (read) => nodeState(read, "a").state === "running", "a runs");
    await stopOf(env, run.run.runId);
    await quiesce(env);
    expect(env.fake.calls.start).toHaveLength(1);
    expect((await readRun(env, run.run.runId)).run.status).toBe("cancelled");
  });
});

describe("workflow.run.stop never claims a stop it has no evidence of", () => {
  it.each(["unknown", "failed", "stopped_without_evidence"] as const)("a runtime that answers %s leaves the control unknown and the run running", async (mode) => {
    env = await setupScheduler();
    const { runId, sessionId } = await runningBuild();
    env.fake.stopMode = mode;
    const res = await stopOf(env, runId);
    expect(res.status).toBe(200);
    await quiesce(env);
    const read = await readRun(env, runId);
    expect(read.controls[0]).toMatchObject({ operation: "stop", outcome: "unknown" });
    expect(read.run.status).not.toBe("cancelled");
    expect(read.gate.state).toBe("closed");
    expect(nodeState(read, "build").state).toBe("running");
    expect(read.activeWork).toHaveLength(1);
    expect(sessionRow(sessionId).lifecycle).toBe("running");
    expect(rowCount(env, "active_run_tasks")).toBe(2);
    expect(env.h.container.db.prepare("SELECT COUNT(*) AS n FROM run_state_history WHERE to_state IN ('cancelled','failed')").get()).toEqual({ n: 0 });
  });

  it("a second request (new commandId) tries the same control again: no second control, and the run ends once the runtime confirms", async () => {
    env = await setupScheduler();
    const { runId, sessionId } = await runningBuild();
    env.fake.stopMode = "unknown";
    const first = controlData((await stopOf(env, runId)).body);
    await quiesce(env);
    expect((await readRun(env, runId)).controls[0]?.outcome).toBe("unknown");
    env.fake.stopMode = "stopped";
    const second = await stopOf(env, runId);
    expect(second.status).toBe(200);
    expect(controlData(second.body).control.controlId).toBe(first.control.controlId);
    await quiesce(env);
    const done = await readRun(env, runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.controls[0]).toMatchObject({ controlId: first.control.controlId, outcome: "confirmed" });
    expect(stopControls()).toHaveLength(1);
    expect(sessionRow(sessionId).lifecycle).toBe("stopped");
  });

  it("an unknown stop is settled by the evidence too: the session ends by itself, the attempt ends, the run is then cancelled", async () => {
    env = await setupScheduler();
    const { runId, sessionId } = await runningBuild();
    env.fake.stopMode = "failed";
    await stopOf(env, runId);
    await quiesce(env);
    expect((await readRun(env, runId)).controls[0]?.outcome).toBe("unknown");
    await endSession(env, sessionId, "failed");
    const done = await until(env, runId, (read) => read.run.status === "cancelled", "the stop is confirmed by the end of the session");
    expect(done.controls[0]).toMatchObject({ outcome: "confirmed" });
    expect(nodeState(done, "build").attempts.map((attempt) => attempt.state)).toEqual(["failed"]);
  });

  it("while the runtime has not answered the stop the control stays pending and the run is not ended", async () => {
    env = await setupScheduler();
    const { runId } = await runningBuild();
    const release = env.fake.holdStop();
    const res = await stopOf(env, runId);
    expect(controlData(res.body).control.outcome).toBe("pending");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const held = await readRun(env, runId);
    expect(held.controls[0]?.outcome).toBe("pending");
    expect(held.run.status).toBe("running");
    expect(held.gate.state).toBe("closed");
    release();
    const done = await until(env, runId, (read) => read.run.status === "cancelled", "the run is cancelled after the answer");
    expect(done.controls[0]?.outcome).toBe("confirmed");
  });

  it("a gate that cannot be verified closed leaves the stop unknown and the run untouched", async () => {
    const observeGate: GateObserver = (db, runId) => (db.prepare("SELECT 1 FROM run_controls WHERE operation = 'stop'").get() === undefined ? readGateObservation(db, runId) : "unknown");
    env = await setupScheduler({ ...MANUAL, orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const res = await stopOf(env, run.run.runId);
    expect(controlData(res.body).control.outcome).toBe("unknown");
    expect((await readRun(env, run.run.runId)).run.status).toBe("queued");
  });
});

describe("workflow.run.stop is a confirmed, typed command", () => {
  it("without confirmed:true nothing is written", async () => {
    env = await setupScheduler();
    const { runId } = await runningBuild();
    const before = { controls: rowCount(env, "run_controls"), events: env.h.container.journal.latestSeq() };
    const res = await stopOf(env, runId, { confirmed: false });
    expect([res.status, codeOf(res.body)]).toEqual([422, "RUN_CONFIRMATION_REQUIRED"]);
    expect({ controls: rowCount(env, "run_controls"), events: env.h.container.journal.latestSeq() }).toEqual(before);
    expect(env.fake.calls.stop).toEqual([]);
  });

  it("refuses an unknown run, an ended run and a run whose pause is still unsettled", async () => {
    env = await setupScheduler(MANUAL);
    const unknown = await stopOf(env, randomUUID());
    expect([unknown.status, codeOf(unknown.body)]).toEqual([404, "RUN_NOT_FOUND"]);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect((await command(env.h, env.auth, "workflow.run.cancel", { runId: run.run.runId })).status).toBe(200);
    const ended = await stopOf(env, run.run.runId);
    expect([ended.status, codeOf(ended.body)]).toEqual([409, "RUN_NOT_STOPPABLE"]);
  });

  it("refuses while a pause has not reached a verdict", async () => {
    const observeGate: GateObserver = () => "unknown";
    env = await setupScheduler({ ...MANUAL, orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect(controlData((await controlOf(env, "pause", run.run.runId)).body).control.outcome).toBe("unknown");
    const res = await stopOf(env, run.run.runId);
    expect([res.status, codeOf(res.body)]).toEqual([409, "RUN_NOT_STOPPABLE"]);
  });

  it("the browser cannot state the outcome: unknown fields are rejected and there is no route that stops a session or a run directly", async () => {
    env = await setupScheduler();
    const { runId, sessionId } = await runningBuild();
    for (const extra of [{ state: "cancelled" }, { outcome: "confirmed" }, { sessionId }, { gateState: "closed" }, { evidence: [] }]) {
      const res = await command(env.h, env.auth, "workflow.run.stop", { runId, confirmed: true, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(rowCount(env, "run_controls")).toBe(0);
    for (const url of [`/api/runs/${runId}/stop`, `/api/runs/${runId}/sessions/${sessionId}/stop`, `/api/run-stop`]) {
      const res = await env.h.app.inject({ method: "POST", url, headers: { host: "127.0.0.1:4321", cookie: env.auth.cookie, "x-csrf-token": env.auth.csrf }, payload: {} });
      expect(res.statusCode, url).toBe(404);
    }
    expect(env.fake.calls.stop).toEqual([]);
  });

  it("the events of a stop carry ids, codes and counts only: no reason text, no path", async () => {
    env = await setupScheduler();
    const { runId } = await runningBuild();
    await stopOf(env, runId, { reason: "SECRET-REASON-TEXT" });
    await quiesce(env);
    const rows = env.h.container.db
      .prepare("SELECT payload_json FROM events WHERE entity_id = ? AND event_type IN ('RunControlRecorded','RunDispatchGateChanged','RunStateChanged')")
      .all(runId) as { payload_json: string }[];
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) {
      expect(row.payload_json).not.toContain("SECRET-REASON-TEXT");
      expect(row.payload_json).not.toContain(env.workspace);
    }
  });
});

describe("the database refuses what the stop must never do", () => {
  it("a stop is confirmed only with no live attempt, and the run fails or is cancelled only with none either", async () => {
    env = await setupScheduler();
    const { runId } = await runningBuild();
    env.fake.stopMode = "unknown";
    await stopOf(env, runId);
    await quiesce(env);
    const db = env.h.container.db;
    const control = db.prepare("SELECT control_id FROM run_controls WHERE operation = 'stop'").get() as { control_id: string };
    const gate = db.prepare("SELECT MAX(step) AS step FROM run_dispatch_gate_history WHERE run_id = ?").get(runId) as { step: number };
    const eventId = (db.prepare("SELECT event_id FROM events LIMIT 1").get() as { event_id: string }).event_id;
    const evidence = JSON.stringify([{ source: "orchestration", occurredAt: "2026-01-01T00:00:00.000Z", status: "verified", eventId }]);
    expect(() =>
      db
        .prepare(
          `INSERT INTO run_control_outcomes (control_id, step, from_outcome, outcome, gate_step, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, 3, 'unknown', 'confirmed', ?, ?, ?, 'c', '2026-01-01T00:00:00.000Z')`,
        )
        .run(control.control_id, gate.step, evidence, eventId),
    ).toThrow(/no attempt of the run is alive/);
    const insertState = (to: string) =>
      db
        .prepare(
          `INSERT INTO run_state_history (run_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, (SELECT MAX(step) + 1 FROM run_state_history WHERE run_id = ?), 'running', ?, 'user', ?, ?, 'c', '2026-01-01T00:00:00.000Z')`,
        )
        .run(runId, runId, to, evidence, eventId);
    expect(() => insertState("failed")).toThrow(/none of its attempts is alive/);
    expect(() => insertState("cancelled")).toThrow(/none of its attempts is alive/);
  });
});

describe("what a stop leaves alone and what it never repeats", () => {
  it("an unknown stop whose gate is still unverifiable stays unknown on every pass: no second outcome, no scheduler error", async () => {
    const observeGate: GateObserver = (db, runId) => (db.prepare("SELECT 1 FROM run_controls WHERE operation = 'stop'").get() === undefined ? readGateObservation(db, runId) : "unknown");
    env = await setupScheduler({ ...MANUAL, orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect(controlData((await stopOf(env, run.run.runId)).body).control.outcome).toBe("unknown");
    const scheduler = manualScheduler(env, {}, observeGate);
    scheduler.pass();
    scheduler.pass();
    await scheduler.idle();
    expect(schedulerErrors(scheduler)).toEqual([]);
    expect(env.h.container.db.prepare("SELECT outcome FROM run_control_outcomes ORDER BY seq").all()).toEqual([{ outcome: "pending" }, { outcome: "unknown" }]);
  });

  it("a node that already completed keeps its state when the run is stopped; only the unfinished nodes are cancelled", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(first, "build").sessionId!);
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "completed" && nodeState(read, "review").state === "running", "review runs");
    expect((await stopOf(env, run.run.runId)).status).toBe(200);
    await quiesce(env);
    const done = await readRun(env, run.run.runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.nodes.map((node) => [node.key, node.state])).toEqual([["build", "completed"], ["review", "cancelled"]]);
  });

  it("the sessions of a stop are asked once, not on every pass; a new request asks them again", async () => {
    env = await setupScheduler(MANUAL);
    let asked = 0;
    const scheduler = manualScheduler(env, {
      sessionStop: {
        stop: () => {
          asked += 1;
          return Promise.resolve({ kind: "stopped" as const });
        },
      },
    });
    env.h.container.bus.subscribe((event) => scheduler.noteRedrive(event));
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    scheduler.pass();
    const controlId = controlData((await stopOf(env, run.run.runId)).body).control.controlId;
    for (let index = 0; index < 3; index += 1) {
      scheduler.pass();
      await scheduler.idle();
    }
    expect(asked).toBe(1);
    expect(controlData((await stopOf(env, run.run.runId)).body).control.controlId).toBe(controlId);
    scheduler.pass();
    await scheduler.idle();
    expect(asked).toBe(2);
    expect(schedulerErrors(scheduler)).toEqual([]);
  });

  it("the sessions module's stop port does not touch the supervisor for a session that already ended, and reports it ended", async () => {
    env = await setupScheduler();
    const { sessionId } = await runningBuild();
    await endSession(env, sessionId, "stopped");
    const spy = { calls: 0 };
    const supervisor = {
      stopAndRecord: () => {
        spy.calls += 1;
        return Promise.resolve("stopped" as const);
      },
    } as unknown as SessionSupervisor;
    const port = createRunSessionStop({ db: env.h.container.db, supervisor });
    expect(await port.stop(sessionId, randomUUID())).toEqual({ kind: "ended" });
    expect(await port.stop(randomUUID(), randomUUID())).toEqual({ kind: "unconfirmed", code: "SESSION_NOT_FOUND" });
    expect(spy.calls).toBe(0);
  });
});
