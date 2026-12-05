import {
  COLLABORATION_ERROR_CODES,
  type EvidenceRef,
  type HandoffDetail,
  type HandoffPayload,
  type MessageDetail,
  type MessageRecord,
  type MessageTransportState,
  type TransportAttempt,
} from "../../../shared/contracts/index.js";
import {
  stateOfAttempt,
  stateOfHandoff,
  stateOfMessage,
} from "../../domain/collaboration/transportState.js";
import {
  findHandoff,
  findHandoffByMessage,
  findMessage,
  findSupersedingHandoffId,
  listAttempts,
  listTransportEvents,
  type StoredHandoff,
  type StoredMessage,
  type StoredTransportEvent,
} from "../../infrastructure/sqlite/collaborationRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { collaborationFailure, type CollaborationOutcome } from "./collaborationSupport.js";

/** Transport evidence as the browser sees it: the owner's journal event behind each row, `unknown` for a timeout. */
export function evidenceOf(event: StoredTransportEvent): EvidenceRef {
  return {
    source: event.source,
    occurredAt: event.observedAt,
    eventId: event.journalEventId,
    status: event.outcome === "timed_out" ? "unknown" : "verified",
  };
}

function groupByAttempt(events: readonly StoredTransportEvent[]) {
  const attempts = new Map<number, StoredTransportEvent[]>();
  for (const event of events) {
    const list = attempts.get(event.attempt) ?? [];
    list.push(event);
    attempts.set(event.attempt, list);
  }
  return [...attempts].map(([attempt, rows]) => ({ attempt, outcomes: rows.map((row) => row.outcome) }));
}

/** The state of the message as its stored evidence proves it (`unknown` when there is none). */
export const transportStateOf = (events: readonly StoredTransportEvent[]): MessageTransportState =>
  stateOfMessage(groupByAttempt(events));

export const currentTransportState = (db: Db, messageId: string): MessageTransportState =>
  transportStateOf(listTransportEvents(db, messageId));

export function toMessageRecord(
  stored: StoredMessage,
  events: readonly StoredTransportEvent[],
  handoffId: string | undefined,
): MessageRecord {
  return {
    messageId: stored.messageId,
    kind: stored.kind,
    senderId: stored.senderId,
    senderKind: stored.senderKind,
    ...(stored.senderRole === null ? {} : { senderRole: stored.senderRole }),
    recipientId: stored.recipientId,
    recipientKind: stored.recipientKind,
    ...(stored.recipientRole === null ? {} : { recipientRole: stored.recipientRole }),
    createdAt: stored.createdAt,
    content: stored.content,
    transportState: transportStateOf(events),
    correlationId: stored.correlationId,
    ...(stored.taskId === null ? {} : { taskId: stored.taskId }),
    ...(stored.runId === null ? {} : { runId: stored.runId }),
    ...(stored.sessionId === null ? {} : { sessionId: stored.sessionId }),
    ...(stored.relatedMessageId === null ? {} : { relatedMessageId: stored.relatedMessageId }),
    ...(stored.idempotencyKey === null ? {} : { idempotencyKey: stored.idempotencyKey }),
    ...(handoffId === undefined ? {} : { handoffId }),
    evidence: events.map(evidenceOf),
  };
}

export function loadMessageRecord(db: Db, stored: StoredMessage): MessageRecord {
  const handoff = findHandoffByMessage(db, stored.messageId);
  return toMessageRecord(stored, listTransportEvents(db, stored.messageId), handoff?.handoffId);
}

export function toHandoffPayload(
  stored: StoredHandoff,
  messageState: MessageTransportState,
  supersededByHandoffId: string | undefined,
): HandoffPayload {
  return {
    handoffId: stored.handoffId,
    messageId: stored.messageId,
    ...(stored.summary === null ? {} : { summary: stored.summary }),
    artifactRefs: stored.artifactRefs,
    decisions: stored.decisions,
    openIssues: stored.openIssues,
    ...(stored.nextAction === null ? {} : { nextAction: stored.nextAction }),
    missingFields: stored.missingFields,
    state: stateOfHandoff(messageState, supersededByHandoffId),
    ...(stored.supersedesHandoffId === null ? {} : { supersedesHandoffId: stored.supersedesHandoffId }),
    ...(supersededByHandoffId === undefined ? {} : { supersededByHandoffId }),
    createdAt: stored.createdAt,
  };
}

export function loadHandoffPayload(db: Db, stored: StoredHandoff): HandoffPayload {
  return toHandoffPayload(stored, currentTransportState(db, stored.messageId), findSupersedingHandoffId(db, stored.handoffId));
}

export function loadHandoffDetail(db: Db, stored: StoredHandoff): HandoffDetail | undefined {
  const message = findMessage(db, stored.messageId);
  if (message === undefined) return undefined;
  return { handoff: loadHandoffPayload(db, stored), message: loadMessageRecord(db, message) };
}

export function loadAttempts(db: Db, messageId: string): TransportAttempt[] {
  const events = listTransportEvents(db, messageId);
  return listAttempts(db, messageId).map((attempt) => {
    const rows = events.filter((event) => event.attempt === attempt.attempt);
    return {
      attempt: attempt.attempt,
      ...(attempt.retryOfAttempt === null ? {} : { retryOfAttempt: attempt.retryOfAttempt }),
      state: stateOfAttempt(rows.map((row) => row.outcome)),
      createdAt: attempt.createdAt,
      evidence: rows.map(evidenceOf),
    };
  });
}

export function loadMessageDetail(db: Db, messageId: string): CollaborationOutcome<MessageDetail> {
  const stored = findMessage(db, messageId);
  if (stored === undefined) {
    return collaborationFailure(COLLABORATION_ERROR_CODES.messageNotFound, "Message not found", messageId);
  }
  const handoff = findHandoffByMessage(db, messageId);
  return {
    ok: true,
    data: {
      message: loadMessageRecord(db, stored),
      attempts: loadAttempts(db, messageId),
      ...(handoff === undefined ? {} : { handoff: loadHandoffPayload(db, handoff) }),
    },
  };
}

export function loadHandoffDetailById(db: Db, handoffId: string): CollaborationOutcome<HandoffDetail> {
  const stored = findHandoff(db, handoffId);
  const detail = stored === undefined ? undefined : loadHandoffDetail(db, stored);
  if (detail === undefined) {
    return collaborationFailure(COLLABORATION_ERROR_CODES.handoffNotFound, "Handoff not found", handoffId);
  }
  return { ok: true, data: detail };
}
