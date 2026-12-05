import { StatusTag, type StatusTone } from "../../ui/StatusTag.js";
import { describeStreamStatus, type StreamStatus } from "./streamStatus.js";

const TONE: Record<StreamStatus, StatusTone> = {
  connecting: "processing",
  open: "success",
  reconnecting: "processing",
  "needs-resync": "warning",
  unauthorized: "error",
};

/** Header tag "Luồng sự kiện: …": text label plus an icon cue (UI-004). */
export function EventStreamBadge({ status }: { status: StreamStatus }) {
  return <StatusTag live prefix="Luồng sự kiện" label={describeStreamStatus(status).label} tone={TONE[status]} />;
}
