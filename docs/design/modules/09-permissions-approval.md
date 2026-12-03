# MOD-09 — Permissions & Approval Technical Design

## 1. Requirement/source mapping

- Primary: FR-041, FR-042, FR-043, FR-044, FR-045, FR-046; P0.
- P1: FR-047–FR-048 (detailed permission configuration and autonomy presets).
- Cross-module: FR-010/FR-012/FR-035/FR-037 (agent/runtime/run controls), FR-015/FR-016 (workspace scope), MOD-10–MOD-11 future enforcement.
- Success criteria: SC-008, SC-010.
- MOD requirements: PA-001–PA-010.
- Source authority: `docs/spec.md`, `docs/modules/09-permissions-approval.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

- `src/server/domain/permissions/` — approval entities, action bindings and authorization decisions.
- `src/server/domain/audit/` — append-only audit record semantics.
- `src/server/application/permissions/` — authorization, approval, denial and scope-revalidation use cases.
- `src/server/infrastructure/filesystem/` — consumes workspace/symlink evidence produced by MOD-03; performs no approval itself.
- `src/server/http/permissions-handlers.ts` — named, allow-listed same-origin approval and grant use cases; the browser receives typed decisions and results only.
- `src/client/features/permissions-approval/` — browser presentation and API/event consumption only.
- MOD-09 is the enforcement/decision owner. MOD-03 supplies canonical scope. MOD-07 coordinates scheduler checkpoints; MOD-16 persists/reconciles the records.

## 3. Public interfaces

```ts
type PermissionDecision = {
  decisionId: string;
  agentId: string;
  action: string;
  target: string;
  scope: string;
  runId?: string;
  taskId?: string;
  sessionId?: string;
  lifecycle: "granted" | "denied" | "approval_required" | "unknown";
  evidence: EvidenceRef[];
  correlationId: string;
  checkedAt: string;
};

type ApprovalRequest = {
  approvalId: string;
  agentId: string;
  action: string;
  target: string;
  scope: string;
  runId?: string;
  taskId?: string;
  sessionId?: string;
  reason: string;
  knownConsequences: string[];
  lifecycle: "pending" | "approved" | "denied" | "expired" | "cancelled";
  createdAt: string;
  expiresAt?: string;
  evidence: EvidenceRef[];
  correlationId: string;
};

type ApprovalDecisionInput = {
  approvalId: string;
  decision: "approved" | "denied";
  actor: string;
  correlationId: string;
  decidedAt: string;
};

type AuditRecord = {
  auditRecordId: string;
  actor: string;
  action: "approval" | "denial" | "permission_change" | "impactful_action";
  entityId: string;
  approvalId?: string;
  target?: string;
  scope?: string;
  outcome: "recorded";
  occurredAt: string;
  runId?: string;
  taskId?: string;
  sessionId?: string;
  evidence: EvidenceRef[];
  correlationId: string;
};

type ApprovalActionOutcome = {
  approvalId: string;
  actionLifecycle: "not_started" | "running" | "succeeded" | "failed" | "cancelled";
  evidence: EvidenceRef[];
  recordedAt: string;
};
```

`PermissionDecision.lifecycle` is the authorization result for a request; it is not an approval lifecycle and must not be inferred from UI state. `ApprovalActionOutcome` deliberately remains separate from `ApprovalRequest.lifecycle`: a saved approval and an action attempt, failure or success are independent evidence.

Named browser API operations include `permissions.check`, `approval.request`, `approval.get`, `approval.decision`, `approval.cancel` and `audit.list`. Side-effecting operations use `ApiRequest<T>` and return `ApiResult<ApprovalRequest | ApprovalActionOutcome>` with shared `ApiResult<T>`/`EvidenceRef`/`ErrorEnvelope` types; read operations use `ApiResult<T>`. MOD-09 may expose a request DTO for new approval, but the fields above are the owned approval/audit contract.

All permission and approval inputs are untrusted browser input. The loopback-only local backend validates JSON shape, Host/Origin, local-session/CSRF protections, actor and agent identity, canonical target/workspace scope and exact action binding before any decision or dispatch. Unexpected Host or Origin values and cross-origin state-changing requests are rejected before dispatch. Loopback binding alone is not authorization.

## 4. Authorization and persistence rules

Authorization is evaluated in this order before execution:

1. Validate the requester, agent identity, action, target, canonical scope and applicable run/task/session context.
2. Revalidate the project/workspace grant and canonical path through MOD-03. Permission for an unknown/inaccessible/symlink-resolved-outside target is never granted.
3. Classify the action. A normal read/write/create action inside a verified in-workspace grant may proceed. A destructive action inside workspace or any action targeting outside scope requires an explicit approval.
4. If the action is already represented by a pending approval, recheck that approval's exact action/target/canonical scope/run binding and current workspace/grant state.
5. Commit the permission decision and, for approval/denial decisions, its audit record in the MOD-09 owner transaction. Browser publication occurs only after commit.
6. Execute only after the persisted approval is `approved` and only if the exact request binding still matches. Independently record action success/failure evidence.

The exact binding includes `agentId`, action, canonical target, canonical scope, and run ID/action request when applicable. A target or scope substitution, action change, grant revocation or run mismatch creates a new approval request. Pending requests are not reusable as broad grants.

Destructive is a semantic action classification owned by the authorization use case and MOD-03 action target, not the renderer. Symlinks resolving inside the verified workspace remain in scope only with verified evidence. An outside-resolving symlink, unknown/unresolvable symlink or workspace ambiguity produces `approval_required` or `unknown`, never implicit in-workspace success.

Run concurrency and retry are explicit per-run inputs owned by MOD-07. MOD-09 must not invent a concurrency or retry default and must not authorize execution that exceeds the user's confirmed run policy. The run-confirmation boundary may be enforced by MOD-09 before dispatch, while MOD-07 remains responsible for applying and recording limits and retry attempts.

P1 detailed grants by agent/project/action/resource and autonomy presets are deferred. A future preset does not replace the real authorization decision or this action/target/scope/run binding.

## 5. Behavior sequence

### In-workspace normal action

1. The application use case receives a validated side-effecting or access command.
2. MOD-09 requests MOD-03 scope evidence and validates the current workspace/grant.
3. If the target is verified in scope and the action is non-destructive, MOD-09 records a `granted` decision in the owner transaction and emits its evidence event.
4. The executor starts only after authorization success. It records `running`, `succeeded` or `failed` evidence separately.

### Destructive or out-of-workspace action

1. MOD-09 creates a `pending` approval with exact action/target/scope/run binding and known consequences.
2. The backend commits the approval and a `recorded` audit record for the request/checkpoint. The browser receives only the persisted approval.
3. While `pending`, execution is blocked. No timeout, expiry or missing persistence state is converted into approval.
4. The user approves or denies the exact presented request.
5. The decision, a decision audit record and persistence evidence commit atomically. Denial moves the approval to `denied` and blocks execution.
6. Approval to `approved` permits the exact action only; action success is obtained only from executor evidence and does not mutate the approval lifecycle.

### Persistence failure or unknown decision

1. If approval or audit commit fails, MOD-09 returns `APPROVAL_PERSISTENCE_UNKNOWN` or `AUDIT_PERSISTENCE_FAILED`; it does not publish a successful approval.
2. The action remains blocked and the browser rollback/error or unknown state is derived from persistence evidence.
3. If the result of a committed decision cannot be observed, MOD-16 retains `unknown` persistence/recovery state but does not imply `approved`, `denied` or action success.

## 6. State/data/persistence

Approval lifecycle follows the shared contract: `pending → approved`, `pending → denied`, `pending → expired`, or `pending → cancelled`; terminal approvals do not revert.

AuditRecord is append-only and lifecycle `recorded`. A second decision or later correction creates a new audit record/event and never updates or deletes the original. Actor, action, target, scope, timestamp and correlation/run context remain observable.

The approval and corresponding audit record are committed in the same SQLite transaction through MOD-09/MOD-16 persistence, where one owner transaction can atomically cover the approval/evidence outcome. Event publication occurs after commit. A crash after commit but before browser publication is recovered from persisted approval/evidence.

A user decision before persistence is not an execution authorization. Repeated decision commands use `ApiRequest.commandId`; replay returns the already committed approval/audit outcome and does not create a second decision or action.

## 7. Error/permission/recovery

Stable outcomes include `PERMISSION_UNKNOWN`, `PERMISSION_DENIED`, `APPROVAL_REQUIRED`, `APPROVAL_PENDING`, `APPROVAL_NOT_PERSISTED`, `APPROVAL_PERSISTENCE_UNKNOWN`, `APPROVAL_EXPIRED`, `APPROVAL_CANCELLED`, `APPROVAL_BINDING_MISMATCH`, `APPROVAL_ACTION_FAILED`, `AUDIT_PERSISTENCE_FAILED`, `SCOPE_REVOKED` and `RUN_POLICY_NOT_CONFIRMED`.

Unknown permission is deny-or-await approval; it is never implicit permission. A missing or unknown expiry is not inferred as expired, denied or approved. If a configured expiry cannot be evidenced, the approval remains `pending`/unknown and requires a user decision or MOD-16 reconciliation.

On restart:

- Confirmed pending/approved/denied/expired/cancelled approvals and audit records are restored.
- Pending approval remains pending or unknown according to persistence evidence.
- Approved approval remains an authorization decision only; action success or resumption requires independent step/action evidence.
- Recovery may not self-approve, self-deny or expand scope.
- Approval recovery is safe for dispatch only when the exact request remains bound, scope/grant still matches, run policy is confirmed and MOD-16 has preidentified the step as safe. Otherwise MOD-16 requires an explicit user decision.

Revocation or workspace/target/scope changes invalidate applicability for future execution. Already active action evidence may remain but no pending or approved binding is silently reused for changed content.

## 8. Test cases

- Read/write/create verified inside the current workspace grant: `granted`, then executor evidence determines action success.
- Destructive in-workspace action: pending approval, no execution before persistence-confirmed approval.
- Outside-workspace action: approval required, no implicit workspace grant expansion.
- Symlink resolves outside workspace: approval required/unknown scope; no in-workspace grant.
- Unresolvable or permission-ambiguous symlink: unknown/block, never in-scope success.
- User denies: `denied`, audit recorded, action not started.
- User approves action A on target X: replay returns same decision; changed action/target/scope/run requires a new approval.
- Approval commit succeeds but action fails: approval remains approved; action outcome is failed from action evidence.
- Approval decision write unknown/failed: action blocked; the browser does not display approval success.
- Audit write failure: approval/action blocked unless the approved/audit transaction provides confirmed evidence; denial or approval is not reported from UI intent alone.
- Run missing confirmed concurrency/retry policy: dispatch blocked with `RUN_POLICY_NOT_CONFIRMED`.
- Restart: confirmed approval/audit restored; pending stays pending/unknown; no action success inferred from approval.
- Repeated approval command ID: no duplicate audit, state or side effect.
- Grant revoke during pending request: revalidate scope and require a new or cancelled request as owner evidence permits.

## 9. P0/P1/P2 boundary

- P0: workspace grant boundary, pre-execution authorization, destructive/out-of-scope approval, approval/denial lifecycle, exact binding, audit, persistence separation and per-run policy gate.
- P1: detailed agent/project/action/resource permission configuration and autonomy presets. They are not required for MVP and may not weaken P0 binding or add an implicit grant.
- P2: remote/multi-user scope and other future policy systems are excluded.

## 10. Dependencies

- Consumes canonical workspace/project/grant evidence from MOD-03 and run/task/session context from MOD-04/MOD-05/MOD-07.
- MOD-07 owns Run/Node state and user-confirmed concurrency/retry policy; MOD-09 gates policy/approval and does not mutate run lifecycle.
- MOD-16 owns persistence recovery mechanics but does not approve, deny or expand scope. MOD-08 may project audit/approval events. MOD-10/MOD-11 consume the enforcement boundary if implemented.
