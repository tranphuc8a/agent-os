import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";

/**
 * MOD-06 owns these fields (docs/design/modules/06-collaboration-engine.md §3).
 * Writes are named commands on POST /api/commands/:operation; reads are GET /api/collaboration/...
 */
export const COLLABORATION_MESSAGE_CREATE = "collaboration.message.create";
export const COLLABORATION_HANDOFF_CREATE = "collaboration.handoff.create";
export const COLLABORATION_HANDOFF_DELIVER = "collaboration.handoff.deliver";

export const COLLABORATION_MESSAGES_PATH = "/api/collaboration/messages";
export const COLLABORATION_HANDOFFS_PATH = "/api/collaboration/handoffs";

/** Owner `source` of MOD-06 domain events and of the evidence the collaboration owner itself recorded. */
export const COLLABORATION_EVENT_SOURCE = "collaboration";
/** `source` of the transport evidence written when a message (or a retry attempt) is persisted in the outbox. */
export const COLLABORATION_OUTBOX_SOURCE = "collaboration.outbox";
/** `source` of the evidence written by the dispatcher when a transport gave no answer in time. */
export const COLLABORATION_DISPATCHER_SOURCE = "collaboration.dispatcher";

/**
 * Stable identity of the one local user (ADR 0004: one user, one machine). A message whose sender is the user always
 * carries this id; the browser can never name any other sender (ADR 0014).
 */
export const COLLABORATION_USER_ID = "00000000-0000-4000-8000-000000000001";

export const MESSAGE_CONTENT_MAX_LENGTH = 20_000;
export const HANDOFF_SUMMARY_MAX_LENGTH = 20_000;
export const HANDOFF_ITEM_MAX_LENGTH = 1_000;
export const HANDOFF_NEXT_ACTION_MAX_LENGTH = 2_000;
export const HANDOFF_LIST_MAX_ITEMS = 50;
export const ARTIFACT_LABEL_MAX_LENGTH = 200;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const COLLABORATION_REASON_CODE_MAX_LENGTH = 64;
export const COLLABORATION_LIST_DEFAULT_LIMIT = 50;
export const COLLABORATION_LIST_MAX_LIMIT = 200;
/** A transport that has not answered within this time is recorded as `unknown`, never as `failed` or `received`. */
export const COLLABORATION_DELIVERY_TIMEOUT_MS = 30_000;
/** An attempt that was handed to a transport (`queued`) and has no later evidence after this long is recorded as `timed_out`. */
export const COLLABORATION_QUEUED_STALE_MS = 60_000;
export const COLLABORATION_SWEEP_INTERVAL_MS = 15_000;
/** `reasonCode` of the outbox evidence when no transport can ever take the attempt. */
export const COLLABORATION_REASON_NO_TRANSPORT = "no_transport";
export const COLLABORATION_REASON_RECIPIENT_NOT_AGENT = "recipient_not_agent";
/** evidenceId prefixes the collaboration owner reserves for itself; a transport's ids are always prefixed with its own name. */
export const COLLABORATION_RESERVED_EVIDENCE_PREFIXES = ["outbox", "dispatch", "timeout", "error", "sweep"] as const;

export const MESSAGE_KINDS = ["request", "question", "response", "report", "handoff", "error"] as const;
export const messageKindSchema = z.enum(MESSAGE_KINDS);
export type MessageKind = z.infer<typeof messageKindSchema>;

/** Kinds the browser may create with `collaboration.message.create`; a handoff has its own command. */
export const PLAIN_MESSAGE_KINDS = ["request", "question", "response", "report", "error"] as const;
export const plainMessageKindSchema = z.enum(PLAIN_MESSAGE_KINDS);

/** Transport state (CE-004). It is DERIVED from stored transport evidence, never stored or written directly. */
export const MESSAGE_TRANSPORT_STATES = ["queued", "sent", "received", "failed", "unknown"] as const;
export const messageTransportStateSchema = z.enum(MESSAGE_TRANSPORT_STATES);
export type MessageTransportState = z.infer<typeof messageTransportStateSchema>;

/**
 * What a stored transport evidence row observed. `stored` (owner outbox) and `timed_out` map to the `unknown` state;
 * `queued` (the dispatcher really handed the attempt to a transport) is the only row that proves the state `queued`.
 */
export const TRANSPORT_OUTCOMES = ["stored", "queued", "sent", "received", "failed", "timed_out"] as const;
export const transportOutcomeSchema = z.enum(TRANSPORT_OUTCOMES);
export type TransportOutcome = z.infer<typeof transportOutcomeSchema>;

/** The only outcomes a transport may report; every other row is written by the collaboration owner itself. */
export const TRANSPORT_REPORT_OUTCOMES = ["sent", "received", "failed"] as const;
export const transportReportOutcomeSchema = z.enum(TRANSPORT_REPORT_OUTCOMES);
export type TransportReportOutcome = z.infer<typeof transportReportOutcomeSchema>;

export const EVIDENCE_CONFLICTS = ["failed_and_received", "sent_and_timed_out", "received_after_superseded"] as const;
export const evidenceConflictSchema = z.enum(EVIDENCE_CONFLICTS);
export type EvidenceConflict = z.infer<typeof evidenceConflictSchema>;

export const HANDOFF_STATES = ["pending", "delivered", "failed", "superseded"] as const;
export const handoffStateSchema = z.enum(HANDOFF_STATES);
export type HandoffState = z.infer<typeof handoffStateSchema>;

export const PARTICIPANT_KINDS = ["user", "agent"] as const;
export const participantKindSchema = z.enum(PARTICIPANT_KINDS);
export type ParticipantKind = z.infer<typeof participantKindSchema>;

export const TASK_ROLES = ["owner", "contributor", "reviewer"] as const;
export const participantRoleSchema = z.enum(TASK_ROLES);
export type ParticipantRole = z.infer<typeof participantRoleSchema>;

export const HANDOFF_FIELDS = ["summary", "artifactRefs", "decisions", "openIssues", "nextAction"] as const;
export const handoffFieldSchema = z.enum(HANDOFF_FIELDS);
export type HandoffField = z.infer<typeof handoffFieldSchema>;

export const MESSAGE_ORIGINS = ["browser", "agent"] as const;

/** Stable ErrorEnvelope.code values owned by MOD-06 (design §6 plus the lookup/state codes). */
export const COLLABORATION_ERROR_CODES = {
  senderForbidden: "COLLABORATION_SENDER_FORBIDDEN",
  senderInvalid: "COLLABORATION_SENDER_INVALID",
  recipientInvalid: "COLLABORATION_RECIPIENT_INVALID",
  taskNotFound: "COLLABORATION_TASK_NOT_FOUND",
  sessionNotFound: "COLLABORATION_SESSION_NOT_FOUND",
  contextMismatch: "COLLABORATION_CONTEXT_MISMATCH",
  contextRequired: "COLLABORATION_CONTEXT_REQUIRED",
  taskClosed: "COLLABORATION_TASK_CLOSED",
  sessionClosed: "COLLABORATION_SESSION_CLOSED",
  runUnavailable: "RUN_CONTEXT_UNAVAILABLE",
  runNotFound: "COLLABORATION_RUN_NOT_FOUND",
  runClosed: "COLLABORATION_RUN_CLOSED",
  relatedNotFound: "COLLABORATION_RELATED_MESSAGE_NOT_FOUND",
  idempotencyConflict: "COLLABORATION_IDEMPOTENCY_CONFLICT",
  messageNotFound: "COLLABORATION_MESSAGE_NOT_FOUND",
  handoffNotFound: "COLLABORATION_HANDOFF_NOT_FOUND",
  handoffNotDeliverable: "COLLABORATION_HANDOFF_NOT_DELIVERABLE",
  handoffNotSupersedable: "COLLABORATION_HANDOFF_NOT_SUPERSEDABLE",
  deliveryInProgress: "COLLABORATION_DELIVERY_IN_PROGRESS",
  evidenceConflict: "COLLABORATION_EVIDENCE_CONFLICT",
} as const;

export type CollaborationErrorCode = (typeof COLLABORATION_ERROR_CODES)[keyof typeof COLLABORATION_ERROR_CODES];

export const COLLABORATION_EVENT_TYPES = {
  messageCreated: "MessageCreated",
  transportRecorded: "MessageTransportRecorded",
  handoffCreated: "HandoffCreated",
  handoffDeliveryRequested: "HandoffDeliveryRequested",
  handoffDelivered: "HandoffDelivered",
  handoffDeliveryFailed: "HandoffDeliveryFailed",
  handoffSuperseded: "HandoffSuperseded",
  evidenceConflict: "MessageEvidenceConflict",
} as const;

const idSchema = z.uuid();

export const messageIdSchema = idSchema;
export const handoffIdSchema = idSchema;

/** C0 control characters (incl. NUL) and DEL are refused, except tab, line feed and carriage return. */
export function hasDisallowedControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** A UTF-16 surrogate without its pair. SQLite would store it as U+FFFD and silently change the length, so it is refused. */
export function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Z}\s]/gu;

/** True when nothing a person can see is left: empty, whitespace, zero-width and other format or control characters only. */
export const isBlankText = (value: string | undefined): boolean => value === undefined || value.replace(INVISIBLE, "") === "";

const noControls = { message: "text contains control characters" };
const noLoneSurrogate = { message: "text contains an unpaired surrogate" };

const boundedText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !hasDisallowedControlCharacters(value), noControls)
    .refine((value) => !hasLoneSurrogate(value), noLoneSurrogate);

export const messageContentSchema = boundedText(MESSAGE_CONTENT_MAX_LENGTH).refine((value) => !isBlankText(value), {
  message: "content is empty",
});

const itemSchema = boundedText(HANDOFF_ITEM_MAX_LENGTH).refine((value) => !isBlankText(value), { message: "item is empty" });

const itemListSchema = z.array(itemSchema).max(HANDOFF_LIST_MAX_ITEMS);

export const idempotencyKeySchema = z
  .string()
  .max(IDEMPOTENCY_KEY_MAX_LENGTH)
  .regex(/^[A-Za-z0-9._:-]+$/);

/**
 * An artifact reference as the sender supplies it. MOD-14 (artifacts) does not exist yet, so the reference is kept as
 * `unverified`: only the identity and a label, never a path or an address the backend could be made to read.
 */
export const artifactRefInputSchema = z.strictObject({
  artifactId: idSchema,
  label: boundedText(ARTIFACT_LABEL_MAX_LENGTH).optional(),
});
export type ArtifactRefInput = z.infer<typeof artifactRefInputSchema>;

export const ARTIFACT_VERIFICATIONS = ["unverified", "verified"] as const;

export const artifactRefSchema = z.strictObject({
  artifactId: idSchema,
  label: z.string().optional(),
  verification: z.enum(ARTIFACT_VERIFICATIONS),
});
export type ArtifactRef = z.infer<typeof artifactRefSchema>;

/** The handoff fields the sender may supply. An empty string or list counts as "not provided". */
const handoffContentShape = {
  summary: boundedText(HANDOFF_SUMMARY_MAX_LENGTH).optional(),
  artifactRefs: z.array(artifactRefInputSchema).max(HANDOFF_LIST_MAX_ITEMS).optional(),
  decisions: itemListSchema.optional(),
  openIssues: itemListSchema.optional(),
  nextAction: boundedText(HANDOFF_NEXT_ACTION_MAX_LENGTH).optional(),
};

const contextShape = {
  taskId: idSchema.optional(),
  runId: idSchema.optional(),
  sessionId: idSchema.optional(),
  relatedMessageId: idSchema.optional(),
  correlationId: idSchema.optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
};

/**
 * `senderId` is accepted only so that a forged one gets a clear refusal (COLLABORATION_SENDER_FORBIDDEN): from the
 * browser the sender is ALWAYS the local user, derived by the backend from the session.
 */
const browserSenderShape = { senderId: idSchema.optional() };

/** `collaboration.message.create` payload (browser). */
export const createMessageInputSchema = z.strictObject({
  kind: plainMessageKindSchema,
  recipientId: idSchema,
  content: messageContentSchema,
  ...contextShape,
  ...browserSenderShape,
});
export type CreateMessageInput = z.infer<typeof createMessageInputSchema>;

/** `collaboration.handoff.create` payload (browser). `content` is an optional covering note; it is never invented. */
export const createHandoffInputSchema = z.strictObject({
  recipientId: idSchema,
  content: boundedText(MESSAGE_CONTENT_MAX_LENGTH).optional(),
  supersedesHandoffId: handoffIdSchema.optional(),
  ...handoffContentShape,
  ...contextShape,
  ...browserSenderShape,
});
export type CreateHandoffInput = z.infer<typeof createHandoffInputSchema>;

export const deliverHandoffInputSchema = z.strictObject({ handoffId: handoffIdSchema });
export type DeliverHandoffInput = z.infer<typeof deliverHandoffInputSchema>;

/** One transport evidence row as the browser sees it; `outcome`, `reasonCode` and `sourceSequence` are what the source actually said. */
export const transportEvidenceRefSchema = evidenceRefSchema.extend({
  outcome: transportOutcomeSchema,
  reasonCode: z.string().optional(),
  sourceSequence: z.number().int().nonnegative().optional(),
});
export type TransportEvidenceRef = z.infer<typeof transportEvidenceRefSchema>;

export const messageRecordSchema = z.object({
  messageId: messageIdSchema,
  kind: messageKindSchema,
  senderId: idSchema,
  senderKind: participantKindSchema,
  senderRole: participantRoleSchema.optional(),
  recipientId: idSchema,
  recipientKind: participantKindSchema,
  recipientRole: participantRoleSchema.optional(),
  createdAt: z.iso.datetime(),
  content: z.string(),
  /** Derived from the transport evidence of the message; `received` never means read or accepted. */
  transportState: messageTransportStateSchema,
  correlationId: idSchema,
  taskId: idSchema.optional(),
  runId: idSchema.optional(),
  sessionId: idSchema.optional(),
  relatedMessageId: messageIdSchema.optional(),
  idempotencyKey: z.string().optional(),
  handoffId: handoffIdSchema.optional(),
  /** True when the stored evidence contradicts itself (failed and received, sent and timed out, a receipt after superseded). */
  evidenceConflict: z.literal(true).optional(),
  evidence: z.array(transportEvidenceRefSchema),
});
export type MessageRecord = z.infer<typeof messageRecordSchema>;

export const handoffPayloadSchema = z.object({
  handoffId: handoffIdSchema,
  messageId: messageIdSchema,
  summary: z.string().optional(),
  artifactRefs: z.array(artifactRefSchema),
  decisions: z.array(z.string()),
  openIssues: z.array(z.string()),
  nextAction: z.string().optional(),
  /** Computed by the backend from what was actually supplied; the client cannot declare it. */
  missingFields: z.array(handoffFieldSchema),
  state: handoffStateSchema,
  supersedesHandoffId: handoffIdSchema.optional(),
  supersededByHandoffId: handoffIdSchema.optional(),
  evidenceConflict: z.literal(true).optional(),
  createdAt: z.iso.datetime(),
});
export type HandoffPayload = z.infer<typeof handoffPayloadSchema>;

export const handoffDetailSchema = z.object({
  handoff: handoffPayloadSchema,
  message: messageRecordSchema,
});
export type HandoffDetail = z.infer<typeof handoffDetailSchema>;

/** One transport attempt: attempt 1 is the original send, every later attempt is a linked retry of the one before. */
export const transportAttemptSchema = z.object({
  attempt: z.number().int().positive(),
  retryOfAttempt: z.number().int().positive().optional(),
  state: messageTransportStateSchema,
  createdAt: z.iso.datetime(),
  evidenceConflict: z.literal(true).optional(),
  evidence: z.array(transportEvidenceRefSchema),
});
export type TransportAttempt = z.infer<typeof transportAttemptSchema>;

export const messageDetailSchema = z.object({
  message: messageRecordSchema,
  attempts: z.array(transportAttemptSchema),
  handoff: handoffPayloadSchema.optional(),
});
export type MessageDetail = z.infer<typeof messageDetailSchema>;

export const messageListSchema = z.object({
  messages: z.array(messageRecordSchema),
  nextCursor: z.string().optional(),
});
export type MessageList = z.infer<typeof messageListSchema>;

const decimal = (max: number) =>
  z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(max));

export const messageOrderSchema = z.enum(["asc", "desc"]);

/**
 * `GET /api/collaboration/messages`. `desc` (default) = newest first, `cursor` = seq of the last message returned
 * (the next page has a lower seq); `asc` = oldest first (conversation order), the next page has a higher seq.
 */
export const listMessagesQuerySchema = z.strictObject({
  taskId: idSchema.optional(),
  runId: idSchema.optional(),
  sessionId: idSchema.optional(),
  correlationId: idSchema.optional(),
  relatedMessageId: idSchema.optional(),
  senderId: idSchema.optional(),
  recipientId: idSchema.optional(),
  kind: messageKindSchema.optional(),
  order: messageOrderSchema.optional(),
  limit: decimal(COLLABORATION_LIST_MAX_LIMIT).pipe(z.number().min(1)).optional(),
  cursor: decimal(Number.MAX_SAFE_INTEGER).optional(),
});
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;
