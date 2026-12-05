import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  COLLABORATION_ERROR_CODES,
  COLLABORATION_EVENT_TYPES,
  COLLABORATION_DISPATCHER_SOURCE,
  COLLABORATION_OUTBOX_SOURCE,
  COLLABORATION_REASON_CODE_MAX_LENGTH,
  COLLABORATION_RESERVED_EVIDENCE_PREFIXES,
  transportOutcomeSchema,
  type MessageTransportState,
} from "../../../shared/contracts/index.js";
import { canRetry, stateOfHandoff } from "../../domain/collaboration/transportState.js";
import type { TransportOutcome } from "../../../shared/contracts/index.js";
import {
  findHandoffByMessage,
  findMessage,
  findSupersedingHandoffId,
  findTransportEvent,
  insertAttempt,
  insertTransportEvent,
  listAttempts,
  listTransportEvents,
} from "../../infrastructure/sqlite/collaborationRepository.js";
import type { Tx } from "../unitOfWork.js";
import {
  appendCollaborationEvent,
  collaborationFailure,
  type CollaborationContext,
  type CollaborationOutcome,
} from "./collaborationSupport.js";
import { currentEvidenceConflicts, currentTransportState } from "./collaborationViews.js";

export const outboxEvidenceId = (attempt: number): string => `outbox:attempt-${attempt}`;
export const dispatchEvidenceId = (attempt: number): string => `dispatch:attempt-${attempt}`;

const RESERVED_ID = new RegExp(`^(${COLLABORATION_RESERVED_EVIDENCE_PREFIXES.join("|")}):`);

const isoSchema = z.iso.datetime();

/** What a transport adapter (or the dispatcher) hands in. Validated here: an adapter bug must not corrupt the evidence. */
export const transportEvidenceInputSchema = z.strictObject({
  messageId: z.uuid(),
  attempt: z.number().int().positive(),
  evidenceId: z.string().min(1).max(200),
  outcome: transportOutcomeSchema,
  source: z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/),
  observedAt: isoSchema,
  sourceSequence: z.number().int().nonnegative().optional(),
  reasonCode: z.string().min(1).max(COLLABORATION_REASON_CODE_MAX_LENGTH).optional(),
});
export type TransportEvidenceInput = z.infer<typeof transportEvidenceInputSchema>;

export type TransportRecorded = {
  /** False when the same evidence id was already stored: nothing was written (duplicate suppression). */
  recorded: boolean;
  previousState: MessageTransportState;
  state: MessageTransportState;
};

/**
 * Stores one piece of transport evidence (append-only) and reports the state it now proves. Evidence is never
 * rejected for arriving late or out of order: it stays in the history and the state is derived from ALL evidence
 * by the evidence order, so it can never move down (CE-006). The same `evidenceId` twice is suppressed; the same id
 * with another attempt or outcome is a conflict and writes nothing. Internal only: there is no HTTP route for it.
 */
export function recordTransportEvidence(
  tx: Tx,
  ctx: CollaborationContext,
  raw: TransportEvidenceInput,
): CollaborationOutcome<TransportRecorded> {
  const parsed = transportEvidenceInputSchema.safeParse(raw);
  if (!parsed.success) return collaborationFailure("VALIDATION_FAILED", "Invalid transport evidence");
  const input = parsed.data;
  if (input.source === COLLABORATION_OUTBOX_SOURCE || input.outcome === "stored") {
    return collaborationFailure("VALIDATION_FAILED", "The outbox source and outcome are reserved for the owner", input.messageId);
  }
  const ownerSource = input.source === COLLABORATION_DISPATCHER_SOURCE;
  if (!ownerSource && (input.outcome === "queued" || RESERVED_ID.test(input.evidenceId))) {
    return collaborationFailure(
      "VALIDATION_FAILED",
      "Only the dispatcher may record a hand-over or use an owner evidence id",
      input.messageId,
    );
  }
  const message = findMessage(tx.db, input.messageId);
  if (message === undefined) {
    return collaborationFailure(COLLABORATION_ERROR_CODES.messageNotFound, "Message not found", input.messageId);
  }
  const previousState = currentTransportState(tx.db, input.messageId);
  const existing = findTransportEvent(tx.db, input.messageId, input.evidenceId);
  if (existing !== undefined) {
    if (existing.attempt !== input.attempt || existing.outcome !== input.outcome) {
      return collaborationFailure(
        COLLABORATION_ERROR_CODES.evidenceConflict,
        "This evidence id was already recorded with another attempt or outcome",
        input.messageId,
      );
    }
    return { ok: true, data: { recorded: false, previousState, state: previousState }, evidence: [] };
  }
  if (!listAttempts(tx.db, input.messageId).some((attempt) => attempt.attempt === input.attempt)) {
    return collaborationFailure(COLLABORATION_ERROR_CODES.evidenceConflict, "The attempt does not exist", input.messageId);
  }

  const handoff = findHandoffByMessage(tx.db, input.messageId);
  const supersededBy = handoff === undefined ? undefined : findSupersedingHandoffId(tx.db, handoff.handoffId);
  const previousConflicts = currentEvidenceConflicts(tx.db, input.messageId, supersededBy);
  const journalEventId = randomUUID();
  insertTransportEvent(tx.db, {
    messageId: input.messageId,
    attempt: input.attempt,
    evidenceId: input.evidenceId,
    outcome: input.outcome,
    source: input.source,
    sourceSequence: input.sourceSequence ?? null,
    reasonCode: input.reasonCode ?? null,
    observedAt: input.observedAt,
    recordedAt: ctx.now(),
    journalEventId,
    correlationId: ctx.correlationId,
  });
  const state = currentTransportState(tx.db, input.messageId);
  appendCollaborationEvent(
    tx,
    ctx,
    "message",
    input.messageId,
    COLLABORATION_EVENT_TYPES.transportRecorded,
    {
      messageId: input.messageId,
      attempt: input.attempt,
      outcome: input.outcome,
      evidenceId: input.evidenceId,
      source: input.source,
      previousState,
      state,
      stateChanged: state !== previousState,
    },
    journalEventId,
  );
  const newConflicts = currentEvidenceConflicts(tx.db, input.messageId, supersededBy).filter(
    (kind) => !previousConflicts.includes(kind),
  );
  if (newConflicts.length > 0) {
    appendCollaborationEvent(tx, ctx, "message", input.messageId, COLLABORATION_EVENT_TYPES.evidenceConflict, {
      messageId: input.messageId,
      attempt: input.attempt,
      evidenceId: input.evidenceId,
      conflicts: newConflicts,
      handoffId: handoff?.handoffId ?? null,
    });
  }
  if (handoff !== undefined) {
    const before = stateOfHandoff(previousState, supersededBy);
    const after = stateOfHandoff(state, supersededBy);
    const eventType =
      after === "delivered"
        ? COLLABORATION_EVENT_TYPES.handoffDelivered
        : after === "failed"
          ? COLLABORATION_EVENT_TYPES.handoffDeliveryFailed
          : undefined;
    if (before !== after && eventType !== undefined) {
      appendCollaborationEvent(tx, ctx, "handoff", handoff.handoffId, eventType, {
        handoffId: handoff.handoffId,
        messageId: input.messageId,
        state: after,
      });
    }
  }
  return { ok: true, data: { recorded: true, previousState, state } };
}

/**
 * Registers a LINKED retry attempt (n + 1, `retry_of_attempt` = n) for a message whose latest attempt ENDED without
 * a receipt (`failed`, or `unknown` after a recorded timeout). It never creates a second message, so nothing is
 * duplicated; the earlier attempts and their evidence stay as they were. The new attempt starts as `stored` (in the
 * outbox, nothing more); `unroutableReason` says why no transport can take it, when that is already known.
 */
export function requestDeliveryAttempt(
  tx: Tx,
  ctx: CollaborationContext,
  messageId: string,
  requestedBy: string,
  unroutableReason?: string,
): CollaborationOutcome<{ attempt: number; previousState: MessageTransportState }> {
  if (findMessage(tx.db, messageId) === undefined) {
    return collaborationFailure(COLLABORATION_ERROR_CODES.messageNotFound, "Message not found", messageId);
  }
  const previousState = currentTransportState(tx.db, messageId);
  if (previousState === "received") {
    return collaborationFailure(
      COLLABORATION_ERROR_CODES.handoffNotDeliverable,
      "The recipient already received this message",
      messageId,
    );
  }
  const attempts = listAttempts(tx.db, messageId);
  const last = attempts[attempts.length - 1];
  const lastOutcomes: TransportOutcome[] = listTransportEvents(tx.db, messageId)
    .filter((event) => event.attempt === last?.attempt)
    .map((event) => event.outcome);
  if (!canRetry(lastOutcomes)) {
    return collaborationFailure(
      COLLABORATION_ERROR_CODES.deliveryInProgress,
      "The latest delivery attempt has not ended in failure or an unknown result",
      messageId,
    );
  }
  const attempt = (last?.attempt ?? 0) + 1;
  const at = ctx.now();
  insertAttempt(tx.db, {
    messageId,
    attempt,
    retryOfAttempt: attempt === 1 ? null : attempt - 1,
    requestedBy,
    correlationId: ctx.correlationId,
    createdAt: at,
  });
  const journalEventId = randomUUID();
  insertTransportEvent(tx.db, {
    messageId,
    attempt,
    evidenceId: outboxEvidenceId(attempt),
    outcome: "stored",
    source: COLLABORATION_OUTBOX_SOURCE,
    sourceSequence: null,
    reasonCode: unroutableReason ?? null,
    observedAt: at,
    recordedAt: at,
    journalEventId,
    correlationId: ctx.correlationId,
  });
  const state = currentTransportState(tx.db, messageId);
  appendCollaborationEvent(
    tx,
    ctx,
    "message",
    messageId,
    COLLABORATION_EVENT_TYPES.transportRecorded,
    {
      messageId,
      attempt,
      outcome: "stored",
      evidenceId: outboxEvidenceId(attempt),
      source: COLLABORATION_OUTBOX_SOURCE,
      retryOfAttempt: attempt - 1,
      previousState,
      state,
      stateChanged: state !== previousState,
    },
    journalEventId,
  );
  return { ok: true, data: { attempt, previousState } };
}
