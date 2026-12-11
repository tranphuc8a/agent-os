import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mentionsPath } from "../helpers/fsKit.js";
import {
  ORCHESTRATION_ABANDONED_STOP_MAX_TRIES,
  ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS,
  ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS,
  RUN_TIME_LIMIT_MIN_MS,
  abandonOutcomeSchema,
  apiResultSchema,
  runDetailSchema,
  type ApiResult,
} from "../../src/shared/contracts/index.js";
import { createWorkflow, planRequestOf, previewOf, startPayload } from "./helpers/orchestrationKit.js";
import { command } from "./helpers/agentsKit.js";
import {
  abandonOf,
  chain,
  controlData,
  controlOf,
  endSession,
  launch,
  liveSessionCount,
  nodeState,
  quiesce,
  readRun,
  rowCount,
  schedulerOf,
  sessionIdsOf,
  setupScheduler,
  stopOf,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";
import type { GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";

let env: SchedulerEnv;
let release: (() => void) | undefined;
afterEach(async () => {
  release?.();
  release = undefined;
  await env.cleanup();
});

const WAIT = ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS;
function movableClock() {
  let offset = 0;
  return { now: () => Date.now() + offset, advance: (ms: number) => void (offset += ms) };
}
const codeOf = (body: ApiResult<unknown>): string => (body.ok ? "ok" : body.error.code);
const db = () => env.h.container.db;
const runHistory = (): { to_state: string; cause_json: string | null; source: string }[] =>
  db().prepare("SELECT to_state, cause_json, source FROM run_state_history ORDER BY seq").all() as { to_state: string; cause_json: string | null; source: string }[];
const sessionLifecycle = (sessionId: string): string => (db().prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId) as { lifecycle: string }).lifecycle;
const snapshotOfWrites = () => ({
  abandonments: rowCount(env, "run_abandonments"),
  history: rowCount(env, "run_state_history"),
  attempts: rowCount(env, "node_attempt_state_history"),
  nodes: rowCount(env, "run_node_state_history"),
  outcomes: rowCount(env, "run_control_outcomes"),
  events: env.h.container.journal.latestSeq(),
});

/** A running build whose stop the runtime never proves: the control stays unknown and the attempt lives. */
async function stuckStop(options: { timeLimitMs?: number } = {}) {
  const clock = movableClock();
  env = await setupScheduler({ app: { clock: clock.now }, orchestration: { clock: clock.now } });
  const run = await launch(env, chain(env), { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 }, ...(options.timeLimitMs === undefined ? {} : { timeLimitMs: options.timeLimitMs }) });
  const runId = run.run.runId;
  const running = await until(env, runId, (read) => nodeState(read, "build").state === "running", "build runs");
  const sessionId = nodeState(running, "build").sessionId as string;
  env.fake.stopMode = "unknown";
  return { clock, runId, sessionId };
}

describe("workflow.run.abandon: the way out of a stop the runtime never proved", () => {
  it("closes the run cancelled with the cause abandoned_unverified, flags it, touches no session and never says the process stopped", async () => {
    const { clock, runId, sessionId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    const stuck = await readRun(env, runId);
    expect(stuck.controls[0]).toMatchObject({ operation: "stop", outcome: "unknown" });
    expect(stuck.recovery.abandonableAt).toBeDefined();
    expect(Date.parse(stuck.recovery.abandonableAt as string) - Date.parse(stuck.controls[0]?.requestedAt as string)).toBe(WAIT);
    const stopCalls = env.fake.calls.stop.length;

    clock.advance(WAIT);
    const res = await abandonOf(env, runId, { reason: "the runtime is gone" });
    expect(res.status).toBe(200);
    const outcome = apiResultSchema(abandonOutcomeSchema).parse(res.body);
    if (!outcome.ok) throw new Error("abandon failed");
    expect(outcome.data).toMatchObject({ processStopUnverified: true, abandonedAttempts: [{ nodeKey: "build", attemptNumber: 1 }] });
    expect(outcome.data.run.status).toBe("cancelled");
    expect(outcome.data.evidence.map((item) => item.status).sort()).toEqual(["unknown", "verified"]);

    await quiesce(env);
    const done = await readRun(env, runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.history.at(-1)).toMatchObject({ to: "cancelled", source: "user", cause: { kind: "abandoned_unverified" } });
    expect(done.recovery).toMatchObject({ abandoned: true, processStopUnverified: true, dispatchHeld: false });
    expect(done.recovery.abandonableAt).toBeUndefined();
    expect(done.recovery.reasons.map((reason) => reason.code)).toEqual(["abandoned_unverified"]);
    expect(done.nodes.map((node) => node.state)).toEqual(["cancelled", "cancelled"]);
    expect(done.activeWork).toEqual([]);
    expect(done.controls[0]).toMatchObject({ operation: "stop", outcome: "rejected" });
    expect(done.controls[0]?.gateState).toBeUndefined();

    const attempt = db().prepare("SELECT to_state, reason, evidence_json, source FROM node_attempt_state_history WHERE to_state = 'cancelled'").get() as {
      to_state: string;
      reason: string;
      evidence_json: string;
      source: string;
    };
    expect(attempt).toMatchObject({ to_state: "cancelled", reason: "abandoned_unverified", source: "user" });
    expect(JSON.parse(attempt.evidence_json)).toEqual([expect.objectContaining({ status: "unknown" })]);
    expect(runHistory().map((row) => row.to_state)).not.toContain("completed");
    expect(runHistory().map((row) => row.to_state)).not.toContain("failed");

    expect(sessionLifecycle(sessionId)).toBe("running");
    expect(liveSessionCount(env)).toBe(1);
    // The abandonment itself asks no session; only the scheduler's bounded best-effort stop does (and it records nothing on the run).
    expect(env.fake.calls.stop.length - stopCalls).toBeLessThanOrEqual(ORCHESTRATION_ABANDONED_STOP_MAX_TRIES);
    expect(rowCount(env, "active_run_tasks")).toBe(0);
    expect(rowCount(env, "active_run_attempts")).toBe(0);
    expect(rowCount(env, "run_abandonments")).toBe(1);
  });

  it("releases the tasks of the run: a new run over the same tasks can start", async () => {
    const { clock, runId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    const blocked = await command(env.h, env.auth, "workflow.run.start", {});
    expect(blocked.status).toBeGreaterThanOrEqual(400);
    clock.advance(WAIT);
    expect((await abandonOf(env, runId)).status).toBe(200);
    const again = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect(again.run.status).toBe("queued");
    expect(again.run.runId).not.toBe(runId);
  });

  it("also closes a run whose pending stop (the runtime has not answered) is past the wait", async () => {
    const { clock, runId } = await stuckStop();
    release = env.fake.holdStop();
    expect(controlData((await stopOf(env, runId)).body).control.outcome).toBe("pending");
    clock.advance(WAIT);
    const res = await abandonOf(env, runId);
    expect(res.status).toBe(200);
    expect((await readRun(env, runId)).run.status).toBe("cancelled");
  });

  it("closes a run whose time limit stop was never proven, as abandoned (cancelled), not as time_limit", async () => {
    const { clock, runId } = await stuckStop({ timeLimitMs: RUN_TIME_LIMIT_MIN_MS });
    clock.advance(RUN_TIME_LIMIT_MIN_MS + 1);
    schedulerOf(env).wake();
    await quiesce(env);
    const stuck = await readRun(env, runId);
    expect(stuck.controls[0]).toMatchObject({ operation: "stop", origin: "time_limit" });
    expect(stuck.run.status).not.toBe("failed");
    clock.advance(WAIT);
    expect((await abandonOf(env, runId)).status).toBe(200);
    const done = await readRun(env, runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.history.at(-1)?.cause).toEqual({ kind: "abandoned_unverified" });
  });

  it("is idempotent by commandId: the replay answers the same and writes nothing; another commandId finds the run ended", async () => {
    const { clock, runId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    const commandId = randomUUID();
    const first = await abandonOf(env, runId, { commandId });
    const written = snapshotOfWrites();
    const replay = await abandonOf(env, runId, { commandId });
    expect(replay.status).toBe(first.status);
    expect(replay.body).toEqual(first.body);
    expect(snapshotOfWrites()).toEqual(written);
    const other = await abandonOf(env, runId);
    expect([other.status, codeOf(other.body)]).toEqual([409, "RUN_NOT_ABANDONABLE"]);
    expect(snapshotOfWrites()).toEqual(written);
  });

  it("never makes a completed run: an acceptance verdict and the end of the old session afterwards change nothing", async () => {
    const { clock, runId, sessionId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    await abandonOf(env, runId);
    await verifyTaskCriteria(env, env.taskA);
    await verifyTaskCriteria(env, env.taskB);
    await endSession(env, sessionId, "stopped");
    await quiesce(env);
    const done = await readRun(env, runId);
    expect(done.run.status).toBe("cancelled");
    expect(runHistory().map((row) => row.to_state)).not.toContain("completed");
    expect(nodeState(done, "build").state).toBe("cancelled");
    expect(done.recovery.processStopUnverified).toBe(true);
  });
});

describe("workflow.run.abandon is refused, and nothing is written, when it is not the way out", () => {
  it("without the confirmation or without the acknowledgement of the unverified stop", async () => {
    const { clock, runId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    const before = snapshotOfWrites();
    for (const options of [{ confirmed: false }, { acknowledgeUnverifiedStop: false }, { confirmed: false, acknowledgeUnverifiedStop: false }]) {
      const res = await abandonOf(env, runId, options);
      expect([res.status, codeOf(res.body)], JSON.stringify(options)).toEqual([422, "RUN_CONFIRMATION_REQUIRED"]);
    }
    expect(snapshotOfWrites()).toEqual(before);
    expect((await readRun(env, runId)).run.status).toBe("running");
  });

  it("too early: one millisecond before the wait the stop is still given its chance", async () => {
    const { clock, runId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT - 5_000);
    const before = snapshotOfWrites();
    const res = await abandonOf(env, runId);
    expect([res.status, codeOf(res.body)]).toEqual([409, "RUN_NOT_ABANDONABLE"]);
    expect(snapshotOfWrites()).toEqual(before);
    expect((await readRun(env, runId)).run.status).toBe("running");
  });

  it("a run whose stop was never asked, or a pause with no verdict, is not abandonable however long it waits", async () => {
    const unreadable: GateObserver = () => "unknown";
    const clock = movableClock();
    env = await setupScheduler({ app: { clock: clock.now }, orchestration: { clock: clock.now, observeGate: unreadable } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const runId = run.run.runId;
    await until(env, runId, (read) => nodeState(read, "build").state === "running", "build runs");
    clock.advance(10 * WAIT);
    const never = await abandonOf(env, runId);
    expect([never.status, codeOf(never.body)]).toEqual([409, "RUN_NOT_ABANDONABLE"]);
    expect(controlData((await controlOf(env, "pause", runId)).body).control.outcome).toBe("unknown");
    clock.advance(10 * WAIT);
    const paused = await abandonOf(env, runId);
    expect([paused.status, codeOf(paused.body)]).toEqual([409, "RUN_NOT_ABANDONABLE"]);
    expect(rowCount(env, "run_abandonments")).toBe(0);
  });

  it("when no attempt is alive: the stop settles by itself and abandoning has nothing to abandon", async () => {
    const unreadable: GateObserver = () => "unknown";
    const clock = movableClock();
    env = await setupScheduler({ orchestration: { scheduler: false, clock: clock.now, observeGate: unreadable }, app: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect(controlData((await stopOf(env, run.run.runId)).body).control.outcome).toBe("unknown");
    clock.advance(WAIT);
    const res = await abandonOf(env, run.run.runId);
    expect([res.status, codeOf(res.body)]).toEqual([409, "RUN_NOT_ABANDONABLE"]);
    expect((await readRun(env, run.run.runId)).recovery.abandonableAt).toBeUndefined();
  });

  it("an ended run, a stop that was confirmed and an unknown run", async () => {
    const clock = movableClock();
    env = await setupScheduler({ app: { clock: clock.now }, orchestration: { clock: clock.now } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const runId = run.run.runId;
    await until(env, runId, (read) => nodeState(read, "build").state === "running", "build runs");
    await stopOf(env, runId);
    await until(env, runId, (read) => read.run.status === "cancelled", "the stop is confirmed");
    clock.advance(WAIT);
    const ended = await abandonOf(env, runId);
    expect([ended.status, codeOf(ended.body)]).toEqual([409, "RUN_NOT_ABANDONABLE"]);
    const unknown = await abandonOf(env, randomUUID());
    expect([unknown.status, codeOf(unknown.body)]).toEqual([404, "RUN_NOT_FOUND"]);
    expect(rowCount(env, "run_abandonments")).toBe(0);
  });
});

describe("the browser cannot decide anything about an abandonment", () => {
  it("rejects every field that would state a result, and has no route that abandons or ends a run", async () => {
    const { clock, runId, sessionId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    const base = { runId, confirmed: true, acknowledgeUnverifiedStop: true };
    const extras = [
      { state: "cancelled" },
      { outcome: "confirmed" },
      { evidence: [] },
      { sessionId },
      { attemptState: "completed" },
      { processStopUnverified: false },
      { abandonedAt: "2020-01-01T00:00:00.000Z" },
      { cause: "stopped_by_user" },
    ];
    for (const extra of extras) {
      const res = await command(env.h, env.auth, "workflow.run.abandon", { ...base, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    for (const bad of [{ runId, confirmed: "yes", acknowledgeUnverifiedStop: true }, { runId, confirmed: true }, { runId: "not-a-uuid", confirmed: true, acknowledgeUnverifiedStop: true }]) {
      expect((await command(env.h, env.auth, "workflow.run.abandon", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(rowCount(env, "run_abandonments")).toBe(0);
    for (const url of [`/api/runs/${runId}/abandon`, `/api/run-abandon`, `/api/runs/${runId}/sessions/${sessionId}/abandon`]) {
      const res = await env.h.app.inject({ method: "POST", url, headers: { host: "127.0.0.1:4321", cookie: env.auth.cookie, "x-csrf-token": env.auth.csrf }, payload: {} });
      expect(res.statusCode, url).toBe(404);
    }
    const anonymous = await env.h.post(null, "workflow.run.abandon", { commandId: randomUUID(), correlationId: randomUUID(), payload: base });
    expect(anonymous.statusCode).toBeGreaterThanOrEqual(400);
    expect(rowCount(env, "run_abandonments")).toBe(0);
  });

  it("its events carry ids, flags and counts only: no reason text, no path, no pid", async () => {
    const { clock, runId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    await abandonOf(env, runId, { reason: "my private reason /home/someone/secret" });
    const events = env.h.container.journal.readAfter(0, 5000).filter((event) => event.entityType === "run");
    const abandoned = events.filter((event) => event.eventType === "RunAbandoned");
    expect(abandoned).toHaveLength(1);
    expect(Object.keys(abandoned[0]?.payload as object).sort()).toEqual(["abandonmentId", "controlId", "lostAttempts", "processStopUnverified", "runId", "unresolvedAttempts"]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("private reason");
    expect(mentionsPath(serialized, env.dir.root)).toBe(false);
    expect(serialized).not.toMatch(/nativePid|pidStartedAt/);
    const view = JSON.stringify(await readRun(env, runId));
    expect(mentionsPath(view, env.dir.root)).toBe(false);
    expect(view).not.toMatch(/nativePid|pidStartedAt/);
  });
});

describe("workflow.run.abandon publishes what a stop's end publishes", () => {
  it("emits the attempt, node, control and run transitions with their values, after the commit, and the abandonment's own counts and flag", async () => {
    const { clock, runId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    const before = env.h.container.journal.latestSeq();
    expect((await abandonOf(env, runId)).status).toBe(200);
    const events = env.h.container.journal.readAfter(before, 5000).filter((event) => event.entityType === "run");
    const payloadOf = (type: string) => events.filter((event) => event.eventType === type).map((event) => event.payload as Record<string, unknown>);
    expect(payloadOf("RunAbandoned")).toEqual([expect.objectContaining({ runId, unresolvedAttempts: 1, lostAttempts: 0, processStopUnverified: true })]);
    expect(payloadOf("AttemptStateChanged")).toEqual([expect.objectContaining({ runId, nodeKey: "build", attemptNumber: 1, from: "running", to: "cancelled", reasonCode: "abandoned_unverified" })]);
    expect(payloadOf("NodeStateChanged").map((payload) => [payload["nodeKey"], payload["from"], payload["to"]])).toEqual([
      ["build", "running", "cancelled"],
      ["review", "pending", "cancelled"],
    ]);
    expect(payloadOf("RunControlRecorded")).toEqual([expect.objectContaining({ runId, operation: "stop", outcome: "rejected" })]);
    expect(payloadOf("RunStateChanged")).toEqual([expect.objectContaining({ runId, to: "cancelled", lifecycle: "cancelled", cause: "abandoned_unverified" })]);
    expect(events.map((event) => event.eventType)[0]).toBe("RunAbandoned");
  });

  it("leaves a node that had already completed as it was: only the nodes that had not ended are cancelled", async () => {
    const { clock, runId, sessionId } = await stuckStop();
    await verifyTaskCriteria(env, env.taskA);
    env.fake.stopMode = "stopped";
    await endSession(env, sessionId, "stopped");
    await until(env, runId, (read) => nodeState(read, "build").state === "completed" && nodeState(read, "review").state === "running", "review runs");
    env.fake.stopMode = "unknown";
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    expect((await abandonOf(env, runId)).status).toBe(200);
    const read = await readRun(env, runId);
    expect(read.nodes.map((node) => [node.key, node.state])).toEqual([
      ["build", "completed"],
      ["review", "cancelled"],
    ]);
    expect(read.run.status).toBe("cancelled");
  });
});

describe("after an abandonment the scheduler goes on stopping the sessions, best effort", () => {
  it("a session that was still starting when the run was abandoned is stopped as soon as it starts, without touching the run", async () => {
    const clock = movableClock();
    env = await setupScheduler({ app: { clock: clock.now }, orchestration: { clock: clock.now } });
    release = env.fake.holdStart();
    const runId = (await launch(env, chain(env), { concurrencyLimit: 1 })).run.runId;
    await vi.waitFor(() => expect(rowCount(env, "node_attempts")).toBe(1), { timeout: 20_000 });
    const sessionId = sessionIdsOf(env, runId)[0] as string;
    expect(sessionLifecycle(sessionId)).toBe("creating");
    await stopOf(env, runId);
    clock.advance(WAIT);
    expect((await abandonOf(env, runId)).status).toBe(200);
    const written = snapshotOfWrites();
    release();
    release = undefined;
    await vi.waitFor(() => expect(sessionLifecycle(sessionId)).toBe("stopped"), { timeout: 20_000 });
    await quiesce(env);
    expect(liveSessionCount(env)).toBe(0);
    const read = await readRun(env, runId);
    expect(read.run.status).toBe("cancelled");
    expect(read.controls[0]).toMatchObject({ operation: "stop", outcome: "rejected" });
    expect({ ...snapshotOfWrites(), events: undefined }).toEqual({ ...written, events: undefined });
    expect(rowCount(env, "active_run_tasks")).toBe(0);
  });

  it("a session that never confirms its stop is asked a bounded number of times, then left alone", async () => {
    const { clock, runId, sessionId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    const before = env.fake.calls.stop.length;
    expect((await abandonOf(env, runId)).status).toBe(200);
    for (let round = 0; round < ORCHESTRATION_ABANDONED_STOP_MAX_TRIES + 4; round += 1) {
      clock.advance(ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS + 1);
      schedulerOf(env).wake();
      await quiesce(env);
    }
    expect(env.fake.calls.stop.length - before).toBe(ORCHESTRATION_ABANDONED_STOP_MAX_TRIES);
    expect(sessionLifecycle(sessionId)).toBe("running");
    expect((await readRun(env, runId)).run.status).toBe("cancelled");
  });

  it("a session that ended is not asked again", async () => {
    const { clock, runId, sessionId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    env.fake.stopMode = "stopped";
    expect((await abandonOf(env, runId)).status).toBe(200);
    await vi.waitFor(() => expect(sessionLifecycle(sessionId)).toBe("stopped"), { timeout: 20_000 });
    await quiesce(env);
    const calls = env.fake.calls.stop.length;
    for (let round = 0; round < 3; round += 1) {
      clock.advance(ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS + 1);
      schedulerOf(env).wake();
      await quiesce(env);
    }
    expect(env.fake.calls.stop.length).toBe(calls);
  });
});

describe("a task whose earlier run was abandoned with a process not proven stopped", () => {
  /** A second run over the same tasks: its plan, as the browser asks for it, and its start. */
  async function secondPlan() {
    const detail = await createWorkflow(env, chain(env));
    const request = planRequestOf(env, detail, { agentIds: [env.agentA, env.agentB], concurrencyLimit: 1 });
    return { request, preview: await previewOf(env, request) };
  }

  it("is a RISK in the plan of a later run (never a blocker), until the process is proven ended", async () => {
    const { clock, runId, sessionId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    expect((await abandonOf(env, runId)).status).toBe(200);
    expect(sessionLifecycle(sessionId)).toBe("running");
    const { preview } = await secondPlan();
    expect(preview.blockers).toEqual([]);
    expect(preview.startable).toBe(true);
    expect(preview.risks.filter((risk) => risk.code === "task_process_unverified").map((risk) => [risk.nodeKey, risk.entityId])).toEqual([["build", env.taskA]]);

    // The session owner records the end later (the best-effort stop gets through): the risk goes.
    env.fake.stopMode = "stopped";
    clock.advance(ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS + 1);
    schedulerOf(env).wake();
    await vi.waitFor(() => expect(sessionLifecycle(sessionId)).toBe("stopped"), { timeout: 20_000 });
    expect((await secondPlan()).preview.risks.map((risk) => risk.code)).not.toContain("task_process_unverified");
  });

  it("starts anyway, and the new run says so in its recovery view", async () => {
    const { clock, runId } = await stuckStop();
    await stopOf(env, runId);
    await quiesce(env);
    clock.advance(WAIT);
    expect((await abandonOf(env, runId)).status).toBe(200);
    const { request, preview } = await secondPlan();
    const res = await command(env.h, env.auth, "workflow.run.start", startPayload(request, preview.planHash));
    expect(res.status).toBe(200);
    const second = runDetailSchema.parse(res.body.ok ? res.body.data : undefined);
    const read = await until(env, second.run.runId, (detail) => nodeState(detail, "build").state === "running", "the second run's build runs");
    expect(read.recovery.earlierProcessUnverified).toEqual(["build"]);
    expect(read.recovery.reasons.map((reason) => reason.code)).toContain("earlier_process_unverified");
    expect((await readRun(env, runId)).recovery.earlierProcessUnverified).toEqual([]);
  });
});
