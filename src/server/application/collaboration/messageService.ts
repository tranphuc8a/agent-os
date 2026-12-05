import { randomUUID } from "node:crypto";
import {
  COLLABORATION_ERROR_CODES,
  COLLABORATION_EVENT_SOURCE,
  COLLABORATION_EVENT_TYPES,
  COLLABORATION_OUTBOX_SOURCE,
  COLLABORATION_REASON_NO_TRANSPORT,
  COLLABORATION_USER_ID,
  createHandoffInputSchema,
  createMessageInputSchema,
  isBlankText,
  type SessionLifecycle,
  type ArtifactRef,
  type CreateHandoffInput,
  type CreateMessageInput,
  type EvidenceRef,
  type HandoffDetail,
  type MessageKind,
  type MessageRecord,
  type ParticipantKind,
  type ParticipantRole,
  type Task,
} from "../../../shared/contracts/index.js";
import { missingHandoffFields } from "../../domain/collaboration/handoffRules.js";
import { roleOnTask } from "../../domain/collaboration/participants.js";
import { stateOfHandoff } from "../../domain/collaboration/transportState.js";
import { payloadHashOf } from "../canonicalJson.js";
import {
  findHandoff,
  findHandoffByMessage,
  findMessage,
  findMessageByIdempotency,
  findSupersedingHandoffId,
  insertAttempt,
  insertHandoff,
  insertMessage,
  insertTransportEvent,
  type MessageOrigin,
  type StoredMessage,
} from "../../infrastructure/sqlite/collaborationRepository.js";
import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";
import { findSession } from "../../infrastructure/sqlite/sessionRepository.js";
import { findTask } from "../../infrastructure/sqlite/taskRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import type { Tx } from "../unitOfWork.js";
import {
  appendCollaborationEvent,
  collaborationFailure,
  type CollaborationContext,
  type CollaborationOutcome,
} from "./collaborationSupport.js";
import { currentTransportState, loadHandoffDetail, loadMessageRecord } from "./collaborationViews.js";
import type { DeliveryRouting, RunLookupPort } from "./ports.js";
import { outboxEvidenceId } from "./transportEvidence.js";

const fail = collaborationFailure;
const CODES = COLLABORATION_ERROR_CODES;

type Participant = { id: string; kind: ParticipantKind; role?: ParticipantRole };

type Draft = {
  kind: MessageKind;
  recipientId: string;
  content: string;
  taskId?: string | undefined;
  runId?: string | undefined;
  sessionId?: string | undefined;
  relatedMessageId?: string | undefined;
  correlationId?: string | undefined;
  idempotencyKey?: string | undefined;
};

type HandoffDraft = {
  summary: string | undefined;
  artifactRefs: ArtifactRef[];
  decisions: string[];
  openIssues: string[];
  nextAction: string | undefined;
  supersedesHandoffId: string | undefined;
};

export type CollaborationDeps = {
  /** Verifies a `runId` (MOD-07). The default answers `unavailable`, so a `runId` is refused. */
  runLookup: RunLookupPort;
  /** Why a message to this kind of recipient can never reach a transport; undefined when it can. Default: no transport. */
  routing?: DeliveryRouting;
};

const noTransport: DeliveryRouting = () => COLLABORATION_REASON_NO_TRANSPORT;

const ENDED_SESSIONS: readonly SessionLifecycle[] = ["stopped", "failed", "cancelled", "archived"];

/** Who is speaking. The browser path never carries an agent id: the sender is the local user, set by the backend. */
type Speaker = { origin: "browser" } | { origin: "agent"; agentId: string };

const trimmed = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text === undefined || isBlankText(text) ? undefined : text;
};

/**
 * The user is always a valid recipient. An agent must be `active` (a draft, disabled or deleted agent receives
 * nothing) and, when the message belongs to a task, must hold a role on it (MOD-04). A message with no task or
 * session (user to agent) is allowed and stays unscoped (ADR 0014).
 */
function resolveRecipient(db: Db, recipientId: string, task: Task | undefined): Participant | undefined {
  if (recipientId === COLLABORATION_USER_ID) return { id: recipientId, kind: "user" };
  const agent = findAgent(db, recipientId);
  if (agent === undefined || agent.lifecycle !== "active") return undefined;
  if (task === undefined) return { id: recipientId, kind: "agent" };
  const role = roleOnTask(task, recipientId);
  return role === undefined ? undefined : { id: recipientId, kind: "agent", role };
}

/** Hash of what the sender asked for; an idempotency key reused with different content is a conflict, not a replay. */
function requestHashOf(draft: Draft, handoff: HandoffDraft | undefined): string {
  return payloadHashOf({
    kind: draft.kind,
    recipientId: draft.recipientId,
    content: draft.content,
    taskId: draft.taskId ?? null,
    runId: draft.runId ?? null,
    sessionId: draft.sessionId ?? null,
    relatedMessageId: draft.relatedMessageId ?? null,
    correlationId: draft.correlationId ?? null,
    handoff: handoff ?? null,
  });
}

type Resolved = {
  sender: Participant;
  recipient: Participant;
  task: Task | undefined;
  runId: string | undefined;
  correlationId: string;
};

function resolveContext(
  tx: Tx,
  ctx: CollaborationContext,
  deps: CollaborationDeps,
  speaker: Speaker,
  draft: Draft,
): { ok: true; value: Resolved } | ReturnType<typeof fail> {
  const { db } = tx;
  let task: Task | undefined;
  if (draft.taskId !== undefined) {
    task = findTask(db, draft.taskId);
    if (task === undefined) return fail(CODES.taskNotFound, "The task does not exist", draft.taskId);
    if (task.lifecycle === "cancelled") return fail(CODES.taskClosed, "The task was cancelled", draft.taskId);
  }

  let sender: Participant;
  if (speaker.origin === "browser") {
    sender = { id: COLLABORATION_USER_ID, kind: "user" };
  } else {
    const agent = findAgent(db, speaker.agentId);
    if (agent === undefined || agent.lifecycle === "deleted") {
      return fail(CODES.senderInvalid, "The sending agent does not exist or was deleted", speaker.agentId);
    }
    const role = task === undefined ? undefined : roleOnTask(task, speaker.agentId);
    if (task !== undefined && role === undefined) {
      return fail(CODES.senderInvalid, "The sending agent has no role on the task", speaker.agentId);
    }
    sender = { id: speaker.agentId, kind: "agent", ...(role === undefined ? {} : { role }) };
  }

  const recipient = resolveRecipient(db, draft.recipientId, task);
  if (recipient === undefined || recipient.id === sender.id) {
    return fail(
      CODES.recipientInvalid,
      "The recipient must be the user or an active agent with a role on the task",
      draft.recipientId,
    );
  }

  if (draft.sessionId !== undefined) {
    const session = findSession(db, draft.sessionId);
    if (session === undefined) return fail(CODES.sessionNotFound, "The session does not exist", draft.sessionId);
    if (ENDED_SESSIONS.includes(session.lifecycle)) {
      return fail(CODES.sessionClosed, "The session has ended", draft.sessionId);
    }
    if (task !== undefined && session.taskId !== null && session.taskId !== task.taskId) {
      return fail(CODES.contextMismatch, "The session belongs to another task", draft.sessionId);
    }
    if (task !== undefined && session.projectId !== null && session.projectId !== task.projectId) {
      return fail(CODES.contextMismatch, "The session belongs to another project than the task", draft.sessionId);
    }
    if (speaker.origin === "agent" && session.agentId !== null && session.agentId !== speaker.agentId) {
      return fail(CODES.contextMismatch, "The session belongs to another agent", draft.sessionId);
    }
  }

  let runId: string | undefined;
  if (draft.runId !== undefined) {
    const run = deps.runLookup.lookup(draft.runId);
    if (run.status === "unavailable") {
      return fail(CODES.runUnavailable, "Runs cannot be verified yet, so a message cannot be tied to a run", draft.runId);
    }
    if (run.status === "not_found") return fail(CODES.runNotFound, "The run does not exist", draft.runId);
    if (run.status === "closed") return fail(CODES.runClosed, "The run has ended", draft.runId);
    if (task !== undefined && run.taskId !== undefined && run.taskId !== task.taskId) {
      return fail(CODES.contextMismatch, "The run belongs to another task", draft.runId);
    }
    if (task !== undefined && run.taskIds !== undefined && !run.taskIds.includes(task.taskId)) {
      return fail(CODES.contextMismatch, "The task is not a step of the run", draft.runId);
    }
    if (task !== undefined && run.projectId !== undefined && run.projectId !== task.projectId) {
      return fail(CODES.contextMismatch, "The run belongs to another project than the task", draft.runId);
    }
    if (run.agentIds !== undefined) {
      for (const participant of [sender, recipient]) {
        if (participant.kind === "agent" && !run.agentIds.includes(participant.id)) {
          return fail(CODES.contextMismatch, "The agent is not a participant of the run", participant.id);
        }
      }
    }
    runId = draft.runId;
  }

  let correlationId = draft.correlationId;
  if (draft.relatedMessageId !== undefined) {
    const related = findMessage(db, draft.relatedMessageId);
    if (related === undefined) {
      return fail(CODES.relatedNotFound, "The related message does not exist", draft.relatedMessageId);
    }
    if (task !== undefined && related.taskId !== null && related.taskId !== task.taskId) {
      return fail(CODES.contextMismatch, "The related message belongs to another task", draft.relatedMessageId);
    }
    correlationId ??= related.correlationId;
  }
  return { ok: true, value: { sender, recipient, task, runId, correlationId: correlationId ?? ctx.correlationId } };
}

function existingOutcome(
  db: Db,
  existing: StoredMessage,
  hash: string,
  handoff: boolean,
): CollaborationOutcome<MessageRecord | HandoffDetail> | undefined {
  if (existing.requestHash !== hash) {
    return fail(
      CODES.idempotencyConflict,
      "This idempotency key was already used for a different message",
      existing.messageId,
    );
  }
  const evidence: EvidenceRef[] = [
    { source: COLLABORATION_EVENT_SOURCE, occurredAt: existing.createdAt, eventId: existing.createdEventId, status: "verified" },
  ];
  if (!handoff) return { ok: true, data: loadMessageRecord(db, existing), evidence };
  const stored = findHandoffByMessage(db, existing.messageId);
  const detail = stored === undefined ? undefined : loadHandoffDetail(db, stored);
  return detail === undefined ? undefined : { ok: true, data: detail, evidence };
}

function persist(
  tx: Tx,
  ctx: CollaborationContext,
  origin: MessageOrigin,
  draft: Draft,
  resolved: Resolved,
  hash: string,
  routing: DeliveryRouting,
): StoredMessage {
  const messageId = randomUUID();
  const createdEventId = randomUUID();
  const createdAt = ctx.now();
  const stored: Omit<StoredMessage, "seq"> = {
    messageId,
    kind: draft.kind,
    origin,
    senderId: resolved.sender.id,
    senderKind: resolved.sender.kind,
    senderRole: resolved.sender.role ?? null,
    recipientId: resolved.recipient.id,
    recipientKind: resolved.recipient.kind,
    recipientRole: resolved.recipient.role ?? null,
    content: draft.content,
    correlationId: resolved.correlationId,
    taskId: draft.taskId ?? null,
    runId: resolved.runId ?? null,
    sessionId: draft.sessionId ?? null,
    relatedMessageId: draft.relatedMessageId ?? null,
    idempotencyKey: draft.idempotencyKey ?? null,
    requestHash: hash,
    createdEventId,
    createdAt,
  };
  insertMessage(tx.db, stored);
  insertAttempt(tx.db, {
    messageId,
    attempt: 1,
    retryOfAttempt: null,
    requestedBy: resolved.sender.id,
    correlationId: ctx.correlationId,
    createdAt,
  });
  // "stored" = the message is persisted in the MOD-06 outbox (ADR 0014). It claims nothing about any transport: the
  // state stays `unknown` until the dispatcher really hands the attempt to a transport (`queued`).
  const unroutableReason = routing(resolved.recipient.kind);
  insertTransportEvent(tx.db, {
    messageId,
    attempt: 1,
    evidenceId: outboxEvidenceId(1),
    outcome: "stored",
    source: COLLABORATION_OUTBOX_SOURCE,
    sourceSequence: null,
    reasonCode: unroutableReason ?? null,
    observedAt: createdAt,
    recordedAt: createdAt,
    journalEventId: createdEventId,
    correlationId: ctx.correlationId,
  });
  appendCollaborationEvent(
    tx,
    ctx,
    "message",
    messageId,
    COLLABORATION_EVENT_TYPES.messageCreated,
    {
      messageId,
      kind: draft.kind,
      senderId: stored.senderId,
      senderKind: stored.senderKind,
      recipientId: stored.recipientId,
      recipientKind: stored.recipientKind,
      taskId: stored.taskId,
      runId: stored.runId,
      sessionId: stored.sessionId,
      relatedMessageId: stored.relatedMessageId,
      correlationId: stored.correlationId,
      contentLength: draft.content.length,
      attempt: 1,
      outcome: "stored",
      reasonCode: unroutableReason ?? null,
    },
    createdEventId,
  );
  return { seq: 0, ...stored };
}

function createMessage(
  tx: Tx,
  ctx: CollaborationContext,
  deps: CollaborationDeps,
  speaker: Speaker,
  draft: Draft,
): CollaborationOutcome<MessageRecord> {
  const senderId = speaker.origin === "browser" ? COLLABORATION_USER_ID : speaker.agentId;
  const hash = requestHashOf(draft, undefined);
  if (draft.idempotencyKey !== undefined) {
    const existing = findMessageByIdempotency(tx.db, senderId, draft.idempotencyKey);
    if (existing !== undefined) return existingOutcome(tx.db, existing, hash, false) as CollaborationOutcome<MessageRecord>;
  }
  const resolved = resolveContext(tx, ctx, deps, speaker, draft);
  if (!resolved.ok) return resolved;
  const stored = persist(tx, ctx, speaker.origin, draft, resolved.value, hash, deps.routing ?? noTransport);
  return { ok: true, data: loadMessageRecord(tx.db, stored) };
}

function createHandoff(
  tx: Tx,
  ctx: CollaborationContext,
  deps: CollaborationDeps,
  speaker: Speaker,
  draft: Draft,
  handoff: HandoffDraft,
): CollaborationOutcome<HandoffDetail> {
  const senderId = speaker.origin === "browser" ? COLLABORATION_USER_ID : speaker.agentId;
  const hash = requestHashOf(draft, handoff);
  if (draft.idempotencyKey !== undefined) {
    const existing = findMessageByIdempotency(tx.db, senderId, draft.idempotencyKey);
    if (existing !== undefined) {
      const outcome = existingOutcome(tx.db, existing, hash, true);
      if (outcome !== undefined) return outcome as CollaborationOutcome<HandoffDetail>;
    }
  }
  if (draft.taskId === undefined && draft.sessionId === undefined && draft.runId === undefined) {
    return fail(CODES.contextRequired, "A handoff needs a task, session or run context");
  }
  const resolved = resolveContext(tx, ctx, deps, speaker, draft);
  if (!resolved.ok) return resolved;

  let superseded: { handoffId: string } | undefined;
  if (handoff.supersedesHandoffId !== undefined) {
    const target = findHandoff(tx.db, handoff.supersedesHandoffId);
    if (target === undefined) return fail(CODES.handoffNotFound, "The handoff to supersede does not exist", handoff.supersedesHandoffId);
    const targetMessage = findMessage(tx.db, target.messageId);
    if (
      targetMessage === undefined ||
      targetMessage.senderId !== resolved.value.sender.id ||
      targetMessage.recipientId !== resolved.value.recipient.id
    ) {
      return fail(CODES.handoffNotSupersedable, "Only the sender's own handoff to the same recipient can be superseded", target.handoffId);
    }
    const sameScope = (a: string | null, b: string | undefined): boolean => a === (b ?? null);
    if (
      !sameScope(targetMessage.taskId, draft.taskId) ||
      (targetMessage.sessionId !== null && draft.sessionId !== undefined && targetMessage.sessionId !== draft.sessionId) ||
      (targetMessage.runId !== null && resolved.value.runId !== undefined && targetMessage.runId !== resolved.value.runId)
    ) {
      return fail(CODES.handoffNotSupersedable, "A handoff can only be superseded within the same task, session and run", target.handoffId);
    }
    const state = stateOfHandoff(
      currentTransportState(tx.db, target.messageId),
      findSupersedingHandoffId(tx.db, target.handoffId),
    );
    if (state !== "pending" && state !== "failed") {
      return fail(CODES.handoffNotSupersedable, `A ${state} handoff cannot be superseded`, target.handoffId);
    }
    superseded = { handoffId: target.handoffId };
  }

  const stored = persist(tx, ctx, speaker.origin, draft, resolved.value, hash, deps.routing ?? noTransport);
  const handoffId = randomUUID();
  const missingFields = missingHandoffFields({
    summary: handoff.summary,
    artifactCount: handoff.artifactRefs.length,
    decisions: handoff.decisions,
    openIssues: handoff.openIssues,
    nextAction: handoff.nextAction,
  });
  insertHandoff(tx.db, {
    handoffId,
    messageId: stored.messageId,
    summary: handoff.summary ?? null,
    artifactRefs: handoff.artifactRefs,
    decisions: handoff.decisions,
    openIssues: handoff.openIssues,
    nextAction: handoff.nextAction ?? null,
    missingFields,
    supersedesHandoffId: superseded?.handoffId ?? null,
    createdAt: stored.createdAt,
  });
  appendCollaborationEvent(tx, ctx, "handoff", handoffId, COLLABORATION_EVENT_TYPES.handoffCreated, {
    handoffId,
    messageId: stored.messageId,
    missingFields,
    supersedesHandoffId: superseded?.handoffId ?? null,
  });
  if (superseded !== undefined) {
    appendCollaborationEvent(tx, ctx, "handoff", superseded.handoffId, COLLABORATION_EVENT_TYPES.handoffSuperseded, {
      handoffId: superseded.handoffId,
      supersededByHandoffId: handoffId,
    });
  }
  const saved = findHandoff(tx.db, handoffId);
  const detail = saved === undefined ? undefined : loadHandoffDetail(tx.db, saved);
  if (detail === undefined) throw new Error("handoff vanished inside its own transaction");
  return { ok: true, data: detail };
}

function handoffDraftOf(input: CreateHandoffInput): HandoffDraft {
  return {
    summary: trimmed(input.summary),
    artifactRefs: (input.artifactRefs ?? []).map((ref): ArtifactRef => {
      const label = trimmed(ref.label);
      return { artifactId: ref.artifactId, ...(label === undefined ? {} : { label }), verification: "unverified" };
    }),
    decisions: (input.decisions ?? []).map((item) => item.trim()),
    openIssues: (input.openIssues ?? []).map((item) => item.trim()),
    nextAction: trimmed(input.nextAction),
    supersedesHandoffId: input.supersedesHandoffId,
  };
}

const invalidInput = () => fail("VALIDATION_FAILED", "Invalid message input");

export type AgentMessageInput = Omit<CreateMessageInput, "senderId"> & { senderAgentId: string };
export type AgentHandoffInput = Omit<CreateHandoffInput, "senderId"> & { senderAgentId: string };

export type CollaborationService = {
  /** Browser path: the sender is the local user. A `senderId` that names anyone else is refused (COLLABORATION_SENDER_FORBIDDEN). */
  createFromUser(tx: Tx, ctx: CollaborationContext, input: CreateMessageInput): CollaborationOutcome<MessageRecord>;
  createHandoffFromUser(tx: Tx, ctx: CollaborationContext, input: CreateHandoffInput): CollaborationOutcome<HandoffDetail>;
  /** Internal path for MOD-07/MOD-05 (agent output). There is no HTTP route to it: the browser cannot reach it. */
  recordFromAgent(tx: Tx, ctx: CollaborationContext, input: AgentMessageInput): CollaborationOutcome<MessageRecord>;
  recordHandoffFromAgent(tx: Tx, ctx: CollaborationContext, input: AgentHandoffInput): CollaborationOutcome<HandoffDetail>;
  /** Why an attempt to this kind of recipient can never reach a transport (stored as the outbox `reasonCode`); undefined when it can. */
  unroutableReason(recipientKind: ParticipantKind): string | undefined;
};

export function createCollaborationService(deps: CollaborationDeps): CollaborationService {
  const fromUser = (input: { senderId?: string | undefined }) =>
    input.senderId !== undefined && input.senderId !== COLLABORATION_USER_ID
      ? fail(CODES.senderForbidden, "The sender is always the local user; it cannot be chosen from the browser", input.senderId)
      : undefined;
  return {
    unroutableReason: (kind) => (deps.routing ?? noTransport)(kind),
    createFromUser: (tx, ctx, raw) => {
      const parsed = createMessageInputSchema.safeParse(raw);
      if (!parsed.success) return invalidInput();
      const refusal = fromUser(parsed.data);
      if (refusal !== undefined) return refusal;
      return createMessage(tx, ctx, deps, { origin: "browser" }, parsed.data);
    },
    createHandoffFromUser: (tx, ctx, raw) => {
      const parsed = createHandoffInputSchema.safeParse(raw);
      if (!parsed.success) return invalidInput();
      const refusal = fromUser(parsed.data);
      if (refusal !== undefined) return refusal;
      const draft: Draft = { ...parsed.data, kind: "handoff", content: parsed.data.content?.trim() ?? "" };
      return createHandoff(tx, ctx, deps, { origin: "browser" }, draft, handoffDraftOf(parsed.data));
    },
    recordFromAgent: (tx, ctx, raw) => {
      const { senderAgentId, ...rest } = raw;
      const parsed = createMessageInputSchema.omit({ senderId: true }).safeParse(rest);
      if (!parsed.success) return invalidInput();
      return createMessage(tx, ctx, deps, { origin: "agent", agentId: senderAgentId }, parsed.data);
    },
    recordHandoffFromAgent: (tx, ctx, raw) => {
      const { senderAgentId, ...rest } = raw;
      const parsed = createHandoffInputSchema.omit({ senderId: true }).safeParse(rest);
      if (!parsed.success) return invalidInput();
      const draft: Draft = { ...parsed.data, kind: "handoff", content: parsed.data.content?.trim() ?? "" };
      return createHandoff(tx, ctx, deps, { origin: "agent", agentId: senderAgentId }, draft, handoffDraftOf(parsed.data));
    },
  };
}
