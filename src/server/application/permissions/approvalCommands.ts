import {
  APPROVAL_APPROVE,
  APPROVAL_CANCEL,
  APPROVAL_DENY,
  APPROVAL_ERROR_CODES,
  APPROVAL_EVENT_TYPES,
  APPROVAL_REQUEST,
  APPROVAL_USABLE_WINDOW_MS,
  decideApprovalPayloadSchema,
  denyApprovalPayloadSchema,
  requestApprovalPayloadSchema,
  type ApprovalLifecycle,
  type ApprovalRequest,
  type RequestApprovalData,
} from "../../../shared/contracts/index.js";
import { addMs, isOverdue, isUsable } from "../../domain/permissions/lifecycle.js";
import {
  findApproval,
  insertDecision,
  insertRevocation,
  type StoredApproval,
} from "../../infrastructure/sqlite/approvalRepository.js";
import { getLiveGrant, getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { defineCommand, type Command, type CommandFailure, type CommandOutcome } from "../commands.js";
import type { Tx } from "../unitOfWork.js";
import {
  approvalFailure,
  approvalNotFound,
  persistenceFailure,
  persistWithAudit,
  SYSTEM_ACTOR,
  toApprovalDto,
  USER_ACTOR,
  type OwnerContext,
} from "./approvalSupport.js";
import type { AuthorizationService } from "./authorization.js";

export type ApprovalCommandDeps = AuthorizationService;

type Terminal = Exclude<ApprovalLifecycle, "pending">;

const EVENT_BY_OUTCOME = {
  approved: APPROVAL_EVENT_TYPES.approved,
  denied: APPROVAL_EVENT_TYPES.denied,
  expired: APPROVAL_EVENT_TYPES.expired,
  cancelled: APPROVAL_EVENT_TYPES.cancelled,
} as const;

const KIND_BY_OUTCOME = {
  approved: "approval_approved",
  denied: "approval_denied",
  expired: "approval_expired",
  cancelled: "approval_cancelled",
} as const;

const CATEGORY_BY_OUTCOME = {
  approved: "approval",
  denied: "denial",
  expired: "approval",
  cancelled: "approval",
} as const;

type Decision = {
  outcome: Terminal;
  actor: string;
  reasonCode?: string;
  comment?: string;
};

/**
 * Records the one decision of a pending approval: the decision row (PRIMARY KEY: at most one), its audit
 * row and, last, its event. On any failure nothing is changed (the approval stays pending) and the
 * caller answers with a failure: a decision is never reported before it is stored.
 */
function decide(tx: Tx, ctx: OwnerContext, approval: StoredApproval, decision: Decision): CommandFailure | ApprovalRequest {
  const decidedAt = ctx.now();
  const usableUntil = decision.outcome === "approved" ? addMs(decidedAt, APPROVAL_USABLE_WINDOW_MS) : undefined;
  const persisted = persistWithAudit(tx, ctx, {
    write: () => {
      insertDecision(tx.db, {
        approvalId: approval.approvalId,
        outcome: decision.outcome,
        actor: decision.actor,
        reasonCode: decision.reasonCode,
        comment: decision.comment,
        usableUntil,
        correlationId: ctx.correlationId,
        decidedAt,
      });
    },
    audit: {
      actor: decision.actor,
      category: CATEGORY_BY_OUTCOME[decision.outcome],
      kind: KIND_BY_OUTCOME[decision.outcome],
      approvalId: approval.approvalId,
      projectId: approval.projectId,
      action: approval.action,
      target: approval.target,
      scope: approval.scope,
      reasonCode: decision.reasonCode,
      runId: approval.runId ?? undefined,
      sessionId: approval.sessionId ?? undefined,
      agentId: approval.agentId ?? undefined,
    },
    event: {
      entityType: "approval",
      entityId: approval.approvalId,
      eventType: EVENT_BY_OUTCOME[decision.outcome],
      payload: {
        approvalId: approval.approvalId,
        projectId: approval.projectId,
        lifecycle: decision.outcome,
        ...(approval.runId === null ? {} : { runId: approval.runId }),
      },
    },
  });
  if (!persisted.ok) return persistenceFailure(persisted.stage, approval.approvalId);
  const stored = findApproval(tx.db, approval.approvalId);
  if (stored === undefined) throw new Error("approval vanished inside its own transaction");
  return toApprovalDto(stored, [persisted.evidence]);
}

const isFailure = (value: CommandFailure | ApprovalRequest): value is CommandFailure => "ok" in value;

/** Why a user decision cannot be taken on a request that is no longer pending (or never matched). */
function notDecidable(approval: StoredApproval, bindingHash: string): CommandFailure | undefined {
  if (approval.bindingHash !== bindingHash) {
    return approvalFailure(
      APPROVAL_ERROR_CODES.bindingMismatch,
      "The decision does not match the action, target and scope of this request; reload it",
      approval.approvalId,
    );
  }
  switch (approval.lifecycle) {
    case "pending":
      return undefined;
    case "expired":
      return approvalFailure(APPROVAL_ERROR_CODES.expired, "The approval request has expired", approval.approvalId);
    case "cancelled":
      return approvalFailure(APPROVAL_ERROR_CODES.cancelled, "The approval request was cancelled", approval.approvalId);
    case "approved":
    case "denied":
      return approvalFailure(
        APPROVAL_ERROR_CODES.alreadyDecided,
        `The approval request was already ${approval.lifecycle}`,
        approval.approvalId,
      );
  }
}

/**
 * The grant the approval was bound to must still be THE live, granted grant of an active project: same grant
 * id, not only the same root (a grant revoked and re-issued for the same root is another grant), and an
 * approval without a grant id (written before migration 9) never holds.
 */
function scopeStillHolds(tx: Tx, approval: StoredApproval): boolean {
  const project = getProject(tx.db, approval.projectId);
  if (project === undefined || project.lifecycle === "archived") return false;
  const grant = getLiveGrant(tx.db, approval.projectId);
  return (
    grant !== undefined &&
    approval.grantId !== null &&
    grant.grantId === approval.grantId &&
    grant.lifecycle === "granted" &&
    grant.canonicalWorkspaceRoot === approval.scope
  );
}

/**
 * The user withdraws an approval they approved but that no action has used yet. Lifecycle becomes `cancelled`
 * (a revocation row plus an audit record; nothing is deleted); an approval already consumed cannot be
 * withdrawn, and one whose usable window ended has nothing left to withdraw.
 */
function revokeApproved(tx: Tx, ctx: OwnerContext, approval: StoredApproval): CommandFailure | ApprovalRequest {
  if (approval.consumedAt !== null) {
    return approvalFailure(
      APPROVAL_ERROR_CODES.alreadyDecided,
      "The approval was already used by an action; it cannot be withdrawn",
      approval.approvalId,
    );
  }
  if (!isUsable(approval, ctx.now())) {
    return approvalFailure(
      APPROVAL_ERROR_CODES.expired,
      "The approval is no longer usable; there is nothing to withdraw",
      approval.approvalId,
    );
  }
  const persisted = persistWithAudit(tx, ctx, {
    write: () => {
      insertRevocation(tx.db, { approvalId: approval.approvalId, revokedAt: ctx.now(), correlationId: ctx.correlationId });
    },
    audit: {
      actor: USER_ACTOR,
      category: "approval",
      kind: "approval_cancelled",
      approvalId: approval.approvalId,
      projectId: approval.projectId,
      action: approval.action,
      target: approval.target,
      scope: approval.scope,
      reasonCode: "approved_withdrawn",
      runId: approval.runId ?? undefined,
      sessionId: approval.sessionId ?? undefined,
      agentId: approval.agentId ?? undefined,
    },
    event: {
      entityType: "approval",
      entityId: approval.approvalId,
      eventType: APPROVAL_EVENT_TYPES.cancelled,
      payload: {
        approvalId: approval.approvalId,
        projectId: approval.projectId,
        lifecycle: "cancelled",
        withdrawn: true,
        ...(approval.runId === null ? {} : { runId: approval.runId }),
      },
    },
  });
  if (!persisted.ok) return persistenceFailure(persisted.stage, approval.approvalId);
  const stored = findApproval(tx.db, approval.approvalId);
  if (stored === undefined) throw new Error("approval vanished inside its own transaction");
  return toApprovalDto(stored, [persisted.evidence]);
}

/**
 * Shared prelude of approve / deny / cancel: the request exists, matches the presented binding, is
 * pending and not overdue. An overdue request is recorded as `expired` right here (committed together
 * with the failure answer), never decided.
 */
function loadDecidable(
  tx: Tx,
  ctx: OwnerContext,
  payload: { approvalId: string; bindingHash: string },
): CommandFailure | StoredApproval {
  const approval = findApproval(tx.db, payload.approvalId);
  if (approval === undefined) return approvalNotFound(payload.approvalId);
  const refusal = notDecidable(approval, payload.bindingHash);
  if (refusal !== undefined) return refusal;
  if (isOverdue(approval.lifecycle, approval.expiresAt, ctx.now())) {
    const expired = decide(tx, ctx, approval, { outcome: "expired", actor: SYSTEM_ACTOR, reasonCode: "pending_ttl_elapsed" });
    if (isFailure(expired)) return expired;
    return approvalFailure(APPROVAL_ERROR_CODES.expired, "The approval request has expired", approval.approvalId);
  }
  return approval;
}

const isStored = (value: CommandFailure | StoredApproval): value is StoredApproval => !("ok" in value);

/** MOD-09 commands. Approving and denying exist only here: a user session with CSRF is the only way in. */
export function createApprovalCommands(service: ApprovalCommandDeps): Command[] {
  const request = defineCommand({
    name: APPROVAL_REQUEST,
    payloadSchema: requestApprovalPayloadSchema,
    handler: (tx, payload, ctx): CommandOutcome<RequestApprovalData> => {
      // The command is reachable only with the user's session + CSRF, so the actor is the user; the agent in the
      // payload is the subject the request is bound to, not the author of the audit record.
      const outcome = service.request(tx, ctx, { ...payload, requestedBy: USER_ACTOR });
      switch (outcome.kind) {
        case "invalid":
          return approvalFailure(APPROVAL_ERROR_CODES.linkInvalid, outcome.message, outcome.entityId);
        case "limit":
          return approvalFailure(
            APPROVAL_ERROR_CODES.tooManyPending,
            "Too many approval requests are waiting for a decision; decide or cancel some first",
          );
        case "persistence":
          return persistenceFailure(outcome.stage);
        case "refused":
          return approvalFailure(outcome.code, outcome.message, outcome.decision.projectId);
        case "granted":
          return { data: { decision: outcome.decision }, evidence: outcome.evidence };
        case "approval":
          return {
            data: {
              decision: outcome.decision,
              approval: toApprovalDto(outcome.approval, outcome.evidence),
            },
            evidence: outcome.evidence,
          };
      }
    },
  });

  const approve = defineCommand({
    name: APPROVAL_APPROVE,
    payloadSchema: decideApprovalPayloadSchema,
    handler: (tx, payload, ctx): CommandOutcome<ApprovalRequest> => {
      const approval = loadDecidable(tx, ctx, payload);
      if (!isStored(approval)) return approval;
      if (!scopeStillHolds(tx, approval)) {
        const cancelled = decide(tx, ctx, approval, {
          outcome: "cancelled",
          actor: SYSTEM_ACTOR,
          reasonCode: "scope_revoked",
        });
        if (isFailure(cancelled)) return cancelled;
        return approvalFailure(
          APPROVAL_ERROR_CODES.scopeRevoked,
          "The workspace grant this request was bound to is no longer in effect; the request was cancelled",
          approval.approvalId,
        );
      }
      const decided = decide(tx, ctx, approval, { outcome: "approved", actor: USER_ACTOR });
      return isFailure(decided) ? decided : { data: decided, evidence: decided.evidence };
    },
  });

  const deny = defineCommand({
    name: APPROVAL_DENY,
    payloadSchema: denyApprovalPayloadSchema,
    handler: (tx, payload, ctx): CommandOutcome<ApprovalRequest> => {
      const approval = loadDecidable(tx, ctx, payload);
      if (!isStored(approval)) return approval;
      const decided = decide(tx, ctx, approval, {
        outcome: "denied",
        actor: USER_ACTOR,
        ...(payload.comment === undefined ? {} : { comment: payload.comment }),
      });
      return isFailure(decided) ? decided : { data: decided, evidence: decided.evidence };
    },
  });

  const cancel = defineCommand({
    name: APPROVAL_CANCEL,
    payloadSchema: decideApprovalPayloadSchema,
    handler: (tx, payload, ctx): CommandOutcome<ApprovalRequest> => {
      const existing = findApproval(tx.db, payload.approvalId);
      if (existing?.lifecycle === "approved" && existing.bindingHash === payload.bindingHash) {
        const withdrawn = revokeApproved(tx, ctx, existing);
        return isFailure(withdrawn) ? withdrawn : { data: withdrawn, evidence: withdrawn.evidence };
      }
      const approval = loadDecidable(tx, ctx, payload);
      if (!isStored(approval)) return approval;
      const decided = decide(tx, ctx, approval, { outcome: "cancelled", actor: USER_ACTOR, reasonCode: "user_cancelled" });
      return isFailure(decided) ? decided : { data: decided, evidence: decided.evidence };
    },
  });

  return [request, approve, deny, cancel];
}

