import { z } from "zod";
import {
  evidenceRefSchema,
  type ApprovalCause,
  type ApprovalLifecycle,
  type AuditCategory,
  type AuditKind,
  type EvidenceRef,
  type WorkspaceAction,
} from "../../../shared/contracts/index.js";
import type { Db } from "./database.js";

/** Server-side approval: the immutable request joined with its (at most one) decision and its (at most one) use. */
export type StoredApproval = {
  seq: number;
  approvalId: string;
  projectId: string;
  agentId: string | null;
  runId: string | null;
  sessionId: string | null;
  action: WorkspaceAction;
  cause: ApprovalCause;
  target: string;
  scope: string;
  bindingHash: string;
  /** The live grant the request was made under; null for rows written before migration 9 (never usable). */
  grantId: string | null;
  reason: string;
  consequences: string[];
  supersedesApprovalId: string | null;
  requestedBy: string;
  correlationId: string;
  createdAt: string;
  expiresAt: string;
  /** Derived: an approved approval the user withdrew is `cancelled`. */
  lifecycle: ApprovalLifecycle;
  decidedAt: string | null;
  usableUntil: string | null;
  consumedAt: string | null;
  revokedAt: string | null;
};

type ApprovalRow = {
  seq: number;
  approval_id: string;
  project_id: string;
  agent_id: string | null;
  run_id: string | null;
  session_id: string | null;
  action: WorkspaceAction;
  cause: ApprovalCause;
  target: string;
  scope: string;
  binding_hash: string;
  grant_id: string | null;
  reason: string;
  consequences_json: string;
  supersedes_approval_id: string | null;
  requested_by: string;
  correlation_id: string;
  created_at: string;
  expires_at: string;
  outcome: Exclude<ApprovalLifecycle, "pending"> | null;
  decided_at: string | null;
  usable_until: string | null;
  consumed_at: string | null;
  revoked_at: string | null;
};

const consequencesSchema = z.array(z.string());
const evidenceListSchema = z.array(evidenceRefSchema);

const SELECT_APPROVAL = `
SELECT a.*, d.outcome, d.decided_at, d.usable_until, c.consumed_at, r.revoked_at
FROM approvals a
LEFT JOIN approval_decisions d ON d.approval_id = a.approval_id
LEFT JOIN approval_consumptions c ON c.approval_id = a.approval_id
LEFT JOIN approval_revocations r ON r.approval_id = a.approval_id`;

function toApproval(row: ApprovalRow): StoredApproval {
  return {
    seq: row.seq,
    approvalId: row.approval_id,
    projectId: row.project_id,
    agentId: row.agent_id,
    runId: row.run_id,
    sessionId: row.session_id,
    action: row.action,
    cause: row.cause,
    target: row.target,
    scope: row.scope,
    bindingHash: row.binding_hash,
    grantId: row.grant_id,
    reason: row.reason,
    consequences: consequencesSchema.parse(JSON.parse(row.consequences_json)),
    supersedesApprovalId: row.supersedes_approval_id,
    requestedBy: row.requested_by,
    correlationId: row.correlation_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lifecycle: row.revoked_at === null ? (row.outcome ?? "pending") : "cancelled",
    decidedAt: row.decided_at,
    usableUntil: row.usable_until,
    consumedAt: row.consumed_at,
    revokedAt: row.revoked_at,
  };
}

export type NewApproval = {
  approvalId: string;
  projectId: string;
  agentId?: string | undefined;
  runId?: string | undefined;
  sessionId?: string | undefined;
  action: WorkspaceAction;
  cause: ApprovalCause;
  target: string;
  scope: string;
  bindingHash: string;
  grantId: string;
  reason: string;
  consequences: string[];
  supersedesApprovalId?: string | undefined;
  requestedBy: string;
  correlationId: string;
  createdAt: string;
  expiresAt: string;
};

export function insertApproval(db: Db, approval: NewApproval): void {
  db.prepare(
    `INSERT INTO approvals
       (approval_id, project_id, agent_id, run_id, session_id, action, cause, target, scope, binding_hash,
        grant_id, reason, consequences_json, supersedes_approval_id, requested_by, correlation_id, created_at,
        expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    approval.approvalId,
    approval.projectId,
    approval.agentId ?? null,
    approval.runId ?? null,
    approval.sessionId ?? null,
    approval.action,
    approval.cause,
    approval.target,
    approval.scope,
    approval.bindingHash,
    approval.grantId,
    approval.reason,
    JSON.stringify(approval.consequences),
    approval.supersedesApprovalId ?? null,
    approval.requestedBy,
    approval.correlationId,
    approval.createdAt,
    approval.expiresAt,
  );
}

export type NewDecision = {
  approvalId: string;
  outcome: Exclude<ApprovalLifecycle, "pending">;
  actor: string;
  reasonCode?: string | undefined;
  comment?: string | undefined;
  usableUntil?: string | undefined;
  correlationId: string;
  decidedAt: string;
};

/** The PRIMARY KEY makes a second decision for the same approval fail, whatever the application did. */
export function insertDecision(db: Db, decision: NewDecision): void {
  db.prepare(
    `INSERT INTO approval_decisions
       (approval_id, outcome, actor, reason_code, comment, usable_until, correlation_id, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    decision.approvalId,
    decision.outcome,
    decision.actor,
    decision.reasonCode ?? null,
    decision.comment ?? null,
    decision.usableUntil ?? null,
    decision.correlationId,
    decision.decidedAt,
  );
}

export function insertConsumption(
  db: Db,
  consumption: { approvalId: string; consumedAt: string; correlationId: string },
): void {
  db.prepare("INSERT INTO approval_consumptions (approval_id, consumed_at, correlation_id) VALUES (?, ?, ?)").run(
    consumption.approvalId,
    consumption.consumedAt,
    consumption.correlationId,
  );
}

/** Records that the user withdrew an approved, not yet consumed approval; the database refuses anything else. */
export function insertRevocation(
  db: Db,
  revocation: { approvalId: string; revokedAt: string; correlationId: string },
): void {
  db.prepare(
    "INSERT INTO approval_revocations (approval_id, actor, correlation_id, revoked_at) VALUES (?, 'user', ?, ?)",
  ).run(revocation.approvalId, revocation.correlationId, revocation.revokedAt);
}

export function findApproval(db: Db, approvalId: string): StoredApproval | undefined {
  const row = db.prepare(`${SELECT_APPROVAL} WHERE a.approval_id = ?`).get(approvalId) as ApprovalRow | undefined;
  return row === undefined ? undefined : toApproval(row);
}

/** Newest first. */
export function listByBinding(db: Db, bindingHash: string, limit: number): StoredApproval[] {
  const rows = db
    .prepare(`${SELECT_APPROVAL} WHERE a.binding_hash = ? ORDER BY a.seq DESC LIMIT ?`)
    .all(bindingHash, limit) as ApprovalRow[];
  return rows.map(toApproval);
}

/**
 * The newest approval of one binding that carries a decision with meaning: approved (and not withdrawn) or
 * denied. Cancelled, expired and withdrawn requests say nothing about what the user decided, so they are skipped.
 */
export function latestDecidedByBinding(db: Db, bindingHash: string): StoredApproval | undefined {
  const row = db
    .prepare(
      `${SELECT_APPROVAL} WHERE a.binding_hash = ? AND d.outcome IN ('approved', 'denied') AND r.revoked_at IS NULL
       ORDER BY a.seq DESC LIMIT 1`,
    )
    .get(bindingHash) as ApprovalRow | undefined;
  return row === undefined ? undefined : toApproval(row);
}

/** What a denial is keyed on: the same thing asked of the same agent under the same live grant, whatever run or session. */
export type DenialKey = {
  projectId: string;
  agentId: string | undefined;
  action: WorkspaceAction;
  target: string;
  scope: string;
  grantId: string;
};

/** Like `latestDecidedByBinding` but across every run and session of the key (`agent_id IS ?` matches an absent agent). */
export function latestDecidedByKey(db: Db, key: DenialKey): StoredApproval | undefined {
  const row = db
    .prepare(
      `${SELECT_APPROVAL} WHERE a.project_id = ? AND a.action = ? AND a.target = ? AND a.scope = ?
         AND a.grant_id = ? AND a.agent_id IS ? AND d.outcome IN ('approved', 'denied') AND r.revoked_at IS NULL
       ORDER BY a.seq DESC LIMIT 1`,
    )
    .get(key.projectId, key.action, key.target, key.scope, key.grantId, key.agentId ?? null) as ApprovalRow | undefined;
  return row === undefined ? undefined : toApproval(row);
}

export type ApprovalFilter = {
  lifecycle?: ApprovalLifecycle;
  projectId?: string;
  runId?: string;
  beforeSeq?: number;
  limit: number;
};

/** Newest first; `beforeSeq` is the exclusive upper bound of the cursor. */
export function listApprovals(db: Db, filter: ApprovalFilter): StoredApproval[] {
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  if (filter.lifecycle !== undefined) {
    if (filter.lifecycle === "pending") conditions.push("d.outcome IS NULL");
    else if (filter.lifecycle === "cancelled") conditions.push("(d.outcome = 'cancelled' OR r.revoked_at IS NOT NULL)");
    else {
      conditions.push("d.outcome = ? AND r.revoked_at IS NULL");
      params.push(filter.lifecycle);
    }
  }
  if (filter.projectId !== undefined) {
    conditions.push("a.project_id = ?");
    params.push(filter.projectId);
  }
  if (filter.runId !== undefined) {
    conditions.push("a.run_id = ?");
    params.push(filter.runId);
  }
  if (filter.beforeSeq !== undefined) {
    conditions.push("a.seq < ?");
    params.push(filter.beforeSeq);
  }
  const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
  const rows = db
    .prepare(`${SELECT_APPROVAL} ${where} ORDER BY a.seq DESC LIMIT ?`)
    .all(...params, filter.limit) as ApprovalRow[];
  return rows.map(toApproval);
}

export function countPending(db: Db): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM approvals a
       WHERE NOT EXISTS (SELECT 1 FROM approval_decisions d WHERE d.approval_id = a.approval_id)`,
    )
    .get() as { n: number };
  return row.n;
}

/** Pending requests whose expiry time has been reached (they must be recorded as `expired`). */
export function listOverduePending(db: Db, now: string, limit: number): StoredApproval[] {
  const rows = db
    .prepare(`${SELECT_APPROVAL} WHERE d.outcome IS NULL AND a.expires_at <= ? ORDER BY a.seq LIMIT ?`)
    .all(now, limit) as ApprovalRow[];
  return rows.map(toApproval);
}

export type NewAudit = {
  auditId: string;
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
  grantId?: string | undefined;
  agentId?: string | undefined;
  detail?: Record<string, string | null> | undefined;
  evidence: EvidenceRef[];
  correlationId: string;
  occurredAt: string;
};

export function insertAudit(db: Db, audit: NewAudit): void {
  db.prepare(
    `INSERT INTO approval_audit
       (audit_id, actor, category, kind, approval_id, project_id, action, target, scope, reason_code, run_id,
        session_id, outcome, evidence_json, correlation_id, occurred_at, grant_id, detail_json, agent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', ?, ?, ?, ?, ?, ?)`,
  ).run(
    audit.auditId,
    audit.actor,
    audit.category,
    audit.kind,
    audit.approvalId ?? null,
    audit.projectId ?? null,
    audit.action ?? null,
    audit.target ?? null,
    audit.scope ?? null,
    audit.reasonCode ?? null,
    audit.runId ?? null,
    audit.sessionId ?? null,
    JSON.stringify(audit.evidence),
    audit.correlationId,
    audit.occurredAt,
    audit.grantId ?? null,
    audit.detail === undefined ? null : JSON.stringify(audit.detail),
    audit.agentId ?? null,
  );
}

export type StoredAudit = Required<Pick<NewAudit, "auditId" | "actor" | "category" | "kind" | "evidence" | "correlationId" | "occurredAt">> &
  Pick<NewAudit, "approvalId" | "projectId" | "action" | "target" | "scope" | "reasonCode" | "runId" | "sessionId" | "grantId" | "agentId" | "detail"> & {
    seq: number;
  };

type AuditRow = {
  seq: number;
  audit_id: string;
  actor: string;
  category: AuditCategory;
  kind: AuditKind;
  approval_id: string | null;
  project_id: string | null;
  action: string | null;
  target: string | null;
  scope: string | null;
  reason_code: string | null;
  run_id: string | null;
  session_id: string | null;
  evidence_json: string;
  correlation_id: string;
  occurred_at: string;
  grant_id: string | null;
  detail_json: string | null;
  agent_id: string | null;
};

const detailSchema = z.record(z.string(), z.string().nullable());

function toAudit(row: AuditRow): StoredAudit {
  return {
    seq: row.seq,
    auditId: row.audit_id,
    actor: row.actor,
    category: row.category,
    kind: row.kind,
    evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
    correlationId: row.correlation_id,
    occurredAt: row.occurred_at,
    ...(row.approval_id === null ? {} : { approvalId: row.approval_id }),
    ...(row.project_id === null ? {} : { projectId: row.project_id }),
    ...(row.action === null ? {} : { action: row.action }),
    ...(row.target === null ? {} : { target: row.target }),
    ...(row.scope === null ? {} : { scope: row.scope }),
    ...(row.reason_code === null ? {} : { reasonCode: row.reason_code }),
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    ...(row.session_id === null ? {} : { sessionId: row.session_id }),
    ...(row.grant_id === null ? {} : { grantId: row.grant_id }),
    ...(row.agent_id === null ? {} : { agentId: row.agent_id }),
    ...(row.detail_json === null ? {} : { detail: detailSchema.parse(JSON.parse(row.detail_json)) }),
  };
}

export function listAuditForApproval(db: Db, approvalId: string): StoredAudit[] {
  const rows = db
    .prepare("SELECT * FROM approval_audit WHERE approval_id = ? ORDER BY seq")
    .all(approvalId) as AuditRow[];
  return rows.map(toAudit);
}

export type AuditFilter = {
  projectId?: string;
  category?: AuditCategory;
  beforeSeq?: number;
  limit: number;
};

/** Newest first; `beforeSeq` is the exclusive upper bound of the cursor (seq never changes, so pages are stable). */
export function listAudit(db: Db, filter: AuditFilter): StoredAudit[] {
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  if (filter.projectId !== undefined) {
    conditions.push("project_id = ?");
    params.push(filter.projectId);
  }
  if (filter.category !== undefined) {
    conditions.push("category = ?");
    params.push(filter.category);
  }
  if (filter.beforeSeq !== undefined) {
    conditions.push("seq < ?");
    params.push(filter.beforeSeq);
  }
  const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
  const rows = db
    .prepare(`SELECT * FROM approval_audit ${where} ORDER BY seq DESC LIMIT ?`)
    .all(...params, filter.limit) as AuditRow[];
  return rows.map(toAudit);
}
