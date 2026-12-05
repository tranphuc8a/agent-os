import {
  PROJECT_ERRORS,
  type ProjectErrorCode,
  type WorkspaceAccessibility,
  type WorkspaceAction,
  type WorkspaceDecision,
  type WorkspaceGuardReason,
} from "../../../shared/contracts/index.js";
import { codeForAccessibility, type TargetClassification } from "./observation.js";

export type GuardVerdict = {
  decision: WorkspaceDecision;
  reason: WorkspaceGuardReason;
  code: ProjectErrorCode | null;
};

function blockedFor(
  accessibility: WorkspaceAccessibility,
  reason: TargetClassification["reason"],
): GuardVerdict {
  const guardReason: WorkspaceGuardReason =
    reason === "target_missing" || reason === "target_inaccessible"
      ? reason
      : "workspace_not_available";
  return { decision: "blocked", reason: guardReason, code: codeForAccessibility(accessibility, "ok") };
}

const SCOPE_UNVERIFIED_VERDICT: GuardVerdict = {
  decision: "blocked",
  reason: "outside_scope",
  code: PROJECT_ERRORS.PROJECT_OUTSIDE_SCOPE,
};

/**
 * Design MOD-03 §4 steps 3-5, over an already canonicalized target:
 * not positively established (invalid / inaccessible / scope unverified) -> blocked, never allow;
 * outside the granted scope, or a destructive / outside_workspace action -> approval_required;
 * a read/write/create inside the scope -> allow (the existing grant applies).
 * The action is matched against an explicit allow-list: an unrecognised action is blocked, it never
 * falls through to allow. Approval outcomes are layered on top by the application (only
 * approval_required consults MOD-09).
 */
export function decideForTarget(target: TargetClassification, action: WorkspaceAction): GuardVerdict {
  if (target.reason === "scope_unverified") return SCOPE_UNVERIFIED_VERDICT;
  if (target.accessibility !== "available" && target.accessibility !== "outside_granted_scope") {
    return blockedFor(target.accessibility, target.reason);
  }
  if (target.accessibility === "outside_granted_scope") {
    return { decision: "approval_required", reason: "outside_scope", code: PROJECT_ERRORS.PROJECT_OUTSIDE_SCOPE };
  }
  switch (action) {
    case "read":
    case "write":
    case "create":
      return { decision: "allow", reason: "in_scope", code: null };
    case "destructive":
    case "outside_workspace":
      return {
        decision: "approval_required",
        reason: "destructive_action",
        code: PROJECT_ERRORS.PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED,
      };
    default:
      return { decision: "blocked", reason: "action_unsupported", code: PROJECT_ERRORS.PROJECT_WORKSPACE_INVALID };
  }
}
