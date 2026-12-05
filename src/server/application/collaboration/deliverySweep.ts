import {
  COLLABORATION_DISPATCHER_SOURCE,
} from "../../../shared/contracts/index.js";
import { findMessage, listUnansweredAttempts } from "../../infrastructure/sqlite/collaborationRepository.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import { recordTransportEvidence } from "./transportEvidence.js";

export const sweepEvidenceId = (attempt: number): string => `sweep:attempt-${attempt}`;

/**
 * Gives every attempt that was handed to a transport (or only stored with a route) and never answered a way out:
 * a `timed_out` row (append-only, nothing is updated), so the state is `unknown` and a linked retry becomes possible.
 * Only attempts whose newest hand-over evidence is at or before `cutoff` are touched. Returns how many were closed.
 */
export function sweepUnansweredAttempts(
  uow: UnitOfWorkDeps,
  options: { now: () => number; cutoffMs: number; reasonCode: string; onError?: (error: unknown) => void },
): number {
  const cutoff = new Date(options.cutoffMs).toISOString();
  let closed = 0;
  for (const target of listUnansweredAttempts(uow.db, cutoff)) {
    const message = findMessage(uow.db, target.messageId);
    if (message === undefined) continue;
    try {
      const outcome = withTransaction(uow, (tx) =>
        recordTransportEvidence(
          tx,
          { now: () => new Date(options.now()).toISOString(), correlationId: message.correlationId },
          {
            messageId: target.messageId,
            attempt: target.attempt,
            evidenceId: sweepEvidenceId(target.attempt),
            outcome: "timed_out",
            source: COLLABORATION_DISPATCHER_SOURCE,
            observedAt: new Date(options.now()).toISOString(),
            reasonCode: options.reasonCode,
          },
        ),
      );
      if (outcome.ok && outcome.data.recorded) closed += 1;
      else if (!outcome.ok) options.onError?.(new Error(`sweep refused: ${outcome.error.code}`));
    } catch (error) {
      options.onError?.(error);
    }
  }
  return closed;
}
