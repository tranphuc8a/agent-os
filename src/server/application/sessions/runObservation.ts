import { STOP_SESSION_REASONS, type EvidenceRef, type SessionLifecycle } from "../../../shared/contracts/index.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findSession, latestEvidence, stoppedReasonCode } from "../../infrastructure/sqlite/sessionRepository.js";

export type RunSessionObservation = {
  lifecycle: SessionLifecycle;
  failureCode?: string;
  verified: boolean;
  evidence: EvidenceRef[];
  /** Why a `stopped` session was stopped, when it was asked for (one of STOP_SESSION_REASONS); absent for a plain end. */
  stopReason?: string;
};

const isStopReason = (code: string | undefined): code is (typeof STOP_SESSION_REASONS)[number] =>
  code !== undefined && (STOP_SESSION_REASONS as readonly string[]).includes(code);

/**
 * What a run may read about the session of one of its attempts: the stored lifecycle and the evidence of the
 * transition into it. Never the output text, never a pid or a path.
 */
export function createRunSessionObservation(db: Db): { observe(sessionId: string): RunSessionObservation | undefined } {
  return {
    observe: (sessionId) => {
      const session = findSession(db, sessionId);
      if (session === undefined) return undefined;
      const evidence = latestEvidence(db, sessionId);
      const stopReason = session.lifecycle === "stopped" ? stoppedReasonCode(db, sessionId) : undefined;
      return {
        lifecycle: session.lifecycle,
        ...(session.failureCode === null ? {} : { failureCode: session.failureCode }),
        verified: evidence.some((item) => item.status === "verified"),
        evidence,
        ...(isStopReason(stopReason) ? { stopReason } : {}),
      };
    },
  };
}
