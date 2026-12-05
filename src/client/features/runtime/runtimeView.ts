import {
  CAPABILITY_NAMES,
  RUNTIME_ERROR_CODES,
  RUNTIME_EVENT_SOURCE,
  RUNTIME_EVENT_TYPES,
  RUNTIME_KINDS,
  RUNTIME_PATH_MAX_LENGTH,
  registerRuntimeInputSchema,
  type CapabilityName,
  type CapabilityReport,
  type CapabilityState,
  type RegisterRuntimeInput,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeLifecycle,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { MISSING_SESSION_TEXT } from "../session/sessionState.js";

export type Tone = "ok" | "bad" | "wait" | "todo";

export const KIND_LABELS: Readonly<Record<RuntimeKind, string>> = {
  "claude-code": "Claude Code",
  "gemini-cli": "Gemini CLI",
  "antigravity-cli": "Antigravity CLI",
};

export const KIND_FILE_HINTS: Readonly<Record<RuntimeKind, string>> = {
  "claude-code": "claude",
  "gemini-cli": "gemini",
  "antigravity-cli": "agy",
};

export function isRuntimeKind(value: string): value is RuntimeKind {
  return RUNTIME_KINDS.some((kind) => kind === value);
}

export type LifecycleView = {
  label: string;
  icon: "✓" | "!" | "✕" | "?" | "■" | "◇";
  tone: Tone;
  description: string;
};

const NOT_CHECKED_YET = "Chưa được kiểm tra: bấm «Kiểm tra» để xác minh phiên bản và đăng nhập.";

const LIFECYCLE_VIEWS: Readonly<Record<RuntimeLifecycle, LifecycleView>> = {
  ready: {
    label: "Sẵn sàng",
    icon: "✓",
    tone: "ok",
    description: "Đã đăng nhập và cả ba khả năng đều được xác minh bằng bằng chứng.",
  },
  unready: {
    label: "Chưa sẵn sàng",
    icon: "!",
    tone: "todo",
    description: "Runtime chạy được nhưng chưa đủ bằng chứng để dùng cho phiên làm việc.",
  },
  not_installed: {
    label: "Chưa cài",
    icon: "✕",
    tone: "bad",
    description: "Không tìm thấy tệp thực thi của runtime này.",
  },
  authentication_required: {
    label: "Cần đăng nhập",
    icon: "!",
    tone: "todo",
    description: "Runtime cần được đăng nhập bằng chính CLI của nó.",
  },
  unknown: {
    label: "Chưa xác minh",
    icon: "?",
    tone: "wait",
    description: "Chưa xác minh được trạng thái của runtime này; không coi là sẵn sàng.",
  },
  error: {
    label: "Lỗi",
    icon: "✕",
    tone: "bad",
    description: "Kiểm tra runtime gặp lỗi.",
  },
  disabled: {
    label: "Tắt",
    icon: "■",
    tone: "wait",
    description: "Runtime đang bị tắt.",
  },
  registered: {
    label: "Đã đăng ký",
    icon: "◇",
    tone: "wait",
    description: NOT_CHECKED_YET,
  },
  discovered: {
    label: "Đã phát hiện",
    icon: "◇",
    tone: "wait",
    description: NOT_CHECKED_YET,
  },
  unregistered: {
    label: "Chưa đăng ký",
    icon: "◇",
    tone: "wait",
    description: "Runtime này chưa được ghi nhận.",
  },
};

export function describeLifecycle(lifecycle: RuntimeLifecycle): LifecycleView {
  return LIFECYCLE_VIEWS[lifecycle];
}

export type CapabilityView = {
  label: "Đã xác minh hỗ trợ" | "Không hỗ trợ (đã xác minh)" | "Chưa xác minh";
  icon: "✓" | "✕" | "?";
  tone: "supported" | "unsupported" | "unknown";
};

const CAPABILITY_VIEWS: Readonly<Record<CapabilityState, CapabilityView>> = {
  supported: { label: "Đã xác minh hỗ trợ", icon: "✓", tone: "supported" },
  unsupported: { label: "Không hỗ trợ (đã xác minh)", icon: "✕", tone: "unsupported" },
  unknown: { label: "Chưa xác minh", icon: "?", tone: "unknown" },
};

/** `unknown` is never worded as supported. */
export function describeCapability(state: CapabilityState): CapabilityView {
  return CAPABILITY_VIEWS[state];
}

export const CAPABILITY_LABELS: Readonly<Record<CapabilityName, string>> = {
  start: "Bắt đầu phiên (start)",
  output: "Đọc đầu ra (output)",
  stop: "Dừng phiên (stop)",
};

const CAPABILITY_SHORT_LABELS: Readonly<Record<CapabilityName, string>> = {
  start: "bắt đầu",
  output: "đọc đầu ra",
  stop: "dừng",
};

export const CAPABILITY_BLOCKS_START_TEXT = "Chưa xác minh khả năng thì không thể bắt đầu phiên.";
export const CAPABILITIES_ALL_VERIFIED_TEXT = "Cả ba khả năng đã được xác minh bằng bằng chứng.";
export const CAPABILITIES_UNAVAILABLE_TEXT =
  "Không tải được báo cáo khả năng của runtime này, nên coi như chưa xác minh. " + CAPABILITY_BLOCKS_START_TEXT;
export const REAL_SESSION_VERIFY_NOTE =
  "Với Claude Code, nút «Kiểm chứng khả năng» trên thẻ runtime chạy một phiên thật tối thiểu (có thể tốn chi phí nhỏ; luôn hỏi xác nhận trước). Gemini CLI và Antigravity CLI chưa có cách kiểm chứng.";

export type CapabilitySummary = { allSupported: boolean; text: string };

function listNames(report: CapabilityReport, state: CapabilityState): string {
  return CAPABILITY_NAMES.filter((name) => report.capabilities[name] === state)
    .map((name) => CAPABILITY_SHORT_LABELS[name])
    .join(", ");
}

export function summarizeCapabilities(report: CapabilityReport): CapabilitySummary {
  const unknown = listNames(report, "unknown");
  const unsupported = listNames(report, "unsupported");
  if (unknown === "" && unsupported === "") return { allSupported: true, text: CAPABILITIES_ALL_VERIFIED_TEXT };
  const parts = [CAPABILITY_BLOCKS_START_TEXT];
  if (unknown !== "") parts.push(`Chưa xác minh: ${unknown}.`);
  if (unsupported !== "") parts.push(`Không hỗ trợ (đã xác minh): ${unsupported}.`);
  return { allSupported: false, text: parts.join(" ") };
}

export type ReasonText = { message: string; nextAction: string };

const CAPABILITY_NEXT =
  "Khả năng chỉ được biết sau khi có bằng chứng từ một lần chạy đã xác minh. Với Claude Code, bấm «Kiểm chứng khả năng»; các runtime khác chưa có cách kiểm chứng.";

const REASON_TEXTS: Readonly<Record<string, ReasonText>> = {
  [RUNTIME_ERROR_CODES.notInstalled]: {
    message: "Không tìm thấy tệp thực thi của runtime này trên máy.",
    nextAction:
      "Tự cài runtime rồi bấm «Tìm runtime», hoặc đăng ký thủ công đường dẫn tới tệp thực thi. Agent OS không tự cài runtime.",
  },
  [RUNTIME_ERROR_CODES.shimUnsupported]: {
    message: "Chỉ có lối tắt .cmd/.bat nên Agent OS không chạy được (không dùng shell).",
    nextAction: "Đăng ký tệp .exe gốc của runtime, hoặc node.exe cùng tệp khởi chạy riêng của CLI.",
  },
  [RUNTIME_ERROR_CODES.pathNotFound]: {
    message: "Đường dẫn đã đăng ký không còn tồn tại.",
    nextAction: "Kiểm tra lại đường dẫn hoặc đăng ký đường dẫn đúng.",
  },
  [RUNTIME_ERROR_CODES.pathNotAbsolute]: {
    message: "Đường dẫn phải là đường dẫn tuyệt đối.",
    nextAction: "Nhập đầy đủ đường dẫn tới tệp thực thi của runtime.",
  },
  [RUNTIME_ERROR_CODES.pathNotFile]: {
    message: "Đường dẫn không trỏ tới một tệp thông thường.",
    nextAction: "Chọn đúng tệp thực thi của runtime, không phải thư mục.",
  },
  [RUNTIME_ERROR_CODES.pathNotAllowed]: {
    message: "Tên tệp không thuộc danh sách tên được phép cho loại runtime này.",
    nextAction: "Chọn đúng loại runtime và đúng tệp thực thi riêng của nó.",
  },
  [RUNTIME_ERROR_CODES.accessDenied]: {
    message: "Không có quyền chạy tệp thực thi này.",
    nextAction: "Sửa quyền của tệp hoặc đăng ký một tệp thực thi khác.",
  },
  [RUNTIME_ERROR_CODES.authRequired]: {
    message: "Runtime chưa đăng nhập hoặc phiên đăng nhập đã hết hạn.",
    nextAction: "Đăng nhập bằng chính CLI của runtime trong terminal rồi bấm «Kiểm tra» lại.",
  },
  [RUNTIME_ERROR_CODES.probeFailed]: {
    message: "Runtime không trả lời lần kiểm tra phiên bản hoặc đăng nhập.",
    nextAction: "Bấm «Kiểm tra» lại; nếu vẫn lỗi, thử chạy runtime trong terminal để xem nguyên nhân.",
  },
  [RUNTIME_ERROR_CODES.capabilityUnknown]: {
    message: "Chưa có bằng chứng đã xác minh về đăng nhập hoặc khả năng của runtime.",
    nextAction: CAPABILITY_NEXT,
  },
  [RUNTIME_ERROR_CODES.capabilityUnsupported]: {
    message: "Có khả năng đã được xác minh là không hỗ trợ.",
    nextAction: "Dùng runtime khác cho công việc cần khả năng đó.",
  },
  [RUNTIME_ERROR_CODES.reprobeRequired]: {
    message: "Ứng dụng vừa khởi động lại; runtime chưa được kiểm tra lại kể từ đó.",
    nextAction: "Bấm «Kiểm tra» để xác minh lại.",
  },
};

const FALLBACK_NEXT_ACTION = "Bấm «Kiểm tra» lại; nếu vẫn lỗi, kiểm tra runtime trong terminal.";

export type ReasonView = ReasonText & { code: string };

/** Fixed Vietnamese text per reason code; the server's (English) message is never shown. */
export function describeReason(reason: RuntimeReason): ReasonView {
  const known = REASON_TEXTS[reason.code];
  if (known !== undefined) return { code: reason.code, ...known };
  return {
    code: reason.code,
    message: "Runtime chưa sẵn sàng vì một lý do chưa được ứng dụng nhận diện.",
    nextAction: FALLBACK_NEXT_ACTION,
  };
}

const joinText = (text: ReasonText): string => `${text.message} ${text.nextAction}`;

/** Fixed Vietnamese text per command error code. Server messages are never shown. */
export const RUNTIME_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(REASON_TEXTS).map(([code, text]) => [code, joinText(text)])),
  [RUNTIME_ERROR_CODES.notFound]: "Không tìm thấy runtime này; có thể nó không còn được ghi nhận. Hãy tải lại danh sách.",
  [RUNTIME_ERROR_CODES.verificationInProgress]:
    "Một phiên kiểm chứng của runtime này đang chạy (có thể do lần bấm trước hoặc ở cửa sổ khác). Hãy chờ khoảng một phút rồi tải lại danh sách.",
  [RUNTIME_ERROR_CODES.verificationFailed]:
    "Phiên kiểm chứng đã chạy nhưng không quan sát được khả năng nào; các khả năng giữ nguyên trạng thái cũ. Phiên có thể đã tốn một khoản nhỏ. Hãy kiểm tra đăng nhập của Claude Code rồi thử lại sau.",
  [RUNTIME_ERROR_CODES.eventConflict]: "Runtime vừa thay đổi trong lúc đang kiểm tra. Hãy bấm «Kiểm tra» lại.",
  VALIDATION_FAILED: "Dữ liệu gửi lên không hợp lệ. Hãy kiểm tra lại rồi thử lại.",
  COMMAND_ID_REUSED: "Mã lệnh này đã được dùng cho nội dung khác. Hãy thử lại thao tác.",
  UNKNOWN_OPERATION: "Backend không hỗ trợ thao tác này.",
};

const PATH_ERROR_CODES: ReadonlySet<string> = new Set([
  RUNTIME_ERROR_CODES.pathNotFound,
  RUNTIME_ERROR_CODES.pathNotAbsolute,
  RUNTIME_ERROR_CODES.pathNotFile,
  RUNTIME_ERROR_CODES.pathNotAllowed,
  RUNTIME_ERROR_CODES.shimUnsupported,
  RUNTIME_ERROR_CODES.accessDenied,
]);

/** True when a register failure belongs next to the path input rather than in a general message. */
export const isPathErrorCode = (code: string | undefined): boolean => code !== undefined && PATH_ERROR_CODES.has(code);

export const UNKNOWN_OUTCOME_TEXT =
  "Kết quả chưa xác định (mất kết nối hoặc quá thời gian). Bấm lại sẽ gửi cùng mã lệnh: nếu lệnh đã thực hiện, backend trả lại kết quả đã lưu thay vì làm lại.";

/** Text for a failed read or command; a missing session gets the launch instructions. */
export function describeError(error: ApiClientError): string {
  return error.kind === "session_required" ? MISSING_SESSION_TEXT : error.message;
}

export type RegisterValues = { kind: RuntimeKind; executablePath: string };

export const EMPTY_REGISTER: RegisterValues = { kind: "claude-code", executablePath: "" };

export const PATH_REQUIRED_TEXT = "Hãy nhập đường dẫn tuyệt đối tới tệp thực thi của runtime.";
export const PATH_TOO_LONG_TEXT = `Đường dẫn dài quá ${String(RUNTIME_PATH_MAX_LENGTH)} ký tự.`;
export const PATH_INVALID_TEXT = "Đường dẫn chứa ký tự không hợp lệ.";

export type RegisterBuild = { ok: true; value: RegisterRuntimeInput } | { ok: false; message: string };

export function buildRegisterInput(values: RegisterValues): RegisterBuild {
  const executablePath = values.executablePath.trim();
  if (executablePath === "") return { ok: false, message: PATH_REQUIRED_TEXT };
  if (executablePath.length > RUNTIME_PATH_MAX_LENGTH) return { ok: false, message: PATH_TOO_LONG_TEXT };
  const parsed = registerRuntimeInputSchema.safeParse({ kind: values.kind, executablePath });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: PATH_INVALID_TEXT };
}

export function sourceLabel(source: RuntimeDescriptor["source"]): string {
  return source === "manual" ? "Đăng ký thủ công" : "Tự phát hiện";
}

const KIND_ORDER: ReadonlyMap<string, number> = new Map(RUNTIME_KINDS.map((kind, index) => [kind, index]));

/** Stable display order: kind order, then path, then id. */
export function sortRuntimes<T extends { runtime: RuntimeDescriptor }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => {
    const byKind = (KIND_ORDER.get(a.runtime.kind) ?? 0) - (KIND_ORDER.get(b.runtime.kind) ?? 0);
    if (byKind !== 0) return byKind;
    const byPath = (a.runtime.executablePath ?? "").localeCompare(b.runtime.executablePath ?? "");
    return byPath !== 0 ? byPath : a.runtime.runtimeId.localeCompare(b.runtime.runtimeId);
  });
}

export function summarizeDiscovery(runtimes: readonly RuntimeDescriptor[]): string {
  const found = runtimes.filter((runtime) => runtime.lifecycle !== "not_installed").length;
  const missing = runtimes.filter((runtime) => runtime.lifecycle === "not_installed").length;
  return `Đã tìm xong: ${String(found)} runtime tìm thấy trên máy, ${String(missing)} chưa cài. Hãy bấm «Kiểm tra» để xác minh từng runtime.`;
}

export const RUNTIME_EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(RUNTIME_EVENT_TYPES));

type EventLike = { eventType: string; seq: number; source: string; entityType: string };

export const isRuntimeEvent = (event: EventLike): boolean =>
  event.source === RUNTIME_EVENT_SOURCE && event.entityType === "runtime" && RUNTIME_EVENT_TYPE_SET.has(event.eventType);

/** Highest journal `seq` of a MOD-01 event in the shared stream (0 when none): a refresh trigger. */
export function latestRuntimeEventSeq(events: readonly EventLike[]): number {
  let latest = 0;
  for (const event of events) {
    if (isRuntimeEvent(event) && event.seq > latest) latest = event.seq;
  }
  return latest;
}

export type ReconnectTracker = { opened: boolean; wasOpen: boolean; reconnects: number };

export const INITIAL_RECONNECT_TRACKER: ReconnectTracker = { opened: false, wasOpen: false, reconnects: 0 };

/**
 * Counts how often the shared stream came back to "open" after having been open before, so the page
 * can re-read from the API after a reconnect or resync even when no runtime event was delivered.
 */
export function trackReconnect(previous: ReconnectTracker, status: string): ReconnectTracker {
  const isOpen = status === "open";
  if (!isOpen) return previous.wasOpen ? { ...previous, wasOpen: false } : previous;
  if (previous.wasOpen) return previous;
  return { opened: true, wasOpen: true, reconnects: previous.opened ? previous.reconnects + 1 : previous.reconnects };
}

export const STREAM_STALE_TEXT =
  "Luồng sự kiện chưa ở trạng thái “Đã kết nối” nên danh sách có thể không tự cập nhật; hãy bấm “Làm mới”.";

export const DISCOVER_KEY = "discover";
export const REGISTER_KEY = "register";
export const probeKey = (runtimeId: string): string => `probe:${runtimeId}`;
export const registerKey = (input: RegisterRuntimeInput): string => `${REGISTER_KEY}:${input.kind}:${input.executablePath}`;

/** discover and register change the runtime list, so they block every probe (and each other). */
export const isListCommandBusy = (busy: ReadonlySet<string>): boolean =>
  Array.from(busy).some((key) => key === DISCOVER_KEY || key.startsWith(`${REGISTER_KEY}:`));

export const isRegisterBusy = (busy: ReadonlySet<string>): boolean =>
  Array.from(busy).some((key) => key.startsWith(`${REGISTER_KEY}:`));
