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
    reason === "target_missing" || reason === "target_inaccessible" || reason === "target_unknown"
      ? reason
      : "workspace_not_available";
  const code =
    reason === "target_unknown"
      ? PROJECT_ERRORS.PROJECT_SYMLINK_BLOCKED
      : codeForAccessibility(accessibility, "ok");
  return { decision: "blocked", reason: guardReason, code };
}

/**
 * Design MOD-03 §4 steps 3-5, over an already canonicalized target:
 * not positively established (invalid / inaccessible / unknown) -> blocked, never allow;
 * outside the granted scope, or a destructive / outside_workspace action -> approval_required;
 * otherwise a normal read/write/create inside the scope -> allow (the existing grant applies).
 * Approval outcomes are layered on top by the application (only approval_required consults MOD-09).
 */
export function decideForTarget(target: TargetClassification, action: WorkspaceAction): GuardVerdict {
  if (target.accessibility !== "available" && target.accessibility !== "outside_granted_scope") {
    return blockedFor(target.accessibility, target.reason);
  }
  if (target.accessibility === "outside_granted_scope") {
    return { decision: "approval_required", reason: "outside_scope", code: PROJECT_ERRORS.PROJECT_OUTSIDE_SCOPE };
  }
  if (action === "destructive" || action === "outside_workspace") {
    return {
      decision: "approval_required",
      reason: "destructive_action",
      code: PROJECT_ERRORS.PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED,
    };
  }
  return { decision: "allow", reason: "in_scope", code: null };
}
