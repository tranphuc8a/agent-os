import type { CapabilityState, RuntimeLifecycle } from "../../../shared/contracts/index.js";
import { describeCapability, describeLifecycle } from "./runtimeView.js";
import "./runtime.css";

export function RuntimeLifecycleBadge({ lifecycle }: { lifecycle: RuntimeLifecycle }) {
  const view = describeLifecycle(lifecycle);
  return (
    <span className={`runtime-badge runtime-badge--${view.tone}`}>
      <span aria-hidden="true">{view.icon}</span>
      <span>{view.label}</span>
    </span>
  );
}

export function CapabilityBadge({ state }: { state: CapabilityState }) {
  const view = describeCapability(state);
  return (
    <span className={`runtime-badge runtime-cap--${view.tone}`}>
      <span aria-hidden="true">{view.icon}</span>
      <span>{view.label}</span>
    </span>
  );
}
