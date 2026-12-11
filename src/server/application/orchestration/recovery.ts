import { randomUUID } from "node:crypto";
import { ORCHESTRATION_EVENT_TYPES as EVENTS } from "../../../shared/contracts/index.js";
import { isLostOnRestart } from "../../domain/orchestration/recovery.js";
import {
  listActiveRunIds,
  listLiveAttempts,
  listRunAttempts,
  listUnsettledControls,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import { announceRunEvent } from "./orchestrationSupport.js";
import { reconcileControls, type GateObserver } from "./runControlCommands.js";
import { MAX_STEPS_PER_RUN_PASS } from "./scheduler.js";
import { loadRunFacts } from "./schedulerFacts.js";
import { runSchedulerStep } from "./schedulerSteps.js";
import type { SchedulerPorts } from "./schedulerPorts.js";

/** What the startup recovery did, in counts only (never an id, a path or a pid). */
export type RecoverySummary = {
  runsExamined: number;
  controlsReconciled: number;
  attemptsSettled: number;
  attemptsLostOnRestart: number;
  /** Runs that dispatch nothing new on their own after this recovery (an unsettled control, or a node lost on a restart). */
  runsHeld: number;
  /** Runs whose recovery failed (an unreadable snapshot, a failing port): reported through `onError`, the others went on. */
  runsFailed: number;
  /** false when a list that belongs to no run could not be read: the pass is incomplete and the scheduler must not dispatch. */
  complete: boolean;
};

export type RecoveryOptions = {
  uow: UnitOfWorkDeps;
  ports: SchedulerPorts;
  clock: () => number;
  observeGate: GateObserver;
  onError?: (error: unknown, context?: { runId?: string }) => void;
};

/**
 * The one pass that runs after a (re)start and before the scheduler may dispatch anything. It reads what is stored,
 * not what a process remembers: MOD-05 has already failed every session that could not be verified (its own startup
 * recovery, evidence `unknown`), so here the run side only FOLLOWS that evidence, without ever dispatching:
 * - the attempts whose sessions ended while the backend was away are settled first (`failed` with the session's own
 *   code, the node `waiting`/`blocked` with the cause `session_lost_on_restart`): never retried, never completed;
 * - then the controls (pause, resume, stop, time limit) that had no verdict are settled again from the gate and the
 *   attempts as they are now; a stop with a live attempt goes on with `RunStopper` (the scheduler's first pass) and is
 *   confirmed only by what the sessions then record, nothing is assumed about it;
 * - runs are left in whatever state the table gives them; the dispatch hold (an unsettled control, a lost attempt that
 *   the user has not retried) is derived from the stored facts, so it needs no state and survives every restart.
 * Idempotent: a second call finds nothing to settle and writes nothing. Not remembered across a restart, and accepted as
 * such: the retry backoff of refused dispatches and the set of stops already tried are in memory, so the first pass after
 * a restart asks again once.
 */
export function recoverOnStart(options: RecoveryOptions): RecoverySummary {
  const { uow, ports, clock } = options;
  const summary: RecoverySummary = {
    runsExamined: 0,
    controlsReconciled: 0,
    attemptsSettled: 0,
    attemptsLostOnRestart: 0,
    runsHeld: 0,
    runsFailed: 0,
    complete: true,
  };
  const fail = (error: unknown, runId?: string): void => {
    try {
      options.onError?.(error, runId === undefined ? undefined : { runId });
    } catch {
      // a logger that throws must not stop the recovery of the other runs
    }
  };
  /** One run's failure is counted and reported; it never stops the pass or the start of the backend. */
  const failedRuns = new Set<string>();
  const isolated = (runId: string, work: () => void): void => {
    try {
      work();
    } catch (error) {
      failedRuns.add(runId);
      summary.runsFailed = failedRuns.size;
      fail(error, runId);
    }
  };
  /** A failure that belongs to no run (the lists themselves): the pass is incomplete, so the caller keeps dispatch off. */
  const unscoped = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch (error) {
      summary.complete = false;
      fail(error);
      return undefined;
    }
  };

  const runIds = unscoped(() => listActiveRunIds(uow.db));
  if (runIds === undefined) return summary;
  for (const runId of runIds) {
    summary.runsExamined += 1;
    isolated(runId, () => recoverRun(options, runId, summary));
  }
  const before = unscoped(() => listUnsettledControls(uow.db));
  if (before === undefined) return summary;
  for (const control of before) {
    try {
      reconcileControls(uow, options.observeGate, clock, [control.controlId]);
    } catch (error) {
      fail(error, control.runId);
    }
  }
  const after = unscoped(() => listUnsettledControls(uow.db));
  summary.controlsReconciled = after === undefined ? 0 : Math.max(0, before.length - after.length);
  for (const runId of runIds) {
    isolated(runId, () => {
      if (loadRunFacts(uow.db, ports, runId)?.facts.hold !== undefined) summary.runsHeld += 1;
    });
  }
  return summary;
}

/** The scheduler's own steps for one run, with the dispatch hold `recovery` (they follow evidence and never dispatch). */
function recoverRun(options: RecoveryOptions, runId: string, summary: RecoverySummary): void {
  const { uow, ports, clock } = options;
  const live = new Set(listLiveAttempts(uow.db, runId).map((attempt) => attempt.attemptId));
  for (let step = 0; step < MAX_STEPS_PER_RUN_PASS; step += 1) {
    if (runSchedulerStep(uow, ports, runId, new Set(), clock, "recovery").kind !== "progressed") break;
  }
  const settled = listRunAttempts(uow.db, runId).filter((attempt) => live.has(attempt.attemptId) && attempt.state !== "pending" && attempt.state !== "running");
  const lost = settled.filter((attempt) => isLostOnRestart({ state: attempt.state, reasonCode: attempt.reason })).length;
  summary.attemptsSettled += settled.length;
  summary.attemptsLostOnRestart += lost;
  if (settled.length === 0) return;
  withTransaction(uow, (tx) => {
    const at = new Date(clock()).toISOString();
    announceRunEvent(tx, { now: () => at, correlationId: randomUUID() }, runId, EVENTS.runRecoveryObserved, {
      runId,
      attemptsSettled: settled.length,
      attemptsLostOnRestart: lost,
    });
  });
}
