import {
  SESSION_ERROR_CODES,
  SESSION_EVENT_SOURCE,
  SESSION_EVENT_TYPES,
  SESSION_RUNTIME_EVIDENCE_SOURCE,
  type EvidenceRef,
  type Session,
  type SessionLifecycle,
} from "../../../shared/contracts/index.js";
import { canTransitionSession } from "../../domain/sessions/lifecycle.js";
import type { StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";
import {
  findSession,
  insertHistory,
  latestEvidence,
  updateLifecycle,
  type StoredSession,
} from "../../infrastructure/sqlite/sessionRepository.js";
import type { CommandFailure } from "../commands.js";
import type { Tx } from "../unitOfWork.js";

export type SessionEventContext = { now(): string; correlationId: string };

export type SessionOutcome<D> = { ok: true; data: D } | CommandFailure;

export function sessionFailure(code: string, message: string, entityId?: string, retryable = false): CommandFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      source: SESSION_EVENT_SOURCE,
      retryable,
      ...(entityId === undefined ? {} : { entityId }),
    },
  };
}

export const sessionNotFound = (sessionId: string): CommandFailure =>
  sessionFailure(SESSION_ERROR_CODES.notFound, "Session not found", sessionId);

export type SessionEventPayload = Record<string, unknown>;

/** Appends an owner event inside the open transaction. Payloads never carry pids or absolute paths. */
export function appendSessionEvent(
  tx: Tx,
  ctx: SessionEventContext,
  sessionId: string,
  eventType: string,
  payload: SessionEventPayload,
  sequence?: number,
): StoredEvent {
  return tx.appendEvent({
    entityType: "session",
    entityId: sessionId,
    eventType,
    occurredAt: ctx.now(),
    source: SESSION_EVENT_SOURCE,
    correlationId: ctx.correlationId,
    ...(sequence === undefined ? {} : { sequence }),
    payload,
  });
}

/** Evidence the session owner produced by observing the runtime itself (start failure, stream end). */
export function ownerEvidence(at: string): EvidenceRef {
  return { source: SESSION_EVENT_SOURCE, occurredAt: at, status: "verified" };
}

export function runtimeEvidence(at: string, eventId?: string): EvidenceRef {
  return {
    source: SESSION_RUNTIME_EVIDENCE_SOURCE,
    occurredAt: at,
    ...(eventId === undefined ? {} : { eventId }),
    status: "verified",
  };
}

export type TransitionRequest = {
  to: SessionLifecycle;
  evidence: EvidenceRef[];
  /** Stable code recorded in history and the event (`failed` also stores it as failure_code). */
  reasonCode?: string;
  detail?: Record<string, string | number | null>;
};

/**
 * The single place a lifecycle changes: table check, row update, append-only history row and the
 * SessionLifecycleChanged event, all inside the caller's transaction. Returns undefined (and writes
 * nothing) when the transition is not allowed by the table; the caller decides what that means.
 */
export function applySessionTransition(
  tx: Tx,
  ctx: SessionEventContext,
  session: StoredSession,
  request: TransitionRequest,
): StoredSession | undefined {
  if (!canTransitionSession(session.lifecycle, request.to)) return undefined;
  const at = ctx.now();
  updateLifecycle(tx.db, {
    sessionId: session.sessionId,
    lifecycle: request.to,
    updatedAt: at,
    ...(request.to === "failed" && request.reasonCode !== undefined ? { failureCode: request.reasonCode } : {}),
  });
  insertHistory(tx.db, {
    sessionId: session.sessionId,
    from: session.lifecycle,
    to: request.to,
    ...(request.reasonCode === undefined ? {} : { reasonCode: request.reasonCode }),
    evidence: request.evidence,
    ...(request.detail === undefined ? {} : { detail: request.detail }),
    correlationId: ctx.correlationId,
    at,
  });
  appendSessionEvent(tx, ctx, session.sessionId, SESSION_EVENT_TYPES.lifecycleChanged, {
    sessionId: session.sessionId,
    from: session.lifecycle,
    to: request.to,
    ...(request.reasonCode === undefined ? {} : { reasonCode: request.reasonCode }),
  });
  const updated = findSession(tx.db, session.sessionId);
  if (updated === undefined) throw new Error("session vanished inside its own transaction");
  return updated;
}

/** DTO for the browser: no pid, no handle id, no paths. `evidence` is the proof behind the current state. */
export function toSessionDto(stored: StoredSession, evidence: EvidenceRef[]): Session {
  return {
    sessionId: stored.sessionId,
    lifecycle: stored.lifecycle,
    runtimeId: stored.runtimeId,
    ...(stored.agentId === null ? {} : { agentId: stored.agentId }),
    ...(stored.agentSnapshotId === null ? {} : { agentSnapshotId: stored.agentSnapshotId }),
    ...(stored.projectId === null ? {} : { projectId: stored.projectId }),
    ...(stored.taskId === null ? {} : { taskId: stored.taskId }),
    ...(stored.runId === null ? {} : { runId: stored.runId }),
    ...(stored.name === null ? {} : { name: stored.name }),
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    ...(stored.lastActivityAt === null ? {} : { lastActivityAt: stored.lastActivityAt }),
    ...(stored.outputCursor === 0 ? {} : { outputCursor: String(stored.outputCursor) }),
    ...(stored.failureCode === null ? {} : { failureCode: stored.failureCode }),
    evidence,
  };
}

export function loadSessionDto(tx: Tx, sessionId: string): Session {
  const stored = findSession(tx.db, sessionId);
  if (stored === undefined) throw new Error("session vanished inside its own transaction");
  return toSessionDto(stored, latestEvidence(tx.db, sessionId));
}
