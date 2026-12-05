import type { ApprovalCause, WorkspaceAction } from "../../../shared/contracts/index.js";

/**
 * P0 action allow-list and how each action is classified (design MOD-09 §4 step 3). An action that is
 * not in this table is never authorized: `classOf` answers undefined and the caller denies.
 *
 * - normal:     read / write / create. Allowed without approval only when the target is verified inside the
 *               granted workspace; the same action on a target outside it needs approval.
 * - destructive: needs approval even inside the workspace.
 * - external:   `outside_workspace` always needs approval.
 */
export type ActionClass = "normal" | "destructive" | "external";

const CLASS_BY_ACTION: Readonly<Record<WorkspaceAction, ActionClass>> = {
  read: "normal",
  write: "normal",
  create: "normal",
  destructive: "destructive",
  outside_workspace: "external",
};

export function classOf(action: string): ActionClass | undefined {
  return Object.hasOwn(CLASS_BY_ACTION, action) ? CLASS_BY_ACTION[action as WorkspaceAction] : undefined;
}

/** What the user is told could happen; fixed server text, never derived from requester input. */
export function knownConsequences(cause: ApprovalCause): string[] {
  return cause === "outside_scope"
    ? [
        "Hành động chạm tới vị trí nằm ngoài workspace đã được cấp.",
        "Phê duyệt chỉ áp dụng cho đúng hành động, mục tiêu và phạm vi này; không mở rộng workspace.",
      ]
    : [
        "Hành động có thể xóa hoặc ghi đè dữ liệu trong workspace và có thể không hoàn tác được.",
        "Phê duyệt chỉ áp dụng cho đúng hành động, mục tiêu và phạm vi này, một lần.",
      ];
}

export function defaultReason(cause: ApprovalCause): string {
  return cause === "outside_scope"
    ? "Hành động hướng tới vị trí ngoài workspace đã cấp."
    : "Hành động phá hủy dữ liệu trong workspace.";
}
