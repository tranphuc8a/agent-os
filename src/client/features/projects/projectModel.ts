import {
  PROJECT_ERRORS,
  type EvidenceRef,
  type Project,
  type ProjectLifecycle,
  type SymlinkState,
  type WorkspaceAccessibility,
  type WorkspaceGrantLifecycle,
  type WorkspaceInspection,
  type WorkspaceReason,
} from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import type { StatusTone } from "../../ui/StatusTag.js";
import { MISSING_SESSION_TEXT } from "../session/sessionState.js";

export type Tone = "ok" | "bad" | "wait" | "warn";

/** Maps a view-model tone to the shared StatusTag tone; the text label stays the primary signal. */
export function toStatusTone(tone: Tone): StatusTone {
  switch (tone) {
    case "ok":
      return "success";
    case "bad":
      return "error";
    case "wait":
      return "neutral";
    case "warn":
      return "warning";
  }
}

export type AccessibilityView = {
  label: string;
  icon: string;
  tone: Tone;
};

/** UI-004: every workspace state has a text label and a distinct glyph, never colour alone. */
export function describeAccessibility(value: WorkspaceAccessibility): AccessibilityView {
  switch (value) {
    case "available":
      return { label: "Khả dụng", icon: "✓", tone: "ok" };
    case "invalid":
      return { label: "Không hợp lệ", icon: "✕", tone: "bad" };
    case "inaccessible":
      return { label: "Không truy cập được", icon: "⊘", tone: "bad" };
    case "outside_granted_scope":
      return { label: "Ngoài phạm vi được cấp", icon: "▲", tone: "warn" };
    case "unknown":
      return { label: "Chưa xác định", icon: "?", tone: "wait" };
  }
}

export type LifecycleView = { label: string; icon: string; tone: Tone };

export function describeLifecycle(value: ProjectLifecycle): LifecycleView {
  switch (value) {
    case "draft":
      return { label: "Bản nháp", icon: "✎", tone: "warn" };
    case "active":
      return { label: "Đang hoạt động", icon: "●", tone: "ok" };
    case "archived":
      return { label: "Đã lưu trữ", icon: "▣", tone: "wait" };
  }
}

export const LIFECYCLE_FILTER_OPTIONS: readonly { value: ProjectLifecycle | "all"; label: string }[] = [
  { value: "all", label: "Tất cả vòng đời" },
  { value: "draft", label: "Bản nháp" },
  { value: "active", label: "Đang hoạt động" },
  { value: "archived", label: "Đã lưu trữ" },
];

const REASON_TEXT: Record<WorkspaceReason, string> = {
  ok: "Thư mục workspace tồn tại và đọc được.",
  missing: "Thư mục workspace không tồn tại.",
  not_directory: "Đường dẫn này không phải là một thư mục.",
  permission_denied: "Không đủ quyền truy cập thư mục này.",
  symlink_loop: "Đường dẫn đi qua liên kết tượng trưng bị lặp vòng.",
  dangling_symlink: "Liên kết tượng trưng trỏ tới đích không tồn tại.",
  unsupported_link_target: "Đích của liên kết tượng trưng không được hỗ trợ.",
  io_error: "Backend gặp lỗi đọc/ghi khi kiểm tra thư mục, chưa xác minh được.",
  path_changed:
    "Đường dẫn đã đổi đích so với phạm vi đã cấp (ví dụ liên kết tượng trưng nay trỏ sang thư mục khác). Quyền cũ không tự áp dụng cho đích mới.",
  filesystem_root: "Không cho phép dùng thư mục gốc của hệ thống tệp làm workspace.",
  forbidden_location:
    "Thư mục này bị cấm làm workspace (thư mục home, thư mục hệ thống hoặc nơi lưu dữ liệu của Agent OS).",
};

export function describeReason(reason: WorkspaceReason): string {
  return REASON_TEXT[reason];
}

const SYMLINK_TEXT: Record<SymlinkState, string> = {
  none: "Không có liên kết tượng trưng",
  resolved: "Đã phân giải liên kết tượng trưng",
  blocked: "Liên kết tượng trưng bị chặn",
  unknown: "Chưa xác định",
};

export function describeSymlink(value: SymlinkState): string {
  return SYMLINK_TEXT[value];
}

const GRANT_TEXT: Record<WorkspaceGrantLifecycle, string> = {
  pending: "Đang chờ cấp",
  granted: "Đã cấp",
  denied: "Bị từ chối",
  revoked: "Đã thu hồi",
  expired: "Hết hạn",
};

export function describeGrant(value: WorkspaceGrantLifecycle): string {
  return GRANT_TEXT[value];
}

const EVIDENCE_STATUS_TEXT: Record<EvidenceRef["status"], string> = {
  verified: "Đã xác minh",
  pending: "Đang chờ",
  unknown: "Chưa xác định",
};

export function describeEvidenceStatus(status: EvidenceRef["status"]): string {
  return EVIDENCE_STATUS_TEXT[status];
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("vi-VN", { hour12: false });
}

export type RunReadiness = {
  /** Display only: the backend re-checks the project and workspace before every run. */
  ready: boolean;
  headline: string;
  detail: string;
};

/**
 * Explains in words why a project can or cannot host an agent run. It only restates the state the
 * backend reported; the browser decides nothing about permissions.
 */
export function describeRunReadiness(project: Pick<Project, "lifecycle" | "accessibility">): RunReadiness {
  const { lifecycle, accessibility } = project;
  if (lifecycle === "archived") {
    return {
      ready: false,
      headline: "Chưa thể chạy agent: project đã lưu trữ",
      detail:
        "Project đã lưu trữ chỉ để đọc nên không nhận run mới và quyền truy cập workspace đã bị thu hồi. " +
        "Task, session, run và artifact đã liên kết vẫn được giữ để truy vết.",
    };
  }
  if (lifecycle === "draft") {
    return {
      ready: false,
      headline: "Chưa thể chạy agent: project đang ở bản nháp",
      detail:
        "Project được lưu ở bản nháp vì lần kiểm tra workspace đầu tiên chưa đạt, nên chưa được kích hoạt. " +
        "Hãy sửa đường dẫn workspace hoặc bấm “Kiểm tra lại workspace” khi thư mục đã sẵn sàng.",
    };
  }
  switch (accessibility) {
    case "available":
      return {
        ready: true,
        headline: "Đủ điều kiện chạy agent theo trạng thái hiện tại",
        detail: "Workspace khả dụng và project đang hoạt động. Backend vẫn kiểm tra lại workspace trước mỗi lần chạy.",
      };
    case "invalid":
      return {
        ready: false,
        headline: "Chưa thể chạy agent: workspace không hợp lệ",
        detail:
          "Thư mục workspace không còn hợp lệ (ví dụ đã bị xóa, di chuyển hoặc không phải thư mục). Run mới bị chặn. " +
          "Project và các liên kết cũ vẫn được giữ; Agent OS không tự đổi sang đường dẫn khác.",
      };
    case "inaccessible":
      return {
        ready: false,
        headline: "Chưa thể chạy agent: workspace không truy cập được",
        detail:
          "Backend không đủ quyền đọc/ghi thư mục workspace. Run mới bị chặn cho tới khi quyền truy cập được khôi phục " +
          "và workspace được kiểm tra lại.",
      };
    case "outside_granted_scope":
      return {
        ready: false,
        headline: "Chưa thể chạy agent: workspace nằm ngoài phạm vi được cấp",
        detail:
          "Đường dẫn thực (sau khi phân giải liên kết tượng trưng) vượt ra ngoài phạm vi đã cấp cho project, " +
          "ví dụ vì liên kết tượng trưng đã đổi đích. Run mới bị chặn; quyền không tự cấp lại và phạm vi không tự mở rộng. " +
          "Bấm “Kiểm tra lại workspace” để xem đường dẫn thực và xác nhận lại nếu đó là thư mục bạn muốn dùng.",
      };
    case "unknown":
      return {
        ready: false,
        headline: "Chưa thể chạy agent: chưa xác minh được workspace",
        detail:
          "Backend chưa có bằng chứng chắc chắn về workspace. Khi không chắc chắn, hệ thống chặn thay vì giả định là an toàn. " +
          "Hãy bấm “Kiểm tra lại workspace”.",
      };
  }
}

export type CreateOutcomeView = { tone: "ok" | "warn"; text: string };

/** Message after project.create / project.update / workspace.validate, built from what the server returned. */
export function describeInspectionOutcome(
  project: Pick<Project, "name" | "lifecycle" | "accessibility">,
  inspection: WorkspaceInspection,
  verb: "created" | "updated" | "validated",
): CreateOutcomeView {
  const subject =
    verb === "created"
      ? `Đã tạo project “${project.name}”.`
      : verb === "updated"
        ? `Đã lưu thay đổi của project “${project.name}” và kiểm tra lại workspace.`
        : `Đã kiểm tra lại workspace của project “${project.name}”.`;
  if (inspection.check.accessibility === "available") {
    return { tone: "ok", text: `${subject} Workspace khả dụng.` };
  }
  const reason = describeReason(inspection.reason);
  if (inspection.reason === "path_changed") {
    return {
      tone: "warn",
      text:
        `${subject} Workspace chưa đạt: ${reason} Project bị chặn chạy agent cho tới khi bạn xác nhận lại đường dẫn mới.`,
    };
  }
  const state = describeLifecycle(project.lifecycle).label.toLowerCase();
  const consequence =
    project.lifecycle === "draft"
      ? "Project vẫn được lưu ở bản nháp và chưa thể chạy agent cho tới khi workspace khả dụng."
      : `Project vẫn được giữ (${state}) nhưng chưa thể chạy agent cho tới khi workspace khả dụng.`;
  return { tone: "warn", text: `${subject} Workspace chưa đạt: ${reason} ${consequence}` };
}

export const ARCHIVE_CONSEQUENCE_TEXT =
  "Project sẽ chuyển sang chỉ đọc, không nhận run mới và quyền truy cập workspace đã cấp sẽ bị THU HỒI. " +
  "Task, session, run và artifact liên quan KHÔNG bị xóa và vẫn truy vết được. " +
  "Thư mục workspace trên đĩa không bị thay đổi.";
export const ARCHIVED_GRANT_REVOKED_TEXT = "Quyền truy cập workspace của project này đã bị thu hồi.";

export const FORBIDDEN_LOCATION_TEXT =
  "Thư mục này không được phép làm workspace: không dùng thư mục home, thư mục hệ thống hoặc nơi lưu dữ liệu của Agent OS. Hãy chọn một thư mục dự án cụ thể.";

const CODE_TEXT: Record<string, string> = {
  [PROJECT_ERRORS.PROJECT_NOT_FOUND]: "Không tìm thấy project này (mã không tồn tại hoặc không hợp lệ).",
  [PROJECT_ERRORS.PROJECT_CONFLICT]:
    "Project vừa được thay đổi ở nơi khác nên bản bạn đang xem đã cũ. Hãy tải lại dữ liệu mới nhất rồi áp dụng lại thay đổi.",
  [PROJECT_ERRORS.PROJECT_ARCHIVED]:
    "Project đã lưu trữ nên chỉ đọc: không thể sửa, lưu trữ lại hay kiểm tra workspace.",
  [PROJECT_ERRORS.PROJECT_WORKSPACE_INVALID]: "Workspace không hợp lệ nên backend từ chối thao tác.",
  [PROJECT_ERRORS.PROJECT_WORKSPACE_INACCESSIBLE]: "Workspace không truy cập được nên backend từ chối thao tác.",
  [PROJECT_ERRORS.PROJECT_WORKSPACE_UNKNOWN]: "Chưa xác minh được workspace nên backend từ chối thao tác.",
  [PROJECT_ERRORS.PROJECT_OUTSIDE_SCOPE]: "Đường dẫn nằm ngoài phạm vi workspace được cấp.",
  [PROJECT_ERRORS.PROJECT_SYMLINK_BLOCKED]: "Liên kết tượng trưng bị chặn nên backend từ chối thao tác.",
  [PROJECT_ERRORS.PROJECT_PATH_CHANGED]:
    "Đường dẫn workspace đã đổi đích so với phạm vi đã cấp; quyền không tự cấp lại. Hãy kiểm tra lại workspace và xác nhận đường dẫn mới.",
  [PROJECT_ERRORS.PROJECT_WORKSPACE_FORBIDDEN]: FORBIDDEN_LOCATION_TEXT,
  [PROJECT_ERRORS.PROJECT_ARCHIVE_REQUIRED]: "Thao tác này yêu cầu project phải được lưu trữ trước.",
  [PROJECT_ERRORS.PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED]: "Thao tác phá hủy cần được phê duyệt trước.",
  VALIDATION_FAILED:
    "Backend từ chối dữ liệu nhập. Hãy kiểm tra tên, đường dẫn workspace (tuyệt đối, không phải thư mục gốc hệ thống) và metadata.",
};

export const COMMAND_UNKNOWN_OUTCOME_HINT =
  "Kết quả chưa xác định: thao tác có thể đã được ghi. Hãy tải lại dữ liệu để kiểm tra trước khi thử lại.";

/** Fixed Vietnamese text for an API failure; raw server text is never shown. */
export function describeProjectError(error: ApiClientError, isCommand = false): string {
  if (error.kind === "session_required") return MISSING_SESSION_TEXT;
  const mapped = error.code === undefined ? undefined : CODE_TEXT[error.code];
  if (mapped !== undefined) return mapped;
  const code = error.code === undefined ? "" : ` (mã lỗi ${error.code})`;
  const hint = isCommand && error.kind === "network" ? ` ${COMMAND_UNKNOWN_OUTCOME_HINT}` : "";
  return `${error.message}${code}${hint}`;
}

export function isNotFound(error: ApiClientError): boolean {
  return error.code === PROJECT_ERRORS.PROJECT_NOT_FOUND || error.kind === "not_found";
}

export function isConflict(error: ApiClientError): boolean {
  return error.code === PROJECT_ERRORS.PROJECT_CONFLICT;
}

export const CONFIRM_PATH_CONSEQUENCE_TEXT =
  "Xác nhận sẽ thu hồi quyền truy cập workspace hiện tại và cấp quyền mới cho đúng thư mục thực bên trên. " +
  "Đường dẫn workspace của project sẽ được đổi thành đường dẫn thực này, và agent của project làm việc trong thư mục đó thay vì thư mục cũ. Chỉ xác nhận nếu bạn nhận ra và tin tưởng đường dẫn này.";

/** The canonical path a user may re-confirm after the target of the workspace path moved, if the backend reported one. */
export function pathChangeCandidate(inspection: WorkspaceInspection): string | undefined {
  if (inspection.reason !== "path_changed") return undefined;
  const { canonicalPath } = inspection.check;
  return canonicalPath === undefined || canonicalPath === "" ? undefined : canonicalPath;
}
