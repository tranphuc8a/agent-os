import {
  APPROVAL_LIST_DEFAULT_LIMIT,
  AUDIT_LIST_DEFAULT_LIMIT,
  type ApprovalDetail,
  type ApprovalList,
  type AuditList,
  type AuditListQuery,
  type ListApprovalsQuery,
} from "../../../shared/contracts/index.js";
import {
  findApproval,
  listApprovals,
  listAudit,
  listOverduePending,
} from "../../infrastructure/sqlite/approvalRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import type { CommandFailure } from "../commands.js";
import { approvalNotFound, auditTrail, latestEvidence, toApprovalDto, toAuditDto } from "./approvalSupport.js";

/** Newest first. `nextCursor` is the seq of the last returned approval; pass it back as `cursor`. */
export function listApprovalViews(db: Db, query: ListApprovalsQuery): ApprovalList {
  const limit = query.limit ?? APPROVAL_LIST_DEFAULT_LIMIT;
  const rows = listApprovals(db, {
    limit: limit + 1,
    ...(query.lifecycle === undefined ? {} : { lifecycle: query.lifecycle }),
    ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
    ...(query.runId === undefined ? {} : { runId: query.runId }),
    ...(query.cursor === undefined ? {} : { beforeSeq: query.cursor }),
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    approvals: page.map((row) => toApprovalDto(row, latestEvidence(db, row.approvalId))),
    ...(rows.length > limit && last !== undefined ? { nextCursor: String(last.seq) } : {}),
  };
}

/** Newest first, filtered by project and/or category; `nextCursor` is the seq of the last record returned. */
export function listAuditViews(db: Db, query: AuditListQuery): AuditList {
  const limit = query.limit ?? AUDIT_LIST_DEFAULT_LIMIT;
  const rows = listAudit(db, {
    limit: limit + 1,
    ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
    ...(query.category === undefined ? {} : { category: query.category }),
    ...(query.cursor === undefined ? {} : { beforeSeq: query.cursor }),
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    records: page.map(toAuditDto),
    ...(rows.length > limit && last !== undefined ? { nextCursor: String(last.seq) } : {}),
  };
}

export function getApprovalDetail(
  db: Db,
  approvalId: string,
): { ok: true; data: ApprovalDetail } | CommandFailure {
  const stored = findApproval(db, approvalId);
  if (stored === undefined) return approvalNotFound(approvalId);
  return {
    ok: true,
    data: { approval: toApprovalDto(stored, latestEvidence(db, approvalId)), audit: auditTrail(db, approvalId) },
  };
}

/** True when at least one pending request has reached its expiry time and is not yet recorded as expired. */
export const hasOverdue = (db: Db, now: string): boolean => listOverduePending(db, now, 1).length > 0;
