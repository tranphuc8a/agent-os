import { bindingHashOf } from "../../domain/permissions/binding.js";
import { isOverdue, isUsable } from "../../domain/permissions/lifecycle.js";
import { listByBinding } from "../../infrastructure/sqlite/approvalRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import type { ApprovalDecision, ApprovalGate, ApprovalRequest } from "../projects/ports.js";

export function bindingOf(request: ApprovalRequest) {
  return {
    projectId: request.projectId,
    action: request.action,
    target: request.canonicalTarget,
    scope: request.workspaceRoot,
    grantId: request.grantId,
    agentId: request.agentId,
    runId: request.runId,
    sessionId: request.sessionId,
  };
}

/**
 * The MOD-09 side of the MOD-03 port: a synchronous, read-only PEEK at the persisted approvals.
 * It answers for the EXACT binding (project, agent, action, canonical target, scope, grant, run, session)
 * from the NEWEST approval of that binding, the latest decision:
 * - `approved` only for an approval that is approved, not consumed, not withdrawn and still inside its usable
 *   window, and only when it was requested under the same live grant (a row without grant is never usable);
 * - `pending` for a live (not overdue) request; `denied` when the latest decision is a denial (it stays denied
 *   until the user, and only the user, asks again);
 * - `none` otherwise (never asked, expired, cancelled, consumed, stale). Unknown is never approved.
 * It writes nothing; consuming an approval (single use) is `enforce` in the authorization use case.
 */
export function createApprovalGate(db: Db, clock: () => number): ApprovalGate {
  return {
    evaluate(request): ApprovalDecision {
      const now = new Date(clock()).toISOString();
      const hash = bindingHashOf(bindingOf(request));
      const newest = listByBinding(db, hash, 1)[0];
      if (newest === undefined || newest.grantId !== request.grantId) return { status: "none" };
      if (newest.lifecycle === "pending") {
        return isOverdue(newest.lifecycle, newest.expiresAt, now)
          ? { status: "none" }
          : { status: "pending", approvalId: newest.approvalId };
      }
      if (newest.lifecycle === "denied") return { status: "denied", approvalId: newest.approvalId };
      if (isUsable(newest, now)) return { status: "approved", approvalId: newest.approvalId };
      return { status: "none" };
    },
  };
}
