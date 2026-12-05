import { randomUUID } from "node:crypto";
import {
  APPROVAL_EVENT_TYPES,
  APPROVAL_PENDING_MAX,
  APPROVAL_PENDING_TTL_MS,
  type ApprovalCause,
  type AuditCategory,
  type EvidenceRef,
  type PermissionDecision,
  type PermissionLifecycle,
  type RequestApprovalPayload,
} from "../../../shared/contracts/index.js";
import { classOf, defaultReason, knownConsequences } from "../../domain/permissions/actions.js";
import { bindingHashOf } from "../../domain/permissions/binding.js";
import { addMs } from "../../domain/permissions/lifecycle.js";
import { verdictOf } from "../../domain/permissions/policy.js";
import {
  countPending,
  findApproval,
  insertApproval,
  insertConsumption,
  insertDecision,
  listByBinding,
  listOverduePending,
  type StoredApproval,
} from "../../infrastructure/sqlite/approvalRepository.js";
import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { findSession } from "../../infrastructure/sqlite/sessionRepository.js";
import type { ApprovalDecision, ApprovalGate, ApprovalRequest as GateRequest, ProjectModuleDeps } from "../projects/ports.js";
import { createWorkspaceGuard, type WorkspaceGuard } from "../projects/workspaceGuard.js";
import type { Tx } from "../unitOfWork.js";
import { bindingOf } from "./approvalGate.js";
import {
  agentActor,
  latestEvidence,
  persistWithAudit,
  SYSTEM_ACTOR,
  type OwnerContext,
} from "./approvalSupport.js";
import type { RunPolicyPort } from "./ports.js";

export type AuthorizationDeps = {
  /** MOD-03 collaborators (filesystem, platform rules). Their own gate is replaced for every check. */
  projectDeps: ProjectModuleDeps;
  gate: ApprovalGate;
  runPolicy: RunPolicyPort;
};

/** What one authorization check is about. The canonical target and the scope are derived, never supplied. */
export type AuthorizeInput = RequestApprovalPayload & { requestedBy?: string };

/** Overdue pending requests are recorded as `expired` in batches of this size. */
const SWEEP_BATCH = 100;

export type AuthorizationOutcome =
  /** No approval needed (in-scope normal action), or an approved approval was consumed (`consumed`). */
  | { kind: "granted"; decision: PermissionDecision; evidence: EvidenceRef[]; consumed?: StoredApproval }
  /** An approval is needed: `approval` is the pending request (new or existing) or, for `request`, the approved one. */
  | { kind: "approval"; decision: PermissionDecision; approval: StoredApproval; created: boolean; evidence: EvidenceRef[] }
  /** Blocked: the action must not run. */
  | { kind: "refused"; decision: PermissionDecision; code: string; message: string; evidence: EvidenceRef[] }
  | { kind: "invalid"; message: string; entityId?: string }
  | { kind: "limit" }
  | { kind: "persistence"; stage: "state" | "audit" };

type Probe = {
  guard: WorkspaceGuard;
  asked: { request?: GateRequest; decision?: ApprovalDecision };
};

/**
 * Runs MOD-03's workspace guard over the live filesystem and grant with a gate that records exactly
 * what the guard asked (the canonical target and root come from filesystem evidence, so a requester
 * can neither spell a path inside the workspace nor claim a scope).
 */
function probe(deps: AuthorizationDeps, tx: Tx, ctx: OwnerContext, input: AuthorizeInput): Probe {
  const asked: Probe["asked"] = {};
  const capturing: ApprovalGate = {
    evaluate: (request) => {
      const bound = input.sessionId === undefined ? request : { ...request, sessionId: input.sessionId };
      const decision = deps.gate.evaluate(bound);
      asked.request = bound;
      asked.decision = decision;
      return decision;
    },
  };
  const guard = createWorkspaceGuard({ ...deps.projectDeps, approvalGate: capturing, db: tx.db, now: () => ctx.now() });
  return { guard, asked };
}

function decisionOf(
  input: AuthorizeInput,
  lifecycle: PermissionLifecycle,
  reason: string,
  decisionId: string,
  checkedAt: string,
): PermissionDecision {
  return {
    decisionId,
    action: input.action,
    lifecycle,
    reason,
    projectId: input.projectId,
    ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
    ...(input.runId === undefined ? {} : { runId: input.runId }),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    checkedAt,
  };
}

/** Moves every overdue pending request to `expired` (actor system). Returns how many were recorded. */
function expireOverdueAt(tx: Tx, ctx: OwnerContext): number {
  let recorded = 0;
  for (const approval of listOverduePending(tx.db, ctx.now(), SWEEP_BATCH)) {
    const outcome = persistWithAudit(tx, ctx, {
      write: () => {
        insertDecision(tx.db, {
          approvalId: approval.approvalId,
          outcome: "expired",
          actor: SYSTEM_ACTOR,
          reasonCode: "pending_ttl_elapsed",
          correlationId: ctx.correlationId,
          decidedAt: ctx.now(),
        });
      },
      audit: {
        actor: SYSTEM_ACTOR,
        category: "approval",
        kind: "approval_expired",
        approvalId: approval.approvalId,
        projectId: approval.projectId,
        action: approval.action,
        target: approval.target,
        scope: approval.scope,
        reasonCode: "pending_ttl_elapsed",
        runId: approval.runId ?? undefined,
        sessionId: approval.sessionId ?? undefined,
      },
      event: {
        entityType: "approval",
        entityId: approval.approvalId,
        eventType: APPROVAL_EVENT_TYPES.expired,
        payload: { approvalId: approval.approvalId, projectId: approval.projectId, lifecycle: "expired" },
      },
    });
    // A failure leaves the request pending (and overdue): it is still never usable, and the next sweep retries.
    if (outcome.ok) recorded += 1;
  }
  return recorded;
}

function linkCheck(tx: Tx, input: AuthorizeInput): AuthorizationOutcome | undefined {
  if (classOf(input.action) === undefined) {
    return { kind: "invalid", message: "Unsupported action" };
  }
  const project = getProject(tx.db, input.projectId);
  if (project === undefined) return { kind: "invalid", message: "Project not found", entityId: input.projectId };
  if (input.agentId !== undefined) {
    const agent = findAgent(tx.db, input.agentId);
    if (agent === undefined || agent.lifecycle === "deleted") {
      return { kind: "invalid", message: "Agent not found", entityId: input.agentId };
    }
  }
  if (input.sessionId !== undefined) {
    const session = findSession(tx.db, input.sessionId);
    if (session === undefined) return { kind: "invalid", message: "Session not found", entityId: input.sessionId };
    if (session.projectId !== null && session.projectId !== input.projectId) {
      return { kind: "invalid", message: "The session belongs to a different project", entityId: input.sessionId };
    }
  }
  return undefined;
}

/**
 * Core of MOD-09 authorization (design §4 and §5), inside the caller's transaction:
 * validate links -> sweep overdue requests -> workspace guard over live evidence -> policy verdict ->
 * granted | pending approval (created or existing) | approved approval (peeked, or consumed when
 * `consume`) | refused. Every outcome that decides something is audited and evented in this transaction.
 */
function authorize(
  deps: AuthorizationDeps,
  tx: Tx,
  ctx: OwnerContext,
  input: AuthorizeInput,
  options: { consume: boolean },
): AuthorizationOutcome {
  const invalid = linkCheck(tx, input);
  if (invalid !== undefined) return invalid;
  expireOverdueAt(tx, ctx);

  const { guard, asked } = probe(deps, tx, ctx, input);
  const result = guard.checkWorkspaceAccess({
    projectId: input.projectId,
    requestedPath: input.requestedPath,
    action: input.action,
    ...(input.runId === undefined ? {} : { runId: input.runId }),
    ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
  });
  const now = ctx.now();
  const actor = input.requestedBy ?? agentActor(input.agentId);

  // The guard consulted the gate: the target is verified and the action needs (or has) an approval.
  if (asked.request !== undefined && asked.decision !== undefined) {
    return withApproval(deps, tx, ctx, input, { request: asked.request, decision: asked.decision, actor, now }, options);
  }

  const verdict = verdictOf(result);
  if (verdict.lifecycle === "granted") {
    return recordPermission(tx, ctx, input, {
      lifecycle: "granted",
      reason: verdict.reason,
      kind: "permission_granted",
      category: "impactful_action",
      actor,
    });
  }
  if (verdict.lifecycle === "approval_required") {
    // Approval needed but the guard had no verified canonical target to bind it to: nothing to approve.
    return recordPermission(tx, ctx, input, {
      lifecycle: "unknown",
      reason: verdict.reason,
      kind: "permission_unknown",
      category: "denial",
      actor,
      code: "PERMISSION_UNKNOWN",
    });
  }
  return recordPermission(tx, ctx, input, {
    lifecycle: verdict.lifecycle,
    reason: verdict.reason,
    kind: verdict.lifecycle === "unknown" ? "permission_unknown" : "permission_denied",
    category: "denial",
    actor,
    code: verdict.code,
  });
}

function recordPermission(
  tx: Tx,
  ctx: OwnerContext,
  input: AuthorizeInput,
  details: {
    lifecycle: "granted" | "denied" | "unknown";
    reason: string;
    kind: "permission_granted" | "permission_denied" | "permission_unknown";
    category: AuditCategory;
    actor: string;
    code?: string;
  },
): AuthorizationOutcome {
  const decisionId = randomUUID();
  const now = ctx.now();
  const persisted = persistWithAudit(tx, ctx, {
    write: () => undefined,
    audit: {
      auditId: decisionId,
      actor: details.actor,
      category: details.category,
      kind: details.kind,
      projectId: input.projectId,
      action: input.action,
      // Not canonical: the guard refused or never needed one; the requested spelling is recorded as typed.
      target: input.requestedPath,
      reasonCode: details.reason,
      runId: input.runId,
      sessionId: input.sessionId,
    },
    event: {
      entityType: "permission",
      entityId: decisionId,
      eventType: APPROVAL_EVENT_TYPES.permissionDecided,
      payload: {
        decisionId,
        projectId: input.projectId,
        action: input.action,
        lifecycle: details.lifecycle,
        reason: details.reason,
        ...(input.runId === undefined ? {} : { runId: input.runId }),
      },
    },
  });
  if (!persisted.ok) return { kind: "persistence", stage: persisted.stage };
  const decision = decisionOf(input, details.lifecycle, details.reason, decisionId, now);
  if (details.lifecycle === "granted") {
    return { kind: "granted", decision, evidence: [persisted.evidence] };
  }
  return {
    kind: "refused",
    decision,
    code: details.code ?? "PERMISSION_DENIED",
    message:
      details.lifecycle === "unknown"
        ? "The permission could not be established; the action is blocked"
        : "The action is not permitted",
    evidence: [persisted.evidence],
  };
}

function withApproval(
  deps: AuthorizationDeps,
  tx: Tx,
  ctx: OwnerContext,
  input: AuthorizeInput,
  seen: { request: GateRequest; decision: ApprovalDecision; actor: string; now: string },
  options: { consume: boolean },
): AuthorizationOutcome {
  const { request, decision, actor, now } = seen;
  const existingOf = (approvalId: string): StoredApproval => {
    const stored = findApproval(tx.db, approvalId);
    if (stored === undefined) throw new Error("approval vanished inside its own transaction");
    return stored;
  };

  if (decision.status === "pending") {
    const approval = existingOf(decision.approvalId);
    return {
      kind: "approval",
      decision: decisionOf(input, "approval_required", "approval_pending", approval.approvalId, now),
      approval,
      created: false,
      evidence: latestEvidence(tx.db, approval.approvalId),
    };
  }

  if (decision.status === "approved") {
    const approval = existingOf(decision.approvalId);
    if (!options.consume) {
      return {
        kind: "approval",
        decision: decisionOf(input, "approval_required", "approval_approved", approval.approvalId, now),
        approval,
        created: false,
        evidence: latestEvidence(tx.db, approval.approvalId),
      };
    }
    const persisted = persistWithAudit(tx, ctx, {
      write: () => {
        insertConsumption(tx.db, { approvalId: approval.approvalId, consumedAt: now, correlationId: ctx.correlationId });
      },
      audit: {
        actor,
        category: "impactful_action",
        kind: "approval_consumed",
        approvalId: approval.approvalId,
        projectId: approval.projectId,
        action: approval.action,
        target: approval.target,
        scope: approval.scope,
        runId: approval.runId ?? undefined,
        sessionId: approval.sessionId ?? undefined,
      },
      event: {
        entityType: "approval",
        entityId: approval.approvalId,
        eventType: APPROVAL_EVENT_TYPES.consumed,
        payload: { approvalId: approval.approvalId, projectId: approval.projectId, lifecycle: "approved", consumed: true },
      },
    });
    if (!persisted.ok) return { kind: "persistence", stage: persisted.stage };
    const consumed = existingOf(approval.approvalId);
    return {
      kind: "granted",
      decision: decisionOf(input, "granted", "approval_consumed", approval.approvalId, now),
      evidence: [persisted.evidence],
      consumed,
    };
  }

  // none | denied: a new pending request for exactly this binding (a denial stays visible as `supersedes`).
  if (countPending(tx.db) >= APPROVAL_PENDING_MAX) return { kind: "limit" };
  const cause: ApprovalCause = request.cause;
  const bindingHash = bindingHashOf(bindingOf(request));
  const previous = listByBinding(tx.db, bindingHash, 1)[0];
  const approvalId = randomUUID();
  const createdAt = ctx.now();
  const persisted = persistWithAudit(tx, ctx, {
    write: () => {
      insertApproval(tx.db, {
        approvalId,
        projectId: request.projectId,
        agentId: request.agentId,
        runId: request.runId,
        sessionId: request.sessionId,
        action: request.action,
        cause,
        target: request.canonicalTarget,
        scope: request.workspaceRoot,
        bindingHash,
        reason: input.reason ?? defaultReason(cause),
        consequences: knownConsequences(cause),
        supersedesApprovalId: previous?.approvalId,
        requestedBy: actor,
        correlationId: ctx.correlationId,
        createdAt,
        expiresAt: addMs(createdAt, APPROVAL_PENDING_TTL_MS),
      });
    },
    audit: {
      actor,
      category: "approval",
      kind: "approval_requested",
      approvalId,
      projectId: request.projectId,
      action: request.action,
      target: request.canonicalTarget,
      scope: request.workspaceRoot,
      reasonCode: cause,
      runId: request.runId,
      sessionId: request.sessionId,
    },
    event: {
      entityType: "approval",
      entityId: approvalId,
      eventType: APPROVAL_EVENT_TYPES.requested,
      payload: {
        approvalId,
        projectId: request.projectId,
        action: request.action,
        cause,
        lifecycle: "pending",
        ...(request.runId === undefined ? {} : { runId: request.runId }),
      },
    },
  });
  if (!persisted.ok) return { kind: "persistence", stage: persisted.stage };
  return {
    kind: "approval",
    decision: decisionOf(input, "approval_required", cause, approvalId, now),
    approval: existingOf(approvalId),
    created: true,
    evidence: [persisted.evidence],
  };
}

export type RunPolicyBlock = { kind: "run_policy_not_confirmed"; runId: string; evidence: EvidenceRef[] };

export type EnforceOutcome = AuthorizationOutcome | RunPolicyBlock;

export type AuthorizationService = {
  /** `approval.request`: creates (or returns) a pending approval; never consumes an approval. */
  request(tx: Tx, ctx: OwnerContext, input: AuthorizeInput): AuthorizationOutcome;
  /**
   * The enforcement call an executor makes right before dispatch (MOD-07 and later): same decision as
   * `request`, plus the run-policy gate and the single use of an approved approval. Not reachable from HTTP.
   */
  enforce(tx: Tx, ctx: OwnerContext, input: AuthorizeInput): EnforceOutcome;
  expireOverdue(tx: Tx, ctx: OwnerContext): number;
};

export function createAuthorizationService(deps: AuthorizationDeps): AuthorizationService {
  return {
    request: (tx, ctx, input) => authorize(deps, tx, ctx, input, { consume: false }),
    enforce: (tx, ctx, input): EnforceOutcome => {
      if (input.runId !== undefined && deps.runPolicy.statusOf(input.runId) !== "confirmed") {
        const persisted = persistWithAudit(tx, ctx, {
          write: () => undefined,
          audit: {
            actor: SYSTEM_ACTOR,
            category: "denial",
            kind: "run_policy_blocked",
            projectId: input.projectId,
            action: input.action,
            target: input.requestedPath,
            reasonCode: "RUN_POLICY_NOT_CONFIRMED",
            runId: input.runId,
            sessionId: input.sessionId,
          },
          event: {
            entityType: "permission",
            entityId: input.runId,
            eventType: APPROVAL_EVENT_TYPES.permissionDecided,
            payload: { projectId: input.projectId, lifecycle: "denied", reason: "run_policy_not_confirmed", runId: input.runId },
          },
        });
        if (!persisted.ok) return { kind: "persistence", stage: persisted.stage };
        return { kind: "run_policy_not_confirmed", runId: input.runId, evidence: [persisted.evidence] };
      }
      return authorize(deps, tx, ctx, input, { consume: true });
    },
    expireOverdue: (tx, ctx) => expireOverdueAt(tx, ctx),
  };
}
