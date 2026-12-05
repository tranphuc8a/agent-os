import { apiResultSchema, healthSchema } from "../../../shared/contracts/index.js";

/** Why a health check did not confirm the backend. Never carries raw parser output. */
export type FailureReason =
  | "network"
  | "timeout"
  | "http_error"
  | "invalid_response"
  | "backend_error";

export type ConnectionState =
  | { kind: "checking" }
  | { kind: "connected"; lastSuccessAt: number }
  | { kind: "disconnected"; lastSuccessAt: number | null; reason: FailureReason };

export type CheckOutcome =
  | { ok: true; at: number }
  | { ok: false; reason: FailureReason };

export const INITIAL_CONNECTION_STATE: ConnectionState = { kind: "checking" };

/** Pure state transition: a successful check connects, a failed one disconnects but keeps the last success time. */
export function nextConnectionState(
  previous: ConnectionState,
  outcome: CheckOutcome,
): ConnectionState {
  if (outcome.ok) return { kind: "connected", lastSuccessAt: outcome.at };
  const lastSuccessAt = previous.kind === "checking" ? null : previous.lastSuccessAt;
  return { kind: "disconnected", lastSuccessAt, reason: outcome.reason };
}

const healthResult = apiResultSchema(healthSchema);

/** Pure classification of a /api/health reply. Unknown or malformed bodies become `invalid_response`. */
export function classifyHealthReply(
  httpOk: boolean,
  body: unknown,
  at: number,
): CheckOutcome {
  const parsed = healthResult.safeParse(body);
  if (!parsed.success) {
    return { ok: false, reason: httpOk ? "invalid_response" : "http_error" };
  }
  if (!parsed.data.ok) return { ok: false, reason: "backend_error" };
  if (!httpOk) return { ok: false, reason: "http_error" };
  return { ok: true, at };
}

export const FAILURE_TEXT: Record<FailureReason, string> = {
  network: "Không kết nối được tới backend.",
  timeout: "Backend không phản hồi kịp thời gian.",
  http_error: "Backend trả về mã lỗi HTTP.",
  invalid_response: "Backend trả về dữ liệu không đúng định dạng mong đợi.",
  backend_error: "Backend báo lỗi khi kiểm tra sức khỏe.",
};

export type StatusView = {
  /** Visible text label required by UI-004 (never colour-only). */
  label: "Đang kiểm tra" | "Đã kết nối" | "Mất kết nối";
  /** Non-colour shape cue shown next to the label (decorative, aria-hidden). */
  icon: "…" | "✓" | "✕";
  tone: "checking" | "connected" | "disconnected";
};

export function describeConnection(state: ConnectionState): StatusView {
  switch (state.kind) {
    case "checking":
      return { label: "Đang kiểm tra", icon: "…", tone: "checking" };
    case "connected":
      return { label: "Đã kết nối", icon: "✓", tone: "connected" };
    case "disconnected":
      return { label: "Mất kết nối", icon: "✕", tone: "disconnected" };
  }
}

export function lastSuccessAt(state: ConnectionState): number | null {
  return state.kind === "checking" ? null : state.lastSuccessAt;
}
