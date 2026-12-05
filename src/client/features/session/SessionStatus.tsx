import { Alert } from "antd";
import { StatusTag, type StatusTone } from "../../ui/StatusTag.js";
import { describeSession, MISSING_SESSION_TEXT, type SessionState } from "./sessionState.js";

const TONE: Record<SessionState["kind"], StatusTone> = {
  checking: "processing",
  active: "success",
  missing: "error",
  unknown: "warning",
};

export function SessionBadge({ state }: { state: SessionState }) {
  return <StatusTag live prefix="Phiên" label={describeSession(state).label} tone={TONE[state.kind]} />;
}

export function SessionBanner({ state }: { state: SessionState }) {
  if (state.kind !== "missing") return null;
  return (
    <Alert
      className="app-session-alert"
      type="error"
      showIcon
      role="alert"
      title="Chưa có phiên làm việc"
      description={MISSING_SESSION_TEXT}
    />
  );
}
