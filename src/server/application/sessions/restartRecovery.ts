import { randomUUID } from "node:crypto";
import {
  SESSION_ERROR_CODES,
  SESSION_RECOVERY_EVIDENCE_SOURCE,
} from "../../../shared/contracts/index.js";
import { listSessionsInLifecycles } from "../../infrastructure/sqlite/sessionRepository.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import { applySessionTransition } from "./sessionSupport.js";

const UNSETTLED = ["creating", "running", "waiting"] as const;

/**
 * After a restart no process handle survives, so a session that was creating/running/waiting cannot be
 * verified: it becomes `failed` (SESSION_BACKEND_RESTARTED) with evidence of status `unknown` that says so.
 * The stored pid and its start time go to the history detail, for MOD-16 to deal with an orphaned process
 * later. This NEVER signals or kills anything by pid (a pid can be reused by an unrelated process) and
 * spawns nothing. Returns how many sessions were settled.
 */
export function failUnsettledSessionsAfterRestart(deps: UnitOfWorkDeps, clock: () => number = Date.now): number {
  const stale = listSessionsInLifecycles(deps.db, UNSETTLED);
  if (stale.length === 0) return 0;
  const correlationId = randomUUID();
  const now = (): string => new Date(clock()).toISOString();
  withTransaction(deps, (tx) => {
    for (const session of stale) {
      applySessionTransition(
        tx,
        { now, correlationId },
        session,
        {
          to: "failed",
          reasonCode: SESSION_ERROR_CODES.backendRestarted,
          evidence: [{ source: SESSION_RECOVERY_EVIDENCE_SOURCE, occurredAt: now(), status: "unknown" }],
          detail: {
            note: "Process state could not be verified after the backend restarted",
            nativePid: session.nativePid,
            pidStartedAt: session.pidStartedAt,
            previousLifecycle: session.lifecycle,
          },
        },
      );
    }
  });
  return stale.length;
}
