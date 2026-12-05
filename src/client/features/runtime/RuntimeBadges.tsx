import type { CapabilityState, RuntimeLifecycle } from "../../../shared/contracts/index.js";
import { StatusTag, type StatusTone } from "../../ui/StatusTag.js";
import { describeCapability, describeLifecycle, type Tone } from "./runtimeView.js";

const LIFECYCLE_TONES: Readonly<Record<Tone, StatusTone>> = {
  ok: "success",
  bad: "error",
  todo: "warning",
  wait: "neutral",
};

const CAPABILITY_TONES: Readonly<Record<CapabilityState, StatusTone>> = {
  supported: "success",
  unsupported: "error",
  unknown: "neutral",
};

export function RuntimeLifecycleBadge({ lifecycle }: { lifecycle: RuntimeLifecycle }) {
  const view = describeLifecycle(lifecycle);
  return <StatusTag label={view.label} tone={LIFECYCLE_TONES[view.tone]} />;
}

/** `unknown` is neutral and worded "Chưa xác minh": it is never styled or worded like support. */
export function CapabilityBadge({ state }: { state: CapabilityState }) {
  return <StatusTag label={describeCapability(state).label} tone={CAPABILITY_TONES[state]} />;
}
