import { describeStreamStatus, type StreamStatus } from "./streamStatus.js";

/** Header line "Luồng sự kiện: …": text label plus a shape cue (UI-004). */
export function EventStreamBadge({ status }: { status: StreamStatus }) {
  const view = describeStreamStatus(status);
  return (
    <span role="status" className={`status status--${view.tone}`}>
      <span className="status__icon" aria-hidden="true">{view.icon}</span>
      <span>Luồng sự kiện: {view.label}</span>
    </span>
  );
}
