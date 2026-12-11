import { isLostOnRestart } from "../../domain/orchestration/recovery.js";
import type { AbandonFacts } from "../../domain/orchestration/controls.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { ABANDONED_UNVERIFIED_REASON } from "../../../shared/contracts/index.js";
import { isUnsettledLifecycle } from "../../domain/sessions/lifecycle.js";
import {
  findLatestControl,
  listAbandonedRunIdsOfTasks,
  listLiveAttempts,
  listRunAttempts,
  listRunNodes,
  type StoredAttempt,
  type StoredRun,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { findSession } from "../../infrastructure/sqlite/sessionRepository.js";

/**
 * The attempts of a run that were lost on a restart and that nobody accounted for: the LATEST attempt of a node, `failed`
 * because MOD-05 could not verify its session after the backend restarted. A node whose lost attempt was retried has a newer
 * attempt, so it no longer counts: the user decided about it.
 */
export function lostOnRestartAttempts(db: Db, runId: string): StoredAttempt[] {
  const latest = new Map<string, StoredAttempt>();
  for (const attempt of listRunAttempts(db, runId)) latest.set(attempt.nodeId, attempt);
  return [...latest.values()].filter((attempt) => isLostOnRestart({ state: attempt.state, reasonCode: attempt.reason }));
}

/** What the abandon decision and its `abandonableAt` rest on, read from stored state (no clock). */
export function abandonBasisOf(db: Db, run: StoredRun): Omit<AbandonFacts, "nowMs"> {
  const latest = findLatestControl(db, run.runId);
  const lost = lostOnRestartAttempts(db, run.runId);
  const lostSince = lost.reduce((newest, attempt) => Math.max(newest, Date.parse(attempt.updatedAt)), 0);
  return {
    runState: run.status,
    latest:
      latest === undefined
        ? undefined
        : { operation: latest.operation, origin: latest.origin, outcome: latest.outcome, requestedAtMs: Date.parse(latest.requestedAt) },
    liveAttempts: listLiveAttempts(db, run.runId).length,
    lostAttempts: lost.length,
    ...(lost.length === 0 ? {} : { lostSinceMs: lostSince }),
  };
}

export const abandonFactsOf = (db: Db, run: StoredRun, nowMs: number): AbandonFacts => ({ ...abandonBasisOf(db, run), nowMs });

/**
 * The tasks, among `taskIds`, that an earlier run left with a process nobody proved stopped: the run was abandoned and
 * either one of its attempts was cancelled by the abandonment while its session is still unsettled (the session owner has
 * not recorded an end), or a node's latest attempt was lost on a restart (the session was only marked ended, nothing can
 * prove its process stopped). Maps the task to that run. Read only. It is a risk shown to the user, never a blocker: a
 * process that died long ago must not keep the task out of every later run.
 */
export function tasksWithUnverifiedProcess(db: Db, taskIds: readonly string[], options: { excludeRunId?: string } = {}): Map<string, string> {
  const wanted = new Set(taskIds);
  const flagged = new Map<string, string>();
  for (const runId of listAbandonedRunIdsOfTasks(db, taskIds)) {
    if (runId === options.excludeRunId) continue;
    const taskOf = new Map(listRunNodes(db, runId).map((node) => [node.nodeId, node.taskId]));
    const attempts = listRunAttempts(db, runId);
    const lost = new Set(lostOnRestartAttempts(db, runId).map((attempt) => attempt.attemptId));
    for (const attempt of attempts) {
      const taskId = taskOf.get(attempt.nodeId);
      if (taskId === undefined || !wanted.has(taskId) || flagged.has(taskId)) continue;
      const stillOpen =
        attempt.state === "cancelled" &&
        attempt.reason === ABANDONED_UNVERIFIED_REASON &&
        (() => {
          const session = findSession(db, attempt.sessionId);
          return session !== undefined && isUnsettledLifecycle(session.lifecycle);
        })();
      if (stillOpen || lost.has(attempt.attemptId)) flagged.set(taskId, runId);
    }
  }
  return flagged;
}
