import type { EvidenceRef, SessionLifecycle } from "../../../shared/contracts/index.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findSession, latestEvidence } from "../../infrastructure/sqlite/sessionRepository.js";

export type RunSessionObservation = {
  lifecycle: SessionLifecycle;
  failureCode?: string;
  verified: boolean;
  evidence: EvidenceRef[];
};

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
      return {
        lifecycle: session.lifecycle,
        ...(session.failureCode === null ? {} : { failureCode: session.failureCode }),
        verified: evidence.some((item) => item.status === "verified"),
        evidence,
      };
    },
  };
}
