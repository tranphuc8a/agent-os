import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";
import { hasControlCharacters, workspaceActionSchema, workspacePathSchema } from "./projects.js";

/**
 * MOD-09 owns these fields (docs/design/modules/09-permissions-approval.md §3).
 * Writes are named commands on POST /api/commands/:operation; reads are GET /api/approvals[...].
 */
export const APPROVAL_REQUEST = "approval.request";
export const APPROVAL_APPROVE = "approval.approve";
export const APPROVAL_DENY = "approval.deny";
export const APPROVAL_CANCEL = "approval.cancel";

export const APPROVALS_PATH = "/api/approvals";
export const AUDIT_PATH = "/api/audit";

/** Owner `source` of MOD-09 domain events and of the evidence the approval owner itself recorded. */
export const APPROVAL_EVENT_SOURCE = "permissions-approval";

/** A pending request that nobody decided within this time becomes `expired` (never approved or denied). */
export const APPROVAL_PENDING_TTL_MS = 30 * 60 * 1000;
/** An approval can be used (consumed) only within this time after the user approved it. */
export const APPROVAL_USABLE_WINDOW_MS = 10 * 60 * 1000;
/** Bound on simultaneously pending requests: a requester cannot flood the user with approvals. */
export const APPROVAL_PENDING_MAX = 200;

export const APPROVAL_REASON_MAX_LENGTH = 500;
export const APPROVAL_COMMENT_MAX_LENGTH = 500;
export const APPROVAL_LIST_DEFAULT_LIMIT = 50;
export const APPROVAL_LIST_MAX_LIMIT = 200;
export const AUDIT_LIST_DEFAULT_LIMIT = 50;
export const AUDIT_LIST_MAX_LIMIT = 200;

export const APPROVAL_LIFECYCLES = ["pending", "approved", "denied", "expired", "cancelled"] as const;
export const approvalLifecycleSchema = z.enum(APPROVAL_LIFECYCLES);
export type ApprovalLifecycle = z.infer<typeof approvalLifecycleSchema>;

/** Why an approval is needed: the two P0 classes (design §4 step 3). */
export const APPROVAL_CAUSES = ["outside_scope", "destructive_action"] as const;
export const approvalCauseSchema = z.enum(APPROVAL_CAUSES);
export type ApprovalCause = z.infer<typeof approvalCauseSchema>;

/** Stable ErrorEnvelope.code values owned by MOD-09 (design §7 plus the lookup/state codes). */
export const APPROVAL_ERROR_CODES = {
  permissionUnknown: "PERMISSION_UNKNOWN",
  permissionDenied: "PERMISSION_DENIED",
  approvalRequired: "APPROVAL_REQUIRED",
  approvalPending: "APPROVAL_PENDING",
  approvalNotPersisted: "APPROVAL_NOT_PERSISTED",
  persistenceUnknown: "APPROVAL_PERSISTENCE_UNKNOWN",
  expired: "APPROVAL_EXPIRED",
  cancelled: "APPROVAL_CANCELLED",
  bindingMismatch: "APPROVAL_BINDING_MISMATCH",
  actionFailed: "APPROVAL_ACTION_FAILED",
  auditPersistenceFailed: "AUDIT_PERSISTENCE_FAILED",
  scopeRevoked: "SCOPE_REVOKED",
  runPolicyNotConfirmed: "RUN_POLICY_NOT_CONFIRMED",
  notFound: "APPROVAL_NOT_FOUND",
  alreadyDecided: "APPROVAL_ALREADY_DECIDED",
  denied: "APPROVAL_DENIED",
  tooManyPending: "APPROVAL_TOO_MANY_PENDING",
  linkInvalid: "APPROVAL_LINK_INVALID",
} as const;

export type ApprovalErrorCode = (typeof APPROVAL_ERROR_CODES)[keyof typeof APPROVAL_ERROR_CODES];

export const APPROVAL_EVENT_TYPES = {
  requested: "ApprovalRequested",
  approved: "ApprovalApproved",
  denied: "ApprovalDenied",
  expired: "ApprovalExpired",
  cancelled: "ApprovalCancelled",
  consumed: "ApprovalConsumed",
  permissionDecided: "PermissionDecided",
} as const;

export const AUDIT_CATEGORIES = ["approval", "denial", "permission_change", "impactful_action"] as const;
export const auditCategorySchema = z.enum(AUDIT_CATEGORIES);
export type AuditCategory = z.infer<typeof auditCategorySchema>;

/** What happened; every kind maps to exactly one design AuditRecord.action category. */
export const AUDIT_KINDS = [
  "approval_requested",
  "approval_approved",
  "approval_denied",
  "approval_expired",
  "approval_cancelled",
  "approval_consumed",
  "permission_granted",
  "permission_denied",
  "permission_unknown",
  "run_policy_blocked",
  "grant_created",
  "grant_promoted",
  "grant_revoked",
] as const;
export const auditKindSchema = z.enum(AUDIT_KINDS);
export type AuditKind = z.infer<typeof auditKindSchema>;

const idSchema = z.uuid();

export const approvalIdFromParams = idSchema;

export const bindingHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

const textSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !hasControlCharacters(value), { message: "text contains control characters" });

/**
 * `approval.request`: the browser states WHAT it wants authorized. The backend derives the canonical
 * target, the scope and the classification itself; nothing here is trusted as evidence.
 */
export const requestApprovalPayloadSchema = z.strictObject({
  projectId: idSchema,
  action: workspaceActionSchema,
  requestedPath: workspacePathSchema,
  agentId: idSchema.optional(),
  runId: idSchema.optional(),
  sessionId: idSchema.optional(),
  reason: textSchema(APPROVAL_REASON_MAX_LENGTH).optional(),
  /**
   * After the user denied exactly this request, asking again is refused (`APPROVAL_DENIED`) unless the user
   * explicitly sets this flag: only a deliberate human re-ask opens a new request (it keeps `supersedesApprovalId`).
   */
  reAsk: z.boolean().optional(),
});
export type RequestApprovalPayload = z.infer<typeof requestApprovalPayloadSchema>;

/** `bindingHash` is the hash the user was shown: a decision for anything else is refused. */
export const decideApprovalPayloadSchema = z.strictObject({
  approvalId: idSchema,
  bindingHash: bindingHashSchema,
});
export type DecideApprovalPayload = z.infer<typeof decideApprovalPayloadSchema>;

export const denyApprovalPayloadSchema = decideApprovalPayloadSchema.extend({
  comment: textSchema(APPROVAL_COMMENT_MAX_LENGTH).optional(),
});
export type DenyApprovalPayload = z.infer<typeof denyApprovalPayloadSchema>;

export const approvalRequestSchema = z.strictObject({
  approvalId: idSchema,
  projectId: idSchema,
  agentId: idSchema.optional(),
  action: workspaceActionSchema,
  cause: approvalCauseSchema,
  /** Canonical path the action would touch (shown on purpose: the user has to see it to decide). */
  target: z.string(),
  /** Canonical workspace root the approval is bound to. */
  scope: z.string(),
  insideWorkspace: z.boolean(),
  runId: idSchema.optional(),
  sessionId: idSchema.optional(),
  reason: z.string(),
  knownConsequences: z.array(z.string()),
  lifecycle: approvalLifecycleSchema,
  /** sha256 over agent, action, canonical target, scope, run, session and project: the exact binding. */
  bindingHash: bindingHashSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().optional(),
  /** Present once approved: after this instant the approval can no longer be used. */
  usableUntil: z.iso.datetime().optional(),
  /** Present once the approved action was authorized to run (single use). */
  consumedAt: z.iso.datetime().optional(),
  /** Present when the user withdrew an approved, not yet consumed approval (lifecycle is then `cancelled`). */
  revokedAt: z.iso.datetime().optional(),
  supersedesApprovalId: idSchema.optional(),
  evidence: z.array(evidenceRefSchema),
  correlationId: idSchema,
});
export type ApprovalRequest = z.infer<typeof approvalRequestSchema>;

export const auditRecordSchema = z.strictObject({
  auditRecordId: idSchema,
  actor: z.string(),
  action: auditCategorySchema,
  kind: auditKindSchema,
  entityId: z.string(),
  approvalId: idSchema.optional(),
  projectId: z.string().optional(),
  requestedAction: z.string().optional(),
  target: z.string().optional(),
  scope: z.string().optional(),
  /** The workspace grant a `permission_change` record is about. */
  grantId: z.string().optional(),
  /** The agent a permission decision or approval is about, when there is one. */
  agentId: z.string().optional(),
  /** Previous/new lifecycle and canonical root of a grant change; never anything else. */
  detail: z.record(z.string(), z.string().nullable()).optional(),
  outcome: z.literal("recorded"),
  reasonCode: z.string().optional(),
  occurredAt: z.iso.datetime(),
  runId: z.string().optional(),
  sessionId: z.string().optional(),
  evidence: z.array(evidenceRefSchema),
  correlationId: idSchema,
});
export type AuditRecord = z.infer<typeof auditRecordSchema>;

const decimal = (max: number) =>
  z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(max));

export const auditListQuerySchema = z.strictObject({
  projectId: idSchema.optional(),
  category: auditCategorySchema.optional(),
  limit: decimal(AUDIT_LIST_MAX_LIMIT).pipe(z.number().min(1)).optional(),
  cursor: decimal(Number.MAX_SAFE_INTEGER).optional(),
});
export type AuditListQuery = z.infer<typeof auditListQuerySchema>;

/** Newest first; `nextCursor` is the seq of the last returned record, pass it back as `cursor`. */
export const auditListSchema = z.strictObject({
  records: z.array(auditRecordSchema),
  nextCursor: z.string().optional(),
});
export type AuditList = z.infer<typeof auditListSchema>;

export const approvalDetailSchema = z.strictObject({
  approval: approvalRequestSchema,
  audit: z.array(auditRecordSchema),
});
export type ApprovalDetail = z.infer<typeof approvalDetailSchema>;

/**
 * `PermissionDecision.lifecycle` (design §3) is the authorization result of one check; it is not an
 * approval lifecycle. `granted` means "no approval needed", never "an approval exists".
 */
export const permissionLifecycleSchema = z.enum(["granted", "denied", "approval_required", "unknown"]);
export type PermissionLifecycle = z.infer<typeof permissionLifecycleSchema>;

export const permissionDecisionSchema = z.strictObject({
  decisionId: idSchema,
  action: workspaceActionSchema,
  lifecycle: permissionLifecycleSchema,
  /** Stable reason from the workspace guard (for example in_scope, destructive_action, outside_scope). */
  reason: z.string(),
  projectId: idSchema,
  agentId: idSchema.optional(),
  runId: idSchema.optional(),
  sessionId: idSchema.optional(),
  checkedAt: z.iso.datetime(),
});
export type PermissionDecision = z.infer<typeof permissionDecisionSchema>;

/**
 * Result of `approval.request`. `approval` is present exactly when `decision.lifecycle` is
 * `approval_required` (a pending request, or the already existing approved one). An approved
 * approval is an authorization decision only: executing the action is a separate, later step.
 */
export const requestApprovalDataSchema = z.strictObject({
  decision: permissionDecisionSchema,
  approval: approvalRequestSchema.optional(),
});
export type RequestApprovalData = z.infer<typeof requestApprovalDataSchema>;

export const listApprovalsQuerySchema = z.strictObject({
  lifecycle: approvalLifecycleSchema.optional(),
  projectId: idSchema.optional(),
  runId: idSchema.optional(),
  limit: decimal(APPROVAL_LIST_MAX_LIMIT).pipe(z.number().min(1)).optional(),
  cursor: decimal(Number.MAX_SAFE_INTEGER).optional(),
});
export type ListApprovalsQuery = z.infer<typeof listApprovalsQuerySchema>;

export const approvalListSchema = z.strictObject({
  approvals: z.array(approvalRequestSchema),
  nextCursor: z.string().optional(),
});
export type ApprovalList = z.infer<typeof approvalListSchema>;
