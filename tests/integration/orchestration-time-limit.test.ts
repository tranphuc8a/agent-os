import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS, RUN_TIME_LIMIT_MIN_MS } from "../../src/shared/contracts/index.js";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";
import {
  chain,
  controlData,
  controlOf,
  endSession,
  launch,
  liveSessionCount,
  nodeOf,
  nodeState,
  quiesce,
  readRun,
  rowCount,
  schedulerOf,
  setupScheduler,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

/** A clock the test moves by hand: real time plus an offset, so it agrees with the `confirmedAt` the commands stamp. */
function movableClock() {
  let offset = 0;
  return { now: () => Date.now() + offset, advance: (ms: number) => void (offset += ms) };
}

const LIMIT = RUN_TIME_LIMIT_MIN_MS;
const sweep = async () => {
  schedulerOf(env).wake();
  await quiesce(env);
};
const stopControls = () =>
  env.h.container.db.prepare("SELECT control_id, origin, operation FROM run_controls").all() as { control_id: string; origin: string; operation: string }[];

describe("the confirmed time limit of a run (WO-011)", () => {
  it("before the limit nothing happens; once it passed the run stops its session through the stop path and FAILS with cause time_limit, never completed", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(running, "build").sessionId!;
    clock.advance(LIMIT - 5_000);
    await sweep();
    expect((await readRun(env, run.run.runId)).run.status).toBe("running");
    expect(env.fake.calls.stop).toEqual([]);

    clock.advance(10_000);
    await sweep();
    const done = await readRun(env, run.run.runId);
    expect(done.run.status).toBe("failed");
    expect(done.history.at(-1)?.cause).toEqual({ kind: "time_limit" });
    expect(done.controls[0]).toMatchObject({ operation: "stop", origin: "time_limit", outcome: "confirmed", gateState: "closed" });
    expect(done.nodes.map((node) => node.state)).toEqual(["cancelled", "cancelled"]);
    expect(nodeState(done, "build").attempts.map((attempt) => attempt.state)).toEqual(["cancelled"]);
    expect(env.fake.calls.stop.map((call) => call.reason)).toEqual(["run_stop"]);
    expect(env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId)).toEqual({ lifecycle: "stopped" });
    expect(env.h.container.db.prepare("SELECT COUNT(*) AS n FROM run_state_history WHERE run_id = ? AND to_state = 'completed'").get(run.run.runId)).toEqual({ n: 0 });
    expect(rowCount(env, "active_run_tasks")).toBe(0);
    expect(liveSessionCount(env)).toBe(0);
    expect(env.h.container.db.prepare("SELECT source FROM run_state_history WHERE to_state = 'failed'").all()).toEqual([{ source: "scheduler" }]);
    expect(env.h.container.db.prepare("SELECT source FROM run_dispatch_gate_history").all()).toEqual([{ source: "scheduler" }]);
    expect(env.h.container.db.prepare("SELECT source FROM run_node_state_history WHERE to_state = 'cancelled'").all()).toEqual([{ source: "scheduler" }, { source: "scheduler" }]);
  });

  it("asks once: later sweeps make no second control and no second stop", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    clock.advance(LIMIT + 1);
    await sweep();
    await sweep();
    await sweep();
    expect(stopControls()).toHaveLength(1);
    expect(env.fake.calls.stop).toHaveLength(1);
  });

  it("a session that cannot be proven stopped keeps the run alive: the stop is unknown, the run is not failed", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    env.fake.stopMode = "unknown";
    clock.advance(LIMIT + 1);
    await sweep();
    const read = await readRun(env, run.run.runId);
    expect(read.run.status).toBe("running");
    expect(read.gate.state).toBe("closed");
    expect(read.controls[0]).toMatchObject({ origin: "time_limit", outcome: "unknown" });
    expect(nodeState(read, "build").state).toBe("running");
    expect(liveSessionCount(env)).toBe(1);
  });

  it("the run is not completed meanwhile: the session finishing by itself with verified acceptance cannot complete a run whose time limit passed and whose stop has no verdict", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { clock: clock.now } });
    const run = await launch(env, { nodes: [nodeOf("build", env.taskA, env.agentA)], edges: [] }, { concurrencyLimit: 1, timeLimitMs: LIMIT });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    env.fake.stopMode = "unknown";
    clock.advance(LIMIT + 1);
    await sweep();
    expect((await readRun(env, run.run.runId)).controls[0]).toMatchObject({ origin: "time_limit", outcome: "unknown" });
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(running, "build").sessionId!, "stopped");
    await sweep();
    const done = await readRun(env, run.run.runId);
    expect(done.run.status).toBe("failed");
    expect(done.history.at(-1)?.cause).toEqual({ kind: "time_limit" });
    expect(done.history.some((record) => record.to === "completed")).toBe(false);
    expect(nodeState(done, "build").state).toBe("cancelled");
  });

  it("an unknown stop of the limit is asked again by itself once its backoff passed, without the user asking", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    env.fake.stopMode = "unknown";
    clock.advance(LIMIT + 1);
    await sweep();
    expect((await readRun(env, run.run.runId)).controls[0]?.outcome).toBe("unknown");
    expect(env.fake.calls.stop).toHaveLength(1);
    await sweep();
    expect(env.fake.calls.stop).toHaveLength(1);
    env.fake.stopMode = "stopped";
    clock.advance(ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS + 1);
    await sweep();
    const done = await readRun(env, run.run.runId);
    expect(done.run.status).toBe("failed");
    expect(done.history.at(-1)?.cause).toEqual({ kind: "time_limit" });
    expect(stopControls().filter((control) => control.operation === "stop")).toHaveLength(1);
  });

  it("a run that has no limit never expires, however late the clock is", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    clock.advance(365 * 24 * 3600 * 1000);
    await sweep();
    expect((await readRun(env, run.run.runId)).run.status).toBe("running");
    expect(stopControls()).toEqual([]);
  });

  it("a queued run with no session at all fails at once when the limit passed; its tasks are released", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { scheduler: false, clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    clock.advance(LIMIT);
    schedulerOf(env).pass();
    const read = await readRun(env, run.run.runId);
    expect(read.run.status).toBe("failed");
    expect(read.controls[0]).toMatchObject({ origin: "time_limit", outcome: "confirmed" });
    expect(rowCount(env, "sessions")).toBe(0);
    expect(rowCount(env, "active_run_tasks")).toBe(0);
  });

  it("the limit wins over a pause that had no verdict yet: that pause is rejected, not left dangling", async () => {
    const clock = movableClock();
    const observeGate: GateObserver = (db, runId) => {
      const latest = db.prepare("SELECT operation FROM run_controls WHERE run_id = ? ORDER BY seq DESC LIMIT 1").get(runId) as { operation: string } | undefined;
      return latest?.operation === "pause" ? "unknown" : readGateObservation(db, runId);
    };
    env = await setupScheduler({ orchestration: { clock: clock.now, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const pause = controlData((await controlOf(env, "pause", run.run.runId)).body);
    expect(pause.control.outcome).toBe("unknown");
    clock.advance(LIMIT + 1);
    await sweep();
    const done = await readRun(env, run.run.runId);
    expect(done.run.status).toBe("failed");
    expect(done.controls.map((control) => [control.operation, control.outcome])).toEqual([
      ["stop", "confirmed"],
      ["pause", "rejected"],
    ]);
    const reasons = env.h.container.db
      .prepare("SELECT o.reason FROM run_control_outcomes o JOIN run_controls c ON c.control_id = o.control_id WHERE c.operation = 'pause' AND o.outcome = 'rejected'")
      .all();
    expect(reasons).toEqual([{ reason: "superseded by the time limit of the run" }]);
  });

  it("a paused run expires too", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    expect(controlData((await controlOf(env, "pause", run.run.runId)).body).run.status).toBe("paused");
    clock.advance(LIMIT + 1);
    await sweep();
    const done = await readRun(env, run.run.runId);
    expect(done.run.status).toBe("failed");
    expect(done.history.at(-1)?.cause).toEqual({ kind: "time_limit" });
  });
});

describe("the database holds the time limit too", () => {
  it("a time-limit control is a stop, only after the limit, only for a run that has one", async () => {
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { scheduler: false, clock: clock.now }, extraTasks: 1 });
    const limited = await launch(env, chain(env), { concurrencyLimit: 1, timeLimitMs: LIMIT });
    const unlimited = await launch(env, { nodes: [nodeOf("solo", env.extraTasks[0]!, env.agentA)], edges: [] }, { concurrencyLimit: 1 });
    const db = env.h.container.db;
    const eventId = (db.prepare("SELECT event_id FROM events LIMIT 1").get() as { event_id: string }).event_id;
    const insert = (runId: string, operation: string, requestedAt: string) =>
      db
        .prepare(
          `INSERT INTO run_controls (control_id, run_id, operation, origin, requested_by, event_id, correlation_id, requested_at)
           VALUES (?, ?, ?, 'time_limit', 'user', ?, 'c', ?)`,
        )
        .run(randomUUID(), runId, operation, eventId, requestedAt);
    const confirmed = (db.prepare("SELECT confirmed_at FROM runs WHERE run_id = ?").get(limited.run.runId) as { confirmed_at: string }).confirmed_at;
    const at = (ms: number) => new Date(Date.parse(confirmed) + ms).toISOString();
    expect(() => insert(limited.run.runId, "stop", at(LIMIT - 1000))).toThrow(/only after the confirmed time limit/);
    expect(() => insert(limited.run.runId, "pause", at(LIMIT + 1000))).toThrow(/only after the confirmed time limit/);
    expect(() => insert(unlimited.run.runId, "stop", at(LIMIT + 1000))).toThrow(/only after the confirmed time limit/);
    expect(() => insert(limited.run.runId, "stop", at(LIMIT))).not.toThrow();
  });
});
