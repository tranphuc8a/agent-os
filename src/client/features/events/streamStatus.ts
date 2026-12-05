export type StreamStatus =
  | "connecting"
  | "open"
  | "reconnecting"
  | "needs-resync"
  | "unauthorized";

/** Things that can happen to the stream. Pure input of `nextStreamStatus`. */
export type StreamSignal =
  /** EventSource fired `open`. */
  | "open"
  /** A domain message arrived (proves the stream is live). */
  | "message"
  /** EventSource fired `error` (browser may be retrying by itself). */
  | "error"
  /** Server sent `resync`, or a message could not be understood. */
  | "resync"
  /** A fresh EventSource is about to be opened after a catch-up. */
  | "reopening"
  /** `/api/session` or an API call answered 401. */
  | "session-expired";

export const INITIAL_STREAM_STATUS: StreamStatus = "connecting";

/** Pure transition table. `unauthorized` is terminal: only a page reload (new session) leaves it. */
export function nextStreamStatus(previous: StreamStatus, signal: StreamSignal): StreamStatus {
  if (previous === "unauthorized" || signal === "session-expired") return "unauthorized";
  switch (signal) {
    case "resync":
      return "needs-resync";
    case "reopening":
      return "connecting";
    case "open":
    case "message":
      // A stale message must not hide a pending resync.
      return previous === "needs-resync" ? previous : "open";
    case "error":
      return previous === "needs-resync" ? previous : "reconnecting";
  }
}

export type StreamStatusView = {
  /** Visible text (UI-004: never colour-only). */
  label: "Đang kết nối" | "Đã kết nối" | "Đang kết nối lại" | "Cần đồng bộ lại" | "Phiên hết hạn";
  icon: "…" | "✓" | "↻" | "!" | "✕";
  /** Reuses the existing status tones. */
  tone: "checking" | "connected" | "disconnected";
};

export function describeStreamStatus(status: StreamStatus): StreamStatusView {
  switch (status) {
    case "connecting":
      return { label: "Đang kết nối", icon: "…", tone: "checking" };
    case "open":
      return { label: "Đã kết nối", icon: "✓", tone: "connected" };
    case "reconnecting":
      return { label: "Đang kết nối lại", icon: "↻", tone: "checking" };
    case "needs-resync":
      return { label: "Cần đồng bộ lại", icon: "!", tone: "disconnected" };
    case "unauthorized":
      return { label: "Phiên hết hạn", icon: "✕", tone: "disconnected" };
  }
}
