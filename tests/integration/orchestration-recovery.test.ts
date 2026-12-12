import { afterEach, describe, expect, it } from "vitest";
import { mentionsPath } from "../helpers/fsKit.js";
import { createWorkflow, planRequestOf, previewOf } from "./helpers/orchestrationKit.js";
import { ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS, SESSION_ERROR_CODES } from "../../src/shared/contracts/index.js";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";
import { recoverOnStart } from "../../src/server/application/orchestration/recovery.js";
import {
  abandonOf,
  chain,
  endSession,
  sessionIdsOf,
  controlData,
  controlOf,
  launch,
  markRuntimeReady,
  nodeOf,
  nodeState,
  portsOf,
  quiesce,
  readRun,
  restartScheduler,
  retryOf,
  rowCount,
  setupScheduler,
  stopOf,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

const RESTARTED = SESSION_ERROR_CODES.backendRestarted;
const PERSISTENT = { persistent: true, sessions: { supervisor: { flushIntervalMs: 5, shutdownTimeoutMs: 100 } } } as const;
const attemptRows = () =>
  env.h.container.db
    .prepare(
      `SELECT a.attempt_number, h.to_state, h.reason, h.evidence_json FROM node_attempts a
         JOIN node_attempt_state_history h ON h.attempt_id = a.attempt_id
          AND h.step = (SELECT MAX(step) FROM node_attempt_state_history WHERE attempt_id = a.attempt_id)
        ORDER BY a.seq`,
    )
    .all() as { attempt_number: number; to_state: string; reason: string | null; evidence_json: string }[];
const runStates = (): string[] =>
  (env.h.container.db.prepare("SELECT to_state FROM run_state_history ORDER BY seq").all() as { to_state: string }[]).map((row) => row.to_state);

async function runningBuild(options: Parameters<typeof launch>[2] = { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 } }) {
  const run = await launch(env, chain(env), options);
  await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
  return run.run.runId;
}

describe("a restart while an attempt ran (the backend lost its session)", () => {
  it("settles the attempt as failed, the node waiting with session_lost_on_restart, retries nothing, completes nothing, starts nothing", async () => {
    env = await setupScheduler(PERSISTENT);
    const runId = await runningBuild();
    env = await restartScheduler(env);
    const read = await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "the lost attempt is settled");
    const build = nodeState(read, "build");
    expect(build).toMatchObject({ state: "waiting", cause: { kind: "session_lost_on_restart", attemptNumber: 1, code: RESTARTED }, retryAuthorized: false, retriesUsed: 0 });
    expect(nodeState(read, "review").state).toBe("blocked");
    expect(read.run.status).toBe("waiting");
    expect(read.activeWork).toEqual([]);
    expect(attemptRows()).toEqual([expect.objectContaining({ attempt_number: 1, to_state: "failed", reason: RESTARTED })]);
    expect((JSON.parse(attemptRows()[0]?.evidence_json ?? "[]") as { status: string }[]).some((item) => item.status === "verified")).toBe(true);
    expect(env.fake.calls.start).toEqual([]);
    expect(env.fake.calls.stop).toEqual([]);
    expect(rowCount(env, "node_retry_authorizations")).toBe(0);
    expect(runStates()).not.toContain("completed");
    expect(read.recovery).toMatchObject({
      lostOnRestart: [{ nodeKey: "build", attemptNumber: 1 }],
      dispatchHeld: true,
      abandoned: false,
      processStopUnverified: false,
    });
    expect(read.recovery.reasons.map((reason) => reason.code)).toEqual(["session_lost_on_restart"]);
    expect(env.h.container.orchestration.recovery).toMatchObject({ runsExamined: 1, attemptsSettled: 1, attemptsLostOnRestart: 1, runsHeld: 1 });
  });

  it("holds an independent ready node too: nothing new is dispatched until the user retries the lost one, and the retry itself goes through the normal path", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    const run = await launch(env, { nodes: [nodeOf("a", env.taskA, env.agentA), nodeOf("b", env.taskB, env.agentB)], edges: [] }, { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 } });
    const runId = run.run.runId;
    await until(env, runId, (r) => nodeState(r, "a").state === "running", "a runs");
    expect(nodeState(await readRun(env, runId), "b").state).toBe("pending");
    env = await restartScheduler(env);
    const held = await until(env, runId, (r) => nodeState(r, "a").attempts[0]?.state === "failed", "a is lost");
    await quiesce(env);
    expect(nodeState(held, "b").state).toBe("pending");
    expect(env.fake.calls.start).toEqual([]);
    expect(held.recovery.dispatchHeld).toBe(true);

    expect((await retryOf(env, runId, "a")).status).toBe(200);
    markRuntimeReady(env);
    const after = await until(env, runId, (r) => nodeState(r, "a").attempts.length === 2 && nodeState(r, "a").state === "running", "the confirmed retry runs");
    expect(nodeState(after, "a").attempts[1]).toMatchObject({ attemptNumber: 2, retryOfAttemptId: nodeState(after, "a").attempts[0]?.attemptId });
    expect(after.recovery.dispatchHeld).toBe(false);
    expect(env.fake.calls.start).toHaveLength(1);
  });

  it("a node lost on restart is never completed by a later acceptance verdict or by the old session ending", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    const runId = await runningBuild();
    env = await restartScheduler(env);
    await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "lost");
    await verifyTaskCriteria(env, env.taskA);
    await verifyTaskCriteria(env, env.taskB);
    await quiesce(env);
    const read = await readRun(env, runId);
    expect(nodeState(read, "build").state).toBe("waiting");
    expect(read.run.status).toBe("waiting");
    expect(runStates()).not.toContain("completed");
    expect(rowCount(env, "active_run_attempts")).toBe(0);
  });

  it("workflow.run.cancel is refused for such a run (the tasks would be released over a process nobody accounted for): 409 RUN_HAS_UNVERIFIED_PROCESS, nothing written", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    const runId = await runningBuild();
    env = await restartScheduler(env);
    await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "lost");
    const before = { history: runStates().length, tasks: rowCount(env, "active_run_tasks"), events: env.h.container.journal.latestSeq() };
    const { command } = await import("./helpers/agentsKit.js");
    const cancelled = await command(env.h, env.auth, "workflow.run.cancel", { runId });
    expect(cancelled.status).toBe(409);
    expect(JSON.stringify(cancelled.body)).toContain("RUN_HAS_UNVERIFIED_PROCESS");
    expect({ history: runStates().length, tasks: rowCount(env, "active_run_tasks"), events: env.h.container.journal.latestSeq() }).toEqual(before);
    expect((await readRun(env, runId)).run.status).toBe("waiting");
  });

  it("the way out is the abandonment, at once (no stop waits, so no wait): the lost attempt stays failed, the run is cancelled with the cause, the tasks are released", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    const runId = await runningBuild();
    env = await restartScheduler(env);
    const lost = await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "lost");
    expect(lost.recovery.abandonableAt).toBeDefined();
    const refused = await abandonOf(env, runId, { acknowledgeUnverifiedStop: false });
    expect(refused.status).toBe(422);
    const res = await abandonOf(env, runId, { reason: "the machine was restarted" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, data: { processStopUnverified: true, abandonedAttempts: [], lostAttempts: [{ nodeKey: "build", attemptNumber: 1 }] } });
    const read = await readRun(env, runId);
    expect(read.run.status).toBe("cancelled");
    expect(read.history.at(-1)?.cause).toEqual({ kind: "abandoned_unverified" });
    expect(nodeState(read, "build")).toMatchObject({ state: "cancelled", attempts: [{ state: "failed" }] });
    expect(read.recovery).toMatchObject({ abandoned: true, processStopUnverified: true, dispatchHeld: false });
    expect(rowCount(env, "active_run_tasks")).toBe(0);
    expect(env.fake.calls.stop).toEqual([]);
    const types = env.h.container.journal.readAfter(0, 5000).filter((event) => event.entityType === "run").map((event) => event.eventType);
    for (const type of ["RunAbandoned", "NodeStateChanged", "RunStateChanged"]) expect(types).toContain(type);
  });
});

describe("an attempt lost on a restart that the user retried", () => {
  it("no longer counts as unaccounted for: the new attempt is the node's latest, so a stop of the run confirms from the new session's evidence", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    const runId = await runningBuild({ concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 } });
    env = await restartScheduler(env);
    await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "lost");
    expect((await retryOf(env, runId, "build")).status).toBe(200);
    markRuntimeReady(env);
    await until(env, runId, (r) => nodeState(r, "build").attempts.length === 2 && nodeState(r, "build").state === "running", "the retry runs");
    expect((await readRun(env, runId)).recovery.lostOnRestart).toEqual([]);
    const stopped = controlData((await stopOf(env, runId)).body);
    expect(stopped.control.operation).toBe("stop");
    const read = await until(env, runId, (r) => r.run.status === "cancelled", "the stop is confirmed");
    expect(read.controls[0]).toMatchObject({ operation: "stop", outcome: "confirmed" });
    expect(read.history.at(-1)?.cause).toEqual({ kind: "stopped_by_user" });
  });
});

describe("a task whose run was abandoned after its attempt was lost on a restart", () => {
  it("carries the risk into the plan of a later run for good (nothing can prove that process stopped), without blocking it", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    const runId = await runningBuild();
    env = await restartScheduler(env);
    await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "lost");
    expect((await abandonOf(env, runId)).status).toBe(200);
    const detail = await createWorkflow(env, chain(env));
    const preview = await previewOf(env, planRequestOf(env, detail, { agentIds: [env.agentA, env.agentB], concurrencyLimit: 1 }));
    expect(preview.blockers.map((blocker) => blocker.code)).not.toContain("task_in_active_run");
    expect(preview.risks.filter((risk) => risk.code === "task_process_unverified").map((risk) => risk.nodeKey)).toEqual(["build"]);
  });
});

describe("an optional node lost on a restart", () => {
  const launchWithOptional = async () => {
    env = await setupScheduler({ ...PERSISTENT });
    const run = await launch(env, { nodes: [nodeOf("a", env.taskA, env.agentA, true), nodeOf("b", env.taskB, env.agentB, false)], edges: [] }, { concurrencyLimit: 2, retryPolicy: { maxRetriesPerNode: 1 } });
    const runId = run.run.runId;
    await until(env, runId, (r) => nodeState(r, "a").state === "running" && nodeState(r, "b").state === "running", "both run");
    return runId;
  };
  const completeRequiredNode = async (runId: string) => {
    const sessionA = nodeState(await readRun(env, runId), "a").sessionId as string;
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, sessionA, "stopped");
    await until(env, runId, (r) => nodeState(r, "a").state === "completed", "the required node completed");
  };

  it("does not complete the run, and does not cancel the lost node, while its process is unaccounted for", async () => {
    const runId = await launchWithOptional();
    await completeRequiredNode(runId);
    env = await restartScheduler(env);
    await until(env, runId, (r) => nodeState(r, "b").attempts[0]?.state === "failed", "the optional node is lost");
    await quiesce(env);
    const read = await readRun(env, runId);
    expect(read.run.status).toBe("waiting");
    expect(nodeState(read, "b")).toMatchObject({ state: "waiting", cause: { kind: "session_lost_on_restart" } });
    expect(runStates()).not.toContain("completed");
    expect(read.recovery).toMatchObject({ dispatchHeld: true, lostOnRestart: [{ nodeKey: "b", attemptNumber: 1 }] });
    expect(rowCount(env, "active_run_tasks")).toBe(2);
  });

  it("completes once the user retried the lost node and it ended with evidence: the hold never deadlocks a run that has a retry left", async () => {
    const runId = await launchWithOptional();
    await completeRequiredNode(runId);
    env = await restartScheduler(env);
    await until(env, runId, (r) => nodeState(r, "b").attempts[0]?.state === "failed", "the optional node is lost");
    expect((await retryOf(env, runId, "b")).status).toBe(200);
    markRuntimeReady(env);
    await until(env, runId, (r) => nodeState(r, "b").attempts.length === 2 && nodeState(r, "b").state === "running", "the retry runs");
    const retrySession = sessionIdsOf(env, runId).at(-1) as string;
    await verifyTaskCriteria(env, env.taskB);
    await endSession(env, retrySession, "stopped");
    await until(env, runId, (r) => r.run.status === "completed", "the run completes");
    expect(rowCount(env, "active_run_tasks")).toBe(0);
  });
});

describe("a restart with a control that had no verdict", () => {
  const WAIT = ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS;
  const withClock = () => {
    let offset = 0;
    return { now: () => Date.now() + offset, advance: (ms: number) => void (offset += ms) };
  };
  const stopAcrossRestart = async (stopMode: "hold" | "unknown") => {
    const clock = withClock();
    env = await setupScheduler({ ...PERSISTENT, app: { clock: clock.now }, orchestration: { scheduler: true, clock: clock.now } });
    const runId = await runningBuild();
    if (stopMode === "hold") env.fake.holdStop();
    else env.fake.stopMode = "unknown";
    await stopOf(env, runId);
    if (stopMode === "unknown") await quiesce(env);
    env = await restartScheduler(env, { app: { clock: clock.now }, orchestration: { clock: clock.now } });
    const read = await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "the attempt is lost");
    await quiesce(env);
    return { clock, runId, read };
  };

  for (const stopMode of ["hold", "unknown"] as const) {
    it(`a stop that was ${stopMode === "hold" ? "pending (the runtime had not answered)" : "unknown"} stays unknown after the restart: a restart's end proves nothing about the process, so the run is not ended and the tasks are not released`, async () => {
      const { runId } = await stopAcrossRestart(stopMode);
      const read = await readRun(env, runId);
      expect(read.run.status).not.toBe("cancelled");
      expect(read.controls).toHaveLength(1);
      expect(read.controls[0]).toMatchObject({ operation: "stop", outcome: "unknown" });
      const outcome = env.h.container.db.prepare("SELECT outcome, evidence_json FROM run_control_outcomes ORDER BY step DESC LIMIT 1").get() as { outcome: string; evidence_json: string };
      expect(outcome.outcome).toBe("unknown");
      expect((JSON.parse(outcome.evidence_json) as { status: string }[]).map((item) => item.status)).toEqual(["unknown"]);
      expect(runStates()).not.toContain("cancelled");
      expect(rowCount(env, "active_run_tasks")).toBe(2);
      expect(env.fake.calls.stop).toEqual([]);
      expect(env.fake.calls.start).toEqual([]);
      expect(read.recovery).toMatchObject({ processStopUnverified: true, abandoned: false, dispatchHeld: true });
      expect(read.recovery.reasons.map((reason) => reason.code)).toEqual(["session_lost_on_restart", "control_unsettled", "stop_unverified"]);
    });
  }

  it("the user is not stuck: cancel is refused, abandon is refused until the stop has waited, then it closes the run and rejects the stop", async () => {
    const { clock, runId } = await stopAcrossRestart("hold");
    const { command } = await import("./helpers/agentsKit.js");
    const cancel = await command(env.h, env.auth, "workflow.run.cancel", { runId });
    expect(cancel.status).toBe(409);
    expect(JSON.stringify(cancel.body)).toContain("RUN_HAS_UNVERIFIED_PROCESS");
    const early = await abandonOf(env, runId);
    expect(early.status).toBe(409);
    expect(JSON.stringify(early.body)).toContain("RUN_NOT_ABANDONABLE");
    expect((await readRun(env, runId)).recovery.abandonableAt).toBeDefined();
    clock.advance(WAIT);
    const res = await abandonOf(env, runId);
    expect(res.status).toBe(200);
    const read = await readRun(env, runId);
    expect(read.run.status).toBe("cancelled");
    expect(read.history.at(-1)?.cause).toEqual({ kind: "abandoned_unverified" });
    expect(read.controls[0]).toMatchObject({ operation: "stop", outcome: "rejected" });
    expect(nodeState(read, "build").attempts[0]?.state).toBe("failed");
    expect(read.recovery).toMatchObject({ abandoned: true, processStopUnverified: true });
    expect(rowCount(env, "active_run_tasks")).toBe(0);
  });

  it("a pause that could not be verified before the restart is reconciled from the gate once it can be read", async () => {
    const unreadable: GateObserver = () => "unknown";
    env = await setupScheduler({ ...PERSISTENT, orchestration: { scheduler: true, observeGate: unreadable } });
    const runId = await runningBuild();
    expect(controlData((await controlOf(env, "pause", runId)).body).control.outcome).toBe("unknown");
    env = await restartScheduler(env);
    const read = await until(env, runId, (r) => r.run.status === "paused", "the pause is confirmed after the restart");
    expect(read.controls[0]).toMatchObject({ operation: "pause", outcome: "confirmed", gateState: "closed" });
    expect(read.gate.state).toBe("closed");
    expect(env.fake.calls.start).toEqual([]);
    expect(env.h.container.orchestration.recovery).toMatchObject({ controlsReconciled: 1, runsFailed: 0, complete: true });
  });

  it("while a control still has no verdict after the restart nothing new is dispatched, even for a node that is ready and a gate that is open", async () => {
    const unreadable: GateObserver = () => "unknown";
    env = await setupScheduler({ ...PERSISTENT, orchestration: { scheduler: true, observeGate: unreadable } });
    const run = await launch(env, { nodes: [nodeOf("a", env.taskA, env.agentA), nodeOf("b", env.taskB, env.agentB)], edges: [] }, { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 } });
    const runId = run.run.runId;
    await until(env, runId, (r) => nodeState(r, "a").state === "running", "a runs");
    expect(controlData((await controlOf(env, "pause", runId)).body).control.outcome).toBe("unknown");
    env = await restartScheduler(env, { orchestration: { scheduler: true, observeGate: unreadable } });
    const read = await until(env, runId, (r) => nodeState(r, "a").attempts[0]?.state === "failed", "a is lost");
    await quiesce(env);
    expect(read.controls[0]?.outcome).toBe("unknown");
    expect(nodeState(await readRun(env, runId), "b").state).toBe("pending");
    expect(env.fake.calls.start).toEqual([]);
    expect(read.recovery.reasons.map((reason) => reason.code)).toEqual(["session_lost_on_restart", "control_unsettled"]);
  });
});

describe("a restart of a run that had nothing in flight", () => {
  it("a queued run goes on through the normal path only: the restart demoted the runtime, so nothing starts until it is checked again", async () => {
    env = await setupScheduler({ ...PERSISTENT, orchestration: { scheduler: false } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    env = await restartScheduler(env);
    const refused = await until(env, run.run.runId, (r) => nodeState(r, "build").state === "blocked", "the runtime was demoted by the restart");
    expect(nodeState(refused, "build").cause).toMatchObject({ kind: "dispatch_refused" });
    expect(env.fake.calls.start).toEqual([]);
    markRuntimeReady(env);
    await until(env, run.run.runId, (r) => nodeState(r, "build").state === "running", "the queued run starts once the runtime is checked again");
    expect(env.fake.calls.start).toHaveLength(1);
    expect(env.h.container.orchestration.recovery).toMatchObject({ runsExamined: 1, attemptsSettled: 0, attemptsLostOnRestart: 0, runsHeld: 0 });
  });

  it("a paused run stays paused after a restart and dispatches nothing", async () => {
    env = await setupScheduler(PERSISTENT);
    const runId = await runningBuild();
    controlData((await controlOf(env, "pause", runId)).body);
    env = await restartScheduler(env);
    const read = await until(env, runId, (r) => nodeState(r, "build").attempts[0]?.state === "failed", "lost");
    expect(read.run.status).toBe("paused");
    expect(env.fake.calls.start).toEqual([]);
  });
});

describe("recoverOnStart", () => {
  it("settles every attempt lost on the restart, not only the first one it meets", async () => {
    env = await setupScheduler({ ...PERSISTENT, extraTasks: 0 });
    const run = await launch(env, { nodes: [nodeOf("a", env.taskA, env.agentA), nodeOf("b", env.taskB, env.agentB)], edges: [] }, { concurrencyLimit: 2 });
    const runId = run.run.runId;
    await until(env, runId, (r) => nodeState(r, "a").state === "running" && nodeState(r, "b").state === "running", "both run");
    env = await restartScheduler(env, { orchestration: { scheduler: false } });
    const summary = recoverOnStart({ uow: { db: env.h.container.db, journal: env.h.container.journal, bus: env.h.container.bus }, ports: portsOf(env), clock: Date.now, observeGate: readGateObservation });
    expect(summary).toMatchObject({ runsExamined: 1, attemptsSettled: 2, attemptsLostOnRestart: 2, runsHeld: 1 });
    const read = await readRun(env, runId);
    expect(read.nodes.map((node) => node.attempts[0]?.state)).toEqual(["failed", "failed"]);
  });

  it("never dispatches, even when the runtime is ready: the hold is the recovery's own, not a side effect of the runtime check", async () => {
    env = await setupScheduler({ ...PERSISTENT, orchestration: { scheduler: false } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    env = await restartScheduler(env, { orchestration: { scheduler: false } });
    markRuntimeReady(env);
    const summary = recoverOnStart({ uow: { db: env.h.container.db, journal: env.h.container.journal, bus: env.h.container.bus }, ports: portsOf(env), clock: Date.now, observeGate: readGateObservation });
    expect(summary).toMatchObject({ runsExamined: 1, runsFailed: 0 });
    expect(env.fake.calls.start).toEqual([]);
    expect(rowCount(env, "node_attempts")).toBe(0);
    expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("pending");
    const scheduler = env.h.container.orchestration.scheduler;
    scheduler.attach();
    scheduler.wake();
    await until(env, run.run.runId, (r) => nodeState(r, "build").state === "running", "the scheduler itself does dispatch afterwards");
    expect(env.fake.calls.start).toHaveLength(1);
  });

  it("is idempotent: a second call settles nothing and writes nothing", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    await runningBuild();
    env = await restartScheduler(env);
    await quiesce(env);
    const before = { events: env.h.container.journal.latestSeq(), history: rowCount(env, "run_state_history"), attempts: rowCount(env, "node_attempt_state_history"), nodes: rowCount(env, "run_node_state_history") };
    const again = recoverOnStart({
      uow: { db: env.h.container.db, journal: env.h.container.journal, bus: env.h.container.bus },
      ports: portsOf(env),
      clock: Date.now,
      observeGate: readGateObservation,
    });
    expect(again).toMatchObject({ attemptsSettled: 0, attemptsLostOnRestart: 0, controlsReconciled: 0 });
    expect({ events: env.h.container.journal.latestSeq(), history: rowCount(env, "run_state_history"), attempts: rowCount(env, "node_attempt_state_history"), nodes: rowCount(env, "run_node_state_history") }).toEqual(before);
  });

  it("leaves a recovery event with counts only: no id of a session, no pid, no path", async () => {
    env = await setupScheduler({ ...PERSISTENT });
    await runningBuild();
    env = await restartScheduler(env);
    await quiesce(env);
    const events = env.h.container.journal.readAfter(0, 5000).filter((event) => event.eventType === "RunRecoveryObserved");
    expect(events).toHaveLength(1);
    expect(Object.keys(events[0]?.payload as object).sort()).toEqual(["attemptsLostOnRestart", "attemptsSettled", "runId"]);
    const serialized = JSON.stringify(env.h.container.journal.readAfter(0, 5000).filter((event) => event.entityType === "run"));
    expect(mentionsPath(serialized, env.dir.root)).toBe(false);
    expect(serialized).not.toMatch(/nativePid|pidStartedAt/);
  });

  it("does not run when the scheduler is off, and leaves no summary", async () => {
    env = await setupScheduler({ orchestration: { scheduler: false } });
    expect(env.h.container.orchestration.recovery).toBeUndefined();
  });
});
