import {
  APPROVAL_ERROR_CODES,
  type WorkspaceGuardReason,
  type WorkspaceGuardResult,
} from "../../../shared/contracts/index.js";

/**
 * Policy verdict P0 over a workspace guard result (MOD-03 supplies the canonical scope; MOD-09 decides):
 * - normal action verified inside the scope      -> granted
 * - destructive action, or any target outside    -> approval_required
 * - scope / target not positively established    -> unknown (never executable)
 * - anything else that is not allowed            -> denied
 * Deny by default: a guard reason that is not listed below falls to `denied`, never to `granted`.
 */
export type PolicyVerdict =
  | { lifecycle: "granted"; reason: WorkspaceGuardReason }
  | { lifecycle: "approval_required"; reason: WorkspaceGuardReason }
  | { lifecycle: "denied" | "unknown"; reason: WorkspaceGuardReason; code: string };

/** Blocked reasons where the system could not establish scope or target (as opposed to a firm refusal). */
const UNKNOWN_REASONS: ReadonlySet<WorkspaceGuardReason> = new Set([
  "workspace_not_available",
  "target_unknown",
  "outside_scope",
]);

export function verdictOf(result: WorkspaceGuardResult): PolicyVerdict {
  const { decision, reason } = result;
  if (decision === "allow") {
    return reason === "in_scope" || reason === "approved"
      ? { lifecycle: "granted", reason }
      : { lifecycle: "denied", reason, code: APPROVAL_ERROR_CODES.permissionDenied };
  }
  if (decision === "approval_required") return { lifecycle: "approval_required", reason };
  return UNKNOWN_REASONS.has(reason)
    ? { lifecycle: "unknown", reason, code: APPROVAL_ERROR_CODES.permissionUnknown }
    : { lifecycle: "denied", reason, code: APPROVAL_ERROR_CODES.permissionDenied };
}
