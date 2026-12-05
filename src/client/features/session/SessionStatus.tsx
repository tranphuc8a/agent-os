import { describeSession, MISSING_SESSION_TEXT, type SessionState } from "./sessionState.js";

export function SessionBadge({ state }: { state: SessionState }) {
  const view = describeSession(state);
  return (
    <span role="status" className={`status status--${view.tone}`}>
      <span className="status__icon" aria-hidden="true">{view.icon}</span>
      <span>Phiên: {view.label}</span>
    </span>
  );
}

export function SessionBanner({ state }: { state: SessionState }) {
  if (state.kind !== "missing") return null;
  return <p className="result result--error session-banner" role="alert">{MISSING_SESSION_TEXT}</p>;
}
