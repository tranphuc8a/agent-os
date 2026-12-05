import { randomUUID } from "node:crypto";
import {
  APPROVAL_ERROR_CODES,
  APPROVAL_EVENT_SOURCE,
  type ApprovalRequest,
  type AuditCategory,
  type AuditKind,
  type AuditRecord,
  type EvidenceRef,
} from "../../../shared/contracts/index.js";
import {
  insertAudit,
  listAuditForApproval,
  type NewAudit,
  type StoredApproval,
  type StoredAudit,
} from "../../infrastructure/sqlite/approvalRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import type { CommandFailure } from "../commands.js";
import type { Tx } from "../unitOfWork.js";

/** What recording needs from the caller: a clock and the correlation id of the user intent. */
export type OwnerContext = { now(): string; correlationId: string };

export function approvalFailure(code: string, message: string, entityId?: string, retryable = false): CommandFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      source: APPROVAL_EVENT_SOURCE,
      retryable,
      ...(entityId === undefined ? {} : { entityId }),
    },
  };
}

export const approvalNotFound = (approvalId: string): CommandFailure =>
  approvalFailure(APPROVAL_ERROR_CODES.notFound, "Approval not found", approvalId);

export const ownerEvidence = (occurredAt: string, eventId?: string): EvidenceRef => ({
  source: APPROVAL_EVENT_SOURCE,
  occurredAt,
  ...(eventId === undefined ? {} : { eventId }),
  status: "verified",
});

export type AuditInput = {
  actor: string;
  category: AuditCategory;
  kind: AuditKind;
  approvalId?: string | undefined;
  projectId?: string | undefined;
  action?: string | undefined;
  target?: string | undefined;
  scope?: string | undefined;
  reasonCode?: string | undefined;
  runId?: string | undefined;
  sessionId?: string | undefined;
  agentId?: string | undefined;
  /** Use this id for the audit record (a permission decision uses it as its decisionId). */
  auditId?: string | undefined;
};

export type OwnerEventInput = {
  entityType: "approval" | "permission";
  entityId: string;
  eventType: string;
  /** Never carries a filesystem path: the browser reads those through the GET endpoints. */
  payload: Record<string, unknown>;
};

export type PersistInput = {
  /** The state change (decision, consumption, new request). Runs in a savepoint together with the audit row. */
  write: () => void;
  audit: AuditInput;
  event: OwnerEventInput;
};

export type PersistOutcome =
  | { ok: true; auditId: string; evidence: EvidenceRef }
  | { ok: false; stage: "state" | "audit" };

/**
 * The single way MOD-09 changes state: the state write and its append-only audit row commit or roll
 * back TOGETHER (savepoint inside the caller's transaction), and the domain event is appended last, only
 * once both are in place, so a rolled-back change can never leave an event that will be published.
 * A failure is reported, never swallowed: the caller must then answer with a failure and treat nothing
 * as approved, denied or consumed.
 */
export function persistWithAudit(tx: Tx, ctx: OwnerContext, input: PersistInput): PersistOutcome {
  const eventId = randomUUID();
  const auditId = input.audit.auditId ?? randomUUID();
  const occurredAt = ctx.now();
  const evidence = ownerEvidence(occurredAt, eventId);
  let stage: "state" | "audit" = "state";
  try {
    tx.db.transaction(() => {
      input.write();
      stage = "audit";
      const audit: NewAudit = {
        ...input.audit,
        auditId,
        evidence: [evidence],
        correlationId: ctx.correlationId,
        occurredAt,
      };
      insertAudit(tx.db, audit);
    })();
  } catch {
    return { ok: false, stage };
  }
  tx.appendEvent({
    eventId,
    entityType: input.event.entityType,
    entityId: input.event.entityId,
    eventType: input.event.eventType,
    occurredAt,
    source: APPROVAL_EVENT_SOURCE,
    correlationId: ctx.correlationId,
    payload: input.event.payload,
  });
  return { ok: true, auditId, evidence };
}

export function persistenceFailure(stage: "state" | "audit", entityId?: string): CommandFailure {
  return stage === "audit"
    ? approvalFailure(
        APPROVAL_ERROR_CODES.auditPersistenceFailed,
        "The audit record could not be stored; nothing was changed and the action stays blocked",
        entityId,
        true,
      )
    : approvalFailure(
        APPROVAL_ERROR_CODES.approvalNotPersisted,
        "The change could not be stored; nothing was changed and the action stays blocked",
        entityId,
        true,
      );
}

export function latestEvidence(db: Db, approvalId: string): EvidenceRef[] {
  const row = db
    .prepare("SELECT evidence_json FROM approval_audit WHERE approval_id = ? ORDER BY seq DESC LIMIT 1")
    .get(approvalId) as { evidence_json: string } | undefined;
  return row === undefined ? [] : (JSON.parse(row.evidence_json) as EvidenceRef[]);
}

/** DTO for the browser. `target` and `scope` are shown on purpose (the user needs them to decide). */
export function toApprovalDto(stored: StoredApproval, evidence: EvidenceRef[]): ApprovalRequest {
  return {
    approvalId: stored.approvalId,
    projectId: stored.projectId,
    ...(stored.agentId === null ? {} : { agentId: stored.agentId }),
    action: stored.action,
    cause: stored.cause,
    target: stored.target,
    scope: stored.scope,
    insideWorkspace: stored.cause === "destructive_action",
    ...(stored.runId === null ? {} : { runId: stored.runId }),
    ...(stored.sessionId === null ? {} : { sessionId: stored.sessionId }),
    reason: stored.reason,
    knownConsequences: stored.consequences,
    lifecycle: stored.lifecycle,
    bindingHash: stored.bindingHash,
    createdAt: stored.createdAt,
    expiresAt: stored.expiresAt,
    ...(stored.decidedAt === null ? {} : { decidedAt: stored.decidedAt }),
    ...(stored.usableUntil === null ? {} : { usableUntil: stored.usableUntil }),
    ...(stored.consumedAt === null ? {} : { consumedAt: stored.consumedAt }),
    ...(stored.revokedAt === null ? {} : { revokedAt: stored.revokedAt }),
    ...(stored.supersedesApprovalId === null ? {} : { supersedesApprovalId: stored.supersedesApprovalId }),
    evidence,
    correlationId: stored.correlationId,
  };
}

export function toAuditDto(stored: StoredAudit): AuditRecord {
  return {
    auditRecordId: stored.auditId,
    actor: stored.actor,
    action: stored.category,
    kind: stored.kind,
    entityId: stored.approvalId ?? stored.grantId ?? stored.projectId ?? stored.auditId,
    ...(stored.approvalId === undefined ? {} : { approvalId: stored.approvalId }),
    ...(stored.projectId === undefined ? {} : { projectId: stored.projectId }),
    ...(stored.action === undefined ? {} : { requestedAction: stored.action }),
    ...(stored.target === undefined ? {} : { target: stored.target }),
    ...(stored.scope === undefined ? {} : { scope: stored.scope }),
    ...(stored.grantId === undefined ? {} : { grantId: stored.grantId }),
    ...(stored.agentId === undefined ? {} : { agentId: stored.agentId }),
    ...(stored.detail === undefined ? {} : { detail: stored.detail }),
    outcome: "recorded",
    ...(stored.reasonCode === undefined ? {} : { reasonCode: stored.reasonCode }),
    occurredAt: stored.occurredAt,
    ...(stored.runId === undefined ? {} : { runId: stored.runId }),
    ...(stored.sessionId === undefined ? {} : { sessionId: stored.sessionId }),
    evidence: stored.evidence,
    correlationId: stored.correlationId,
  };
}

export const auditTrail = (db: Db, approvalId: string): AuditRecord[] =>
  listAuditForApproval(db, approvalId).map(toAuditDto);

export const USER_ACTOR = "user";
export const SYSTEM_ACTOR = "system";
export const APPLICATION_ACTOR = "application";
export const agentActor = (agentId: string | undefined): string =>
  agentId === undefined ? APPLICATION_ACTOR : `agent:${agentId}`;
