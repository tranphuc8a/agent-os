import { StatusTag, type StatusTone } from "../../ui/StatusTag.js";
import {
  describeConnection,
  FAILURE_TEXT,
  lastSuccessAt,
  type ConnectionState,
  type StatusView,
} from "./connectionState.js";

const TONE: Record<StatusView["tone"], StatusTone> = {
  checking: "processing",
  connected: "success",
  disconnected: "error",
};

const timeFormat = new Intl.DateTimeFormat("vi-VN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function formatTime(timestamp: number): string {
  return timeFormat.format(new Date(timestamp));
}

/** Text + icon status tag. Only the label sits in the live region so the 5 s clock does not chatter. */
export function ConnectionBadge({ state }: { state: ConnectionState }) {
  const view = describeConnection(state);
  return <StatusTag live prefix="Backend" label={view.label} tone={TONE[view.tone]} />;
}

export function LastCheckText({ state }: { state: ConnectionState }) {
  const at = lastSuccessAt(state);
  return (
    <span className="status-time">
      {at === null
        ? "Chưa có lần kiểm tra thành công"
        : `Kiểm tra thành công lúc ${formatTime(at)}`}
    </span>
  );
}

export function ConnectionDetail({ state }: { state: ConnectionState }) {
  if (state.kind === "checking") return <>Đang gửi yêu cầu kiểm tra tới backend.</>;
  if (state.kind === "connected") return <>Backend phản hồi hợp lệ tại /api/health.</>;
  return <>{FAILURE_TEXT[state.reason]} Giao diện sẽ tự thử lại mỗi 5 giây.</>;
}
