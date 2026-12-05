import type { PingOutcome } from "../../api/systemApi.js";

export type PingMessage = { tone: "ok" | "error"; text: string };

export const REPLAY_TEXT = "Kết quả được phát lại, không ghi sự kiện mới";

/** Pure mapping from a ping outcome to the text shown in the diagnostics card (no invented data). */
export function describePing(outcome: PingOutcome): PingMessage {
  const { result } = outcome;
  if (!result.ok) {
    const code = result.error.code === undefined ? "" : ` (mã lỗi ${result.error.code})`;
    const retry = result.error.kind === "network" ? " Kết quả chưa xác định; có thể gửi lại cùng mã lệnh." : "";
    return { tone: "error", text: `${result.error.message}${code}.${retry}` };
  }
  const { seq, eventId } = result.data;
  if (result.replayed === true) return { tone: "ok", text: `${REPLAY_TEXT} (sự kiện #${seq}).` };
  return { tone: "ok", text: `Đã ghi sự kiện #${seq}, mã ${eventId.slice(0, 8)}` };
}
