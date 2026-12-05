import type { AgentLifecycle } from "../../../shared/contracts/index.js";
import { StatusTag } from "../../ui/StatusTag.js";
import { describeLifecycle, LIFECYCLE_TONES } from "./agentsView.js";

export function LifecycleBadge({ lifecycle }: { lifecycle: AgentLifecycle }) {
  return <StatusTag label={describeLifecycle(lifecycle).label} tone={LIFECYCLE_TONES[lifecycle]} />;
}
