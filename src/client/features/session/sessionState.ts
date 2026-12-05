import { sessionInfoSchema } from "../../../shared/contracts/index.js";
import type { ApiClient } from "../../api/client.js";

export type SessionState =
  | { kind: "checking" }
  | { kind: "active" }
  | { kind: "missing" }
  | { kind: "unknown" };

export const INITIAL_SESSION_STATE: SessionState = { kind: "checking" };

export type SessionView = {
  label: "Đang kiểm tra" | "Hợp lệ" | "Chưa có phiên" | "Không xác định";
  icon: "…" | "✓" | "✕" | "?";
  tone: "checking" | "connected" | "disconnected";
};

export function describeSession(state: SessionState): SessionView {
  switch (state.kind) {
    case "checking":
      return { label: "Đang kiểm tra", icon: "…", tone: "checking" };
    case "active":
      return { label: "Hợp lệ", icon: "✓", tone: "connected" };
    case "missing":
      return { label: "Chưa có phiên", icon: "✕", tone: "disconnected" };
    case "unknown":
      return { label: "Không xác định", icon: "?", tone: "checking" };
  }
}

export const MISSING_SESSION_TEXT =
  "Trình duyệt này chưa có phiên làm việc nên mọi thao tác ghi sẽ bị từ chối. " +
  "Hãy mở Agent OS bằng liên kết khởi động dùng một lần do start.sh/start.bat in ra. " +
  "Nếu trình duyệt không tự mở hoặc liên kết đã bị dùng, dừng rồi chạy lại với biến môi trường " +
  "AGENT_OS_NO_BROWSER=1 (hoặc tham số --no-browser) để lấy liên kết mới.";

/** Asks the backend whether this browser holds a valid session. Network trouble is `unknown`, not `missing`. */
export async function checkSession(client: ApiClient, signal?: AbortSignal): Promise<SessionState> {
  const result = await client.get("/api/session", sessionInfoSchema, signal === undefined ? {} : { signal });
  if (result.ok) return { kind: "active" };
  return result.error.kind === "session_required" ? { kind: "missing" } : { kind: "unknown" };
}
