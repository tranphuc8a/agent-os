import { isLostOnRestart } from "../../domain/orchestration/recovery.js";
import type { AbandonFacts } from "../../domain/orchestration/controls.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findLatestControl, listLiveAttempts, listRunAttempts, type StoredAttempt, type StoredRun } from "../../infrastructure/sqlite/orchestrationRepository.js";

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
