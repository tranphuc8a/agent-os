import {
  AGENT_ERROR_CODES,
  RUNTIME_ERROR_CODES,
  SESSION_ERROR_CODES,
  SESSION_LIFECYCLES,
  SESSION_NAME_MAX_LENGTH,
  SESSION_PROMPT_MAX_LENGTH,
  sessionNameSchema,
  type RuntimeDescriptor,
  type Session,
  type SessionLifecycle,
  type StartSessionPayload,
} from "../../../shared/contracts/index.js";
import type { StatusTone } from "../../ui/StatusTag.js";

export type LifecycleView = { label: string; tone: StatusTone; description: string };

const LIFECYCLE_VIEWS: Readonly<Record<SessionLifecycle, LifecycleView>> = {
  creating: {
    label: "Đang tạo",
    tone: "processing",
    description: "Phiên đã được ghi nhận và đang khởi động runtime. Chưa có bằng chứng phiên đã chạy.",
  },
  running: {
    label: "Đang chạy",
    tone: "processing",
    description: "Runtime đang xử lý. Bạn có thể dừng phiên; chỉ gửi được tin nhắn khi phiên chuyển sang «Đang chờ bạn».",
  },
  waiting: {
    label: "Đang chờ bạn",
    tone: "warning",
    description: "Runtime đã xử lý xong lượt hiện tại và đang chờ tin nhắn tiếp theo của bạn.",
  },
  stopped: {
    label: "Đã dừng",
    tone: "neutral",
    description: "Runtime đã xác nhận dừng. Phiên không thể tiếp tục; có thể lưu trữ hoặc tạo phiên mới.",
  },
  failed: {
    label: "Lỗi",
    tone: "error",
    description: "Phiên kết thúc do lỗi. Phiên không thể tiếp tục; có thể lưu trữ hoặc tạo phiên mới.",
  },
  cancelled: {
    label: "Đã hủy",
    tone: "neutral",
    description: "Phiên đã bị hủy. Phiên không thể tiếp tục; có thể lưu trữ hoặc tạo phiên mới.",
  },
  archived: {
    label: "Đã lưu trữ",
    tone: "neutral",
    description: "Phiên đã được lưu trữ và chỉ còn để xem lại.",
  },
};

/** Fixed text per lifecycle; the lifecycle only ever comes from the owner (never from output text). */
export function describeLifecycle(lifecycle: SessionLifecycle): LifecycleView {
  return LIFECYCLE_VIEWS[lifecycle];
}

export const LIFECYCLE_FILTER_OPTIONS: readonly { value: SessionLifecycle; label: string }[] = SESSION_LIFECYCLES.map(
  (value) => ({ value, label: LIFECYCLE_VIEWS[value].label }),
);

export const isLiveLifecycle = (lifecycle: SessionLifecycle): boolean =>
  lifecycle === "creating" || lifecycle === "running" || lifecycle === "waiting";

export type ActionState = { enabled: true } | { enabled: false; reason: string };

export type SessionActionKey = "send" | "stop" | "rename" | "archive";

const enabled: ActionState = { enabled: true };
const blocked = (reason: string): ActionState => ({ enabled: false, reason });

const ENDED_TEXT = "Phiên đã kết thúc nên không thể tiếp tục; hãy tạo phiên mới.";

function sendState(lifecycle: SessionLifecycle): ActionState {
  switch (lifecycle) {
    case "waiting":
      return enabled;
    case "creating":
      return blocked("Phiên đang được tạo; chỉ gửi được tin nhắn khi phiên ở trạng thái «Đang chờ bạn».");
    case "running":
      return blocked("Runtime đang xử lý; chỉ gửi được tin nhắn khi phiên ở trạng thái «Đang chờ bạn».");
    case "stopped":
    case "failed":
    case "cancelled":
      return blocked(ENDED_TEXT);
    case "archived":
      return blocked("Phiên đã lưu trữ nên không thể tiếp tục; hãy tạo phiên mới.");
  }
}

function stopState(lifecycle: SessionLifecycle): ActionState {
  if (lifecycle === "running" || lifecycle === "waiting") return enabled;
  if (lifecycle === "creating") return blocked("Phiên đang được tạo; chỉ dừng được khi phiên đang chạy hoặc đang chờ bạn.");
  return blocked("Phiên không còn chạy nên không cần dừng.");
}

function archiveState(lifecycle: SessionLifecycle): ActionState {
  if (lifecycle === "stopped" || lifecycle === "failed" || lifecycle === "cancelled") return enabled;
  if (lifecycle === "archived") return blocked("Phiên đã được lưu trữ.");
  return blocked("Chỉ lưu trữ được phiên đã dừng, lỗi hoặc đã hủy; hãy dừng phiên trước.");
}

export type SessionActions = Readonly<Record<SessionActionKey, ActionState>>;

/** Which actions a lifecycle allows, with the reason in words when one is locked. */
export function sessionActions(lifecycle: SessionLifecycle): SessionActions {
  return { send: sendState(lifecycle), stop: stopState(lifecycle), rename: enabled, archive: archiveState(lifecycle) };
}

export const UNSUPPORTED_NATIVE_CONTROLS: readonly { key: "fork" | "pause" | "resume"; label: string }[] = [
  { key: "fork", label: "Fork" },
  { key: "pause", label: "Tạm dừng" },
  { key: "resume", label: "Tiếp tục (resume)" },
];

export const UNSUPPORTED_NATIVE_TEXT = "Chưa hỗ trợ/chưa xác minh";
export const UNSUPPORTED_NATIVE_NOTE =
  "Fork, tạm dừng và resume của runtime là tính năng P1; chúng chỉ xuất hiện khi runtime có bằng chứng khả năng tương ứng.";

export const SHORT_ID_LENGTH = 8;

export const shortId = (id: string): string => id.slice(0, SHORT_ID_LENGTH);

/** The session name, or a short id when it has none. */
export function sessionTitle(session: Pick<Session, "sessionId" | "name">): string {
  return session.name === undefined || session.name.trim() === "" ? `Phiên ${shortId(session.sessionId)}` : session.name;
}

const dateTime = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "medium", hour12: false });

export function formatTime(iso: string | undefined): string {
  if (iso === undefined) return "Chưa có";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "Không xác định" : dateTime.format(date);
}

/** Latest activity, falling back to the last owner update when the runtime has produced nothing yet. */
export const activityTime = (session: Session): string => session.lastActivityAt ?? session.updatedAt;

export const SESSION_LIST_LIMIT = 50;

/** Fixed Vietnamese text per MOD-05 / runtime / generic command error code. Server messages are never shown. */
export const SESSION_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  [SESSION_ERROR_CODES.startCapabilityUnknown]:
    "Runtime chưa có bằng chứng đã xác minh cho khả năng bắt đầu, đọc đầu ra hoặc dừng nên chưa thể tạo phiên. Hãy mở trang Runtime và chạy «Kiểm chứng khả năng».",
  [SESSION_ERROR_CODES.startCapabilityUnsupported]:
    "Runtime đã được xác minh là không hỗ trợ một khả năng mà phiên cần (bắt đầu, đọc đầu ra hoặc dừng). Hãy chọn runtime khác.",
  [SESSION_ERROR_CODES.runtimeNotReady]:
    "Runtime chưa ở trạng thái «Sẵn sàng» hoặc chưa có trình điều khiển phiên cho loại runtime này. Hãy kiểm tra runtime trên trang Runtime.",
  [SESSION_ERROR_CODES.startFailed]:
    "Không khởi động được phiên làm việc. Chưa có bằng chứng phiên đã chạy; hãy kiểm tra runtime rồi tạo lại phiên.",
  [SESSION_ERROR_CODES.stopFailed]:
    "Runtime báo không dừng được phiên. Trạng thái phiên được giữ nguyên và phiên có thể vẫn đang chạy; hãy thử dừng lại.",
  [SESSION_ERROR_CODES.stopUnknown]:
    "Runtime chưa xác nhận phiên đã dừng, nên phiên có thể vẫn đang chạy. Trạng thái phiên được giữ nguyên; hãy chờ ít giây rồi thử dừng lại.",
  [SESSION_ERROR_CODES.resumeUnavailable]:
    "Không thể tiếp tục phiên này: phiên đã kết thúc (hoặc runtime không nhận tin nhắn). Nội dung bạn nhập vẫn được giữ; hãy tạo phiên mới nếu cần làm tiếp.",
  [SESSION_ERROR_CODES.archiveFailed]: "Không lưu trữ được phiên. Trạng thái phiên được giữ nguyên; hãy thử lại.",
  [SESSION_ERROR_CODES.linkInvalid]:
    "Liên kết không hợp lệ: agent, project hoặc task không tồn tại, đã bị lưu trữ hoặc xóa, agent khác runtime, hoặc task thuộc project khác. Hãy chọn lại.",
  [SESSION_ERROR_CODES.workspaceBlocked]:
    "Không dùng được workspace của project (bị chặn hoặc chưa được cấp quyền) nên chưa thể tạo phiên. Hãy kiểm tra project trên trang Projects.",
  [SESSION_ERROR_CODES.notFound]: "Không tìm thấy phiên này; có thể nó không còn tồn tại. Hãy quay lại danh sách.",
  [SESSION_ERROR_CODES.invalidTransition]:
    "Trạng thái hiện tại của phiên không cho phép thao tác này. Hãy tải lại để xem trạng thái mới nhất.",
  [SESSION_ERROR_CODES.notLive]:
    "Phiên không còn tiến trình runtime đang chạy (ví dụ sau khi ứng dụng khởi động lại) nên không thể dừng hay gửi tin nhắn.",
  [SESSION_ERROR_CODES.projectRequired]:
    "Phiên bắt buộc phải có project vì workspace của project là thư mục làm việc. Hãy chọn project.",
  [SESSION_ERROR_CODES.streamEnded]: "Luồng đầu ra của runtime kết thúc bất ngờ.",
  [SESSION_ERROR_CODES.backendRestarted]: "Ứng dụng đã khởi động lại nên không xác minh được trạng thái thật của phiên.",
  [SESSION_ERROR_CODES.runtimeFailed]: "Runtime báo lỗi khiến phiên kết thúc.",
  [RUNTIME_ERROR_CODES.notFound]: "Không tìm thấy runtime đã chọn; có thể nó không còn được ghi nhận. Hãy tải lại danh sách runtime.",
  [AGENT_ERROR_CODES.notFound]: "Không tìm thấy agent đã chọn; có thể nó đã bị xóa. Hãy chọn agent khác.",
  [AGENT_ERROR_CODES.notRunnable]: "Agent hiện không thể chạy (chưa bật hoặc thiếu cấu hình bắt buộc). Hãy chọn agent khác.",
  VALIDATION_FAILED: "Dữ liệu gửi lên không hợp lệ. Hãy kiểm tra lại rồi thử lại.",
  COMMAND_ID_REUSED: "Mã lệnh này đã được dùng cho nội dung khác. Hãy thử lại thao tác.",
  UNKNOWN_OPERATION: "Backend không hỗ trợ thao tác này.",
};

/** Why a session ended in `failed`, from its stable failure code (never from output text). */
export function describeFailureCode(code: string | undefined): string | undefined {
  return code === undefined ? undefined : (SESSION_ERROR_MESSAGES[code] ?? "Phiên kết thúc do lỗi chưa được ứng dụng nhận diện.");
}

export const NO_READY_RUNTIME_TEXT =
  "Chưa có runtime nào ở trạng thái «Sẵn sàng» nên chưa thể tạo phiên. Hãy mở trang Runtime, bấm «Kiểm tra» cho runtime đã tìm thấy rồi «Kiểm chứng khả năng» để có bằng chứng bắt đầu, đọc đầu ra và dừng.";

export const STREAM_LOST_TEXT = "Mất kết nối luồng sự kiện — trạng thái có thể cũ";
export const STREAM_LOST_DETAIL =
  "Trạng thái và output hiển thị là lần cập nhật cuối cùng đã xác minh; mất kết nối không có nghĩa phiên đã dừng. Bấm «Nạp lại» để đọc lại từ backend.";

export const isStreamLost = (status: string): boolean => status === "reconnecting" || status === "needs-resync";

export function describeStopOutcome(session: Pick<Session, "lifecycle">): string {
  if (session.lifecycle === "stopped") return "Phiên đã dừng (runtime đã xác nhận).";
  return `Lệnh dừng đã được xử lý nhưng phiên chưa ở trạng thái «Đã dừng» (hiện là «${describeLifecycle(session.lifecycle).label}»).`;
}

export type NameCheck = { ok: true; value: string } | { ok: false; message: string };

export const NAME_REQUIRED_TEXT = "Hãy nhập tên phiên.";
export const NAME_TOO_LONG_TEXT = `Tên phiên dài tối đa ${String(SESSION_NAME_MAX_LENGTH)} ký tự.`;
export const NAME_INVALID_TEXT = "Tên phiên không được chứa ký tự điều khiển (xuống dòng, tab...).";

export function checkSessionName(input: string): NameCheck {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: false, message: NAME_REQUIRED_TEXT };
  if (trimmed.length > SESSION_NAME_MAX_LENGTH) return { ok: false, message: NAME_TOO_LONG_TEXT };
  const parsed = sessionNameSchema.safeParse(trimmed);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: NAME_INVALID_TEXT };
}

export const MESSAGE_REQUIRED_TEXT = "Hãy nhập nội dung tin nhắn.";
export const MESSAGE_TOO_LONG_TEXT = `Tin nhắn dài tối đa ${String(SESSION_PROMPT_MAX_LENGTH)} ký tự.`;

export type MessageCheck = { ok: true; value: string } | { ok: false; message: string };

/** The message is sent verbatim (whitespace is content for an agent), but blank text is refused. */
export function checkMessage(input: string): MessageCheck {
  if (input.trim() === "") return { ok: false, message: MESSAGE_REQUIRED_TEXT };
  if (input.length > SESSION_PROMPT_MAX_LENGTH) return { ok: false, message: MESSAGE_TOO_LONG_TEXT };
  return { ok: true, value: input };
}

/** Draft text left in the box after a send: cleared only by a verified success. */
export const draftAfterSend = (draft: string, succeeded: boolean): string => (succeeded ? "" : draft);

export const selectableRuntimes = (runtimes: readonly RuntimeDescriptor[]): RuntimeDescriptor[] =>
  runtimes.filter((runtime) => runtime.lifecycle === "ready");

export const startKey = (payload: StartSessionPayload): string =>
  `start:${payload.runtimeId}:${payload.projectId ?? ""}:${payload.agentId ?? ""}:${payload.taskId ?? ""}:${payload.initialPrompt ?? ""}`;
export const stopKey = (sessionId: string): string => `stop:${sessionId}`;
export const archiveKey = (sessionId: string): string => `archive:${sessionId}`;
export const renameKey = (sessionId: string, name: string): string => `rename:${sessionId}:${name}`;
export const continueKey = (sessionId: string, message: string): string => `continue:${sessionId}:${message}`;

/** Query value of the detail view: `/sessions?session=<id>`. */
export const SESSIONS_ROUTE = "/sessions";
export const SESSION_QUERY_PARAM = "session";

export function sessionDetailPath(sessionId: string): string {
  return `${SESSIONS_ROUTE}?${SESSION_QUERY_PARAM}=${encodeURIComponent(sessionId)}`;
}
