import { bindingHashOf } from "../../domain/permissions/binding.js";
import { isOverdue, isUsable } from "../../domain/permissions/lifecycle.js";
import { listByBinding } from "../../infrastructure/sqlite/approvalRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import type { ApprovalDecision, ApprovalGate, ApprovalRequest } from "../projects/ports.js";

/** How many approvals of one binding are inspected; the newest decisive one wins. */
const SCAN_LIMIT = 20;

export function bindingOf(request: ApprovalRequest) {
  return {
    projectId: request.projectId,
    action: request.action,
    target: request.canonicalTarget,
    scope: request.workspaceRoot,
    agentId: request.agentId,
    runId: request.runId,
    sessionId: request.sessionId,
  };
}

/**
 * The MOD-09 side of the MOD-03 port: a synchronous, read-only PEEK at the persisted approvals.
 * It answers for the EXACT binding (project, agent, action, canonical target, scope, run, session):
 * - `approved` only for an approval that is approved, not consumed and still inside its usable window;
 * - `pending` for a live (not overdue) request; `denied` when the newest decisive record is a denial;
 * - `none` otherwise (never asked, expired, cancelled, consumed, stale). Unknown is never approved.
 * It writes nothing; consuming an approval (single use) is `enforce` in the authorization use case.
 */
export function createApprovalGate(db: Db, clock: () => number): ApprovalGate {
  return {
    evaluate(request): ApprovalDecision {
      const now = new Date(clock()).toISOString();
      const hash = bindingHashOf(bindingOf(request));
      for (const approval of listByBinding(db, hash, SCAN_LIMIT)) {
        if (approval.lifecycle === "pending") {
          if (isOverdue(approval.lifecycle, approval.expiresAt, now)) continue;
          return { status: "pending", approvalId: approval.approvalId };
        }
        if (approval.lifecycle === "denied") return { status: "denied", approvalId: approval.approvalId };
        if (isUsable(approval, now)) return { status: "approved", approvalId: approval.approvalId };
      }
      return { status: "none" };
    },
  };
}
