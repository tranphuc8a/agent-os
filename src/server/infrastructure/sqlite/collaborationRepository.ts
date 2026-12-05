import { z } from "zod";
import {
  artifactRefSchema,
  handoffFieldSchema,
  type ArtifactRef,
  type HandoffField,
  type MessageKind,
  type ParticipantKind,
  type ParticipantRole,
  type TransportOutcome,
} from "../../../shared/contracts/index.js";
import type { Db } from "./database.js";

export type MessageOrigin = "browser" | "agent";

export type StoredMessage = {
  seq: number;
  messageId: string;
  kind: MessageKind;
  origin: MessageOrigin;
  senderId: string;
  senderKind: ParticipantKind;
  senderRole: ParticipantRole | null;
  recipientId: string;
  recipientKind: ParticipantKind;
  recipientRole: ParticipantRole | null;
  content: string;
  correlationId: string;
  taskId: string | null;
  runId: string | null;
  sessionId: string | null;
  relatedMessageId: string | null;
  idempotencyKey: string | null;
  requestHash: string;
  createdEventId: string;
  createdAt: string;
};

type MessageRow = {
  seq: number;
  message_id: string;
  kind: MessageKind;
  origin: MessageOrigin;
  sender_id: string;
  sender_kind: ParticipantKind;
  sender_role: ParticipantRole | null;
  recipient_id: string;
  recipient_kind: ParticipantKind;
  recipient_role: ParticipantRole | null;
  content: string;
  correlation_id: string;
  task_id: string | null;
  run_id: string | null;
  session_id: string | null;
  related_message_id: string | null;
  idempotency_key: string | null;
  request_hash: string;
  created_event_id: string;
  created_at: string;
};

const toMessage = (row: MessageRow): StoredMessage => ({
  seq: row.seq,
  messageId: row.message_id,
  kind: row.kind,
  origin: row.origin,
  senderId: row.sender_id,
  senderKind: row.sender_kind,
  senderRole: row.sender_role,
  recipientId: row.recipient_id,
  recipientKind: row.recipient_kind,
  recipientRole: row.recipient_role,
  content: row.content,
  correlationId: row.correlation_id,
  taskId: row.task_id,
  runId: row.run_id,
  sessionId: row.session_id,
  relatedMessageId: row.related_message_id,
  idempotencyKey: row.idempotency_key,
  requestHash: row.request_hash,
  createdEventId: row.created_event_id,
  createdAt: row.created_at,
});

export type NewMessage = Omit<StoredMessage, "seq">;

export function insertMessage(db: Db, message: NewMessage): void {
  db.prepare(
    `INSERT INTO messages (message_id, kind, origin, sender_id, sender_kind, sender_role, recipient_id, recipient_kind,
       recipient_role, content, correlation_id, task_id, run_id, session_id, related_message_id, idempotency_key,
       request_hash, created_event_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    message.messageId,
    message.kind,
    message.origin,
    message.senderId,
    message.senderKind,
    message.senderRole,
    message.recipientId,
    message.recipientKind,
    message.recipientRole,
    message.content,
    message.correlationId,
    message.taskId,
    message.runId,
    message.sessionId,
    message.relatedMessageId,
    message.idempotencyKey,
    message.requestHash,
    message.createdEventId,
    message.createdAt,
  );
}

export function findMessage(db: Db, messageId: string): StoredMessage | undefined {
  const row = db.prepare("SELECT * FROM messages WHERE message_id = ?").get(messageId) as MessageRow | undefined;
  return row === undefined ? undefined : toMessage(row);
}

export function findMessageByIdempotency(db: Db, senderId: string, key: string): StoredMessage | undefined {
  const row = db
    .prepare("SELECT * FROM messages WHERE sender_id = ? AND idempotency_key = ?")
    .get(senderId, key) as MessageRow | undefined;
  return row === undefined ? undefined : toMessage(row);
}

export type MessageFilter = {
  taskId?: string;
  runId?: string;
  sessionId?: string;
  correlationId?: string;
  relatedMessageId?: string;
  senderId?: string;
  recipientId?: string;
  kind?: MessageKind;
  order: "asc" | "desc";
  /** `desc`: only seq strictly below; `asc`: only seq strictly above. */
  cursor?: number;
  limit: number;
};

/** Exactly `limit` rows (the caller asks for one extra to learn whether more follow). Ordered by seq: the commit order. */
export function listMessages(db: Db, filter: MessageFilter): StoredMessage[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const equals = (column: string, value: string | undefined): void => {
    if (value === undefined) return;
    where.push(`${column} = ?`);
    args.push(value);
  };
  equals("task_id", filter.taskId);
  equals("run_id", filter.runId);
  equals("session_id", filter.sessionId);
  equals("correlation_id", filter.correlationId);
  equals("related_message_id", filter.relatedMessageId);
  equals("sender_id", filter.senderId);
  equals("recipient_id", filter.recipientId);
  equals("kind", filter.kind);
  if (filter.cursor !== undefined) {
    where.push(filter.order === "asc" ? "seq > ?" : "seq < ?");
    args.push(filter.cursor);
  }
  const direction = filter.order === "asc" ? "ASC" : "DESC";
  const rows = db
    .prepare(
      `SELECT * FROM messages ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`} ORDER BY seq ${direction} LIMIT ?`,
    )
    .all(...args, filter.limit) as MessageRow[];
  return rows.map(toMessage);
}

export type StoredHandoff = {
  seq: number;
  handoffId: string;
  messageId: string;
  summary: string | null;
  artifactRefs: ArtifactRef[];
  decisions: string[];
  openIssues: string[];
  nextAction: string | null;
  missingFields: HandoffField[];
  supersedesHandoffId: string | null;
  createdAt: string;
};

type HandoffRow = {
  seq: number;
  handoff_id: string;
  message_id: string;
  summary: string | null;
  artifact_refs_json: string;
  decisions_json: string;
  open_issues_json: string;
  next_action: string | null;
  missing_fields_json: string;
  supersedes_handoff_id: string | null;
  created_at: string;
};

const artifactListSchema = z.array(artifactRefSchema);
const textListSchema = z.array(z.string());
const fieldListSchema = z.array(handoffFieldSchema);

const toHandoff = (row: HandoffRow): StoredHandoff => ({
  seq: row.seq,
  handoffId: row.handoff_id,
  messageId: row.message_id,
  summary: row.summary,
  artifactRefs: artifactListSchema.parse(JSON.parse(row.artifact_refs_json)),
  decisions: textListSchema.parse(JSON.parse(row.decisions_json)),
  openIssues: textListSchema.parse(JSON.parse(row.open_issues_json)),
  nextAction: row.next_action,
  missingFields: fieldListSchema.parse(JSON.parse(row.missing_fields_json)),
  supersedesHandoffId: row.supersedes_handoff_id,
  createdAt: row.created_at,
});

export type NewHandoff = Omit<StoredHandoff, "seq">;

export function insertHandoff(db: Db, handoff: NewHandoff): void {
  db.prepare(
    `INSERT INTO handoffs (handoff_id, message_id, summary, artifact_refs_json, decisions_json, open_issues_json,
       next_action, missing_fields_json, supersedes_handoff_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    handoff.handoffId,
    handoff.messageId,
    handoff.summary,
    JSON.stringify(handoff.artifactRefs),
    JSON.stringify(handoff.decisions),
    JSON.stringify(handoff.openIssues),
    handoff.nextAction,
    JSON.stringify(handoff.missingFields),
    handoff.supersedesHandoffId,
    handoff.createdAt,
  );
}

export function findHandoff(db: Db, handoffId: string): StoredHandoff | undefined {
  const row = db.prepare("SELECT * FROM handoffs WHERE handoff_id = ?").get(handoffId) as HandoffRow | undefined;
  return row === undefined ? undefined : toHandoff(row);
}

export function findHandoffByMessage(db: Db, messageId: string): StoredHandoff | undefined {
  const row = db.prepare("SELECT * FROM handoffs WHERE message_id = ?").get(messageId) as HandoffRow | undefined;
  return row === undefined ? undefined : toHandoff(row);
}

/** The handoff that replaced `handoffId`, if any (at most one: unique index). */
export function findSupersedingHandoffId(db: Db, handoffId: string): string | undefined {
  const row = db.prepare("SELECT handoff_id FROM handoffs WHERE supersedes_handoff_id = ?").get(handoffId) as
    | { handoff_id: string }
    | undefined;
  return row?.handoff_id;
}

export function listHandoffIdsByMessage(db: Db, messageIds: readonly string[]): Map<string, string> {
  const statement = db.prepare("SELECT handoff_id FROM handoffs WHERE message_id = ?");
  const byMessage = new Map<string, string>();
  for (const messageId of messageIds) {
    const row = statement.get(messageId) as { handoff_id: string } | undefined;
    if (row !== undefined) byMessage.set(messageId, row.handoff_id);
  }
  return byMessage;
}

export type StoredAttempt = {
  messageId: string;
  attempt: number;
  retryOfAttempt: number | null;
  requestedBy: string;
  correlationId: string;
  createdAt: string;
};

type AttemptRow = {
  message_id: string;
  attempt: number;
  retry_of_attempt: number | null;
  requested_by: string;
  correlation_id: string;
  created_at: string;
};

const toAttempt = (row: AttemptRow): StoredAttempt => ({
  messageId: row.message_id,
  attempt: row.attempt,
  retryOfAttempt: row.retry_of_attempt,
  requestedBy: row.requested_by,
  correlationId: row.correlation_id,
  createdAt: row.created_at,
});

export function insertAttempt(db: Db, attempt: StoredAttempt): void {
  db.prepare(
    `INSERT INTO message_attempts (message_id, attempt, retry_of_attempt, requested_by, correlation_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    attempt.messageId,
    attempt.attempt,
    attempt.retryOfAttempt,
    attempt.requestedBy,
    attempt.correlationId,
    attempt.createdAt,
  );
}

export function listAttempts(db: Db, messageId: string): StoredAttempt[] {
  const rows = db
    .prepare("SELECT * FROM message_attempts WHERE message_id = ? ORDER BY attempt")
    .all(messageId) as AttemptRow[];
  return rows.map(toAttempt);
}

export type StoredTransportEvent = {
  seq: number;
  messageId: string;
  attempt: number;
  evidenceId: string;
  outcome: TransportOutcome;
  source: string;
  sourceSequence: number | null;
  reasonCode: string | null;
  observedAt: string;
  recordedAt: string;
  journalEventId: string;
  correlationId: string;
};

type TransportRow = {
  seq: number;
  message_id: string;
  attempt: number;
  evidence_id: string;
  outcome: TransportOutcome;
  source: string;
  source_sequence: number | null;
  reason_code: string | null;
  observed_at: string;
  recorded_at: string;
  journal_event_id: string;
  correlation_id: string;
};

const toTransport = (row: TransportRow): StoredTransportEvent => ({
  seq: row.seq,
  messageId: row.message_id,
  attempt: row.attempt,
  evidenceId: row.evidence_id,
  outcome: row.outcome,
  source: row.source,
  sourceSequence: row.source_sequence,
  reasonCode: row.reason_code,
  observedAt: row.observed_at,
  recordedAt: row.recorded_at,
  journalEventId: row.journal_event_id,
  correlationId: row.correlation_id,
});

export type NewTransportEvent = Omit<StoredTransportEvent, "seq">;

export function insertTransportEvent(db: Db, event: NewTransportEvent): void {
  db.prepare(
    `INSERT INTO message_transport_events (message_id, attempt, evidence_id, outcome, source, source_sequence,
       reason_code, observed_at, recorded_at, journal_event_id, correlation_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.messageId,
    event.attempt,
    event.evidenceId,
    event.outcome,
    event.source,
    event.sourceSequence,
    event.reasonCode,
    event.observedAt,
    event.recordedAt,
    event.journalEventId,
    event.correlationId,
  );
}

export function findTransportEvent(db: Db, messageId: string, evidenceId: string): StoredTransportEvent | undefined {
  const row = db
    .prepare("SELECT * FROM message_transport_events WHERE message_id = ? AND evidence_id = ?")
    .get(messageId, evidenceId) as TransportRow | undefined;
  return row === undefined ? undefined : toTransport(row);
}

/** Commit order (seq): the history keeps late and out-of-order evidence exactly where it arrived. */
export function listTransportEvents(db: Db, messageId: string): StoredTransportEvent[] {
  const rows = db
    .prepare("SELECT * FROM message_transport_events WHERE message_id = ? ORDER BY seq")
    .all(messageId) as TransportRow[];
  return rows.map(toTransport);
}

/** Transport evidence of several messages at once (one page of a list), in commit order. */
export function listTransportEventsOf(db: Db, messageIds: readonly string[]): Map<string, StoredTransportEvent[]> {
  const byMessage = new Map<string, StoredTransportEvent[]>(messageIds.map((id) => [id, []]));
  const statement = db.prepare("SELECT * FROM message_transport_events WHERE message_id = ? ORDER BY seq");
  for (const messageId of byMessage.keys()) {
    byMessage.set(messageId, (statement.all(messageId) as TransportRow[]).map(toTransport));
  }
  return byMessage;
}

export type UnansweredAttempt = { messageId: string; attempt: number };

/**
 * Attempts whose newest hand-over evidence is older than `cutoff` and that never got any later answer: handed to a
 * transport (`queued`) or stored with a route (`reason_code` NULL) but never handed over, with no `timed_out`, `sent`,
 * `failed` or `received` row. These are exactly the attempts that would otherwise stay in flight forever.
 */
export function listUnansweredAttempts(db: Db, cutoff: string): UnansweredAttempt[] {
  const rows = db
    .prepare(
      `SELECT s.message_id AS message_id, s.attempt AS attempt
         FROM message_transport_events s
        WHERE s.outcome IN ('stored', 'queued') AND (s.outcome = 'queued' OR s.reason_code IS NULL)
          AND NOT EXISTS (
            SELECT 1 FROM message_transport_events o
             WHERE o.message_id = s.message_id AND o.attempt = s.attempt
               AND o.outcome IN ('timed_out', 'sent', 'failed', 'received'))
        GROUP BY s.message_id, s.attempt
       HAVING MAX(s.recorded_at) <= ?
        ORDER BY MIN(s.seq)`,
    )
    .all(cutoff) as { message_id: string; attempt: number }[];
  return rows.map((row) => ({ messageId: row.message_id, attempt: row.attempt }));
}
