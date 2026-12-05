import { bindingHashOf } from "../../domain/permissions/binding.js";
import { isOverdue, isUsable } from "../../domain/permissions/lifecycle.js";
import { latestDecidedByBinding, latestDecidedByKey, listByBinding } from "../../infrastructure/sqlite/approvalRepository.js";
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
 * It answers for the exact binding (project, agent, action, canonical target, scope, grant, run, session) from
 * the user's last decision that has meaning (approved or denied); a request that was only cancelled, expired or
 * withdrawn is not a decision and never erases an earlier denial:
 * - `pending` for a live (not overdue) request of the binding (the user is being asked right now);
 * - `denied` when the last decision on the binding is a denial, OR when the last decision on the same thing
 *   (project, agent, action, target, scope, grant) under ANY run or session is a denial newer than any approval
 *   of this binding: changing the run or session id does not make a new binding that escapes it. It stays
 *   denied until the user, and only the user, asks again;
 * - `approved` only for an approval that is approved, not consumed, not withdrawn and still inside its usable
 *   window, and only when it was requested under the same live grant (a row without grant is never usable);
 * - `none` otherwise (never asked, consumed, stale). Unknown is never approved.
 * It writes nothing; consuming an approval (single use) is `enforce` in the authorization use case.
 */
export function createApprovalGate(db: Db, clock: () => number): ApprovalGate {
  return {
    evaluate(request): ApprovalDecision {
      const now = new Date(clock()).toISOString();
      const hash = bindingHashOf(bindingOf(request));
      const newest = listByBinding(db, hash, 1)[0];
      if (newest !== undefined && newest.grantId === request.grantId && newest.lifecycle === "pending") {
        if (!isOverdue(newest.lifecycle, newest.expiresAt, now)) return { status: "pending", approvalId: newest.approvalId };
      }
      const own = latestDecidedByBinding(db, hash);
      const ownCurrent = own !== undefined && own.grantId === request.grantId ? own : undefined;
      if (ownCurrent?.lifecycle === "denied") return { status: "denied", approvalId: ownCurrent.approvalId };
      const broad = latestDecidedByKey(db, {
        projectId: request.projectId,
        agentId: request.agentId,
        action: request.action,
        target: request.canonicalTarget,
        scope: request.workspaceRoot,
        grantId: request.grantId,
      });
      if (broad?.lifecycle === "denied" && (ownCurrent === undefined || broad.seq > ownCurrent.seq)) {
        return { status: "denied", approvalId: broad.approvalId };
      }
      if (ownCurrent !== undefined && isUsable(ownCurrent, now)) return { status: "approved", approvalId: ownCurrent.approvalId };
      return { status: "none" };
    },
  };
}
