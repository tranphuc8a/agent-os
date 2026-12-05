import {
  COLLABORATION_EVENT_SOURCE,
  type EvidenceRef,
} from "../../../shared/contracts/index.js";
import type { StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";
import type { CommandFailure } from "../commands.js";
import type { Tx } from "../unitOfWork.js";

export type CollaborationOutcome<D> = { ok: true; data: D; evidence?: EvidenceRef[] } | CommandFailure;

export function collaborationFailure(code: string, message: string, entityId?: string, retryable = false): CommandFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      source: COLLABORATION_EVENT_SOURCE,
      retryable,
      ...(entityId === undefined ? {} : { entityId }),
    },
  };
}

/** What every use case needs from its caller: a clock and the correlation id of the user intent. */
export type CollaborationContext = { now(): string; correlationId: string };

/** Appends an owner event inside the open transaction. Payloads carry ids, states and counts, never message text. */
export function appendCollaborationEvent(
  tx: Tx,
  ctx: CollaborationContext,
  entityType: "message" | "handoff",
  entityId: string,
  eventType: string,
  payload: Record<string, string | number | boolean | string[] | null>,
  eventId?: string,
): StoredEvent {
  return tx.appendEvent({
    entityType,
    entityId,
    eventType,
    occurredAt: ctx.now(),
    source: COLLABORATION_EVENT_SOURCE,
    correlationId: ctx.correlationId,
    ...(eventId === undefined ? {} : { eventId }),
    payload,
  });
}
