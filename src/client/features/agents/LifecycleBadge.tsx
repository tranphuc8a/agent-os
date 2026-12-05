import type { AgentLifecycle } from "../../../shared/contracts/index.js";
import { describeLifecycle } from "./agentsView.js";
import "./agents.css";

export function LifecycleBadge({ lifecycle }: { lifecycle: AgentLifecycle }) {
  const view = describeLifecycle(lifecycle);
  return (
    <span className={`agent-badge agent-badge--${view.tone}`}>
      <span aria-hidden="true">{view.icon}</span>
      <span>{view.label}</span>
    </span>
  );
}
