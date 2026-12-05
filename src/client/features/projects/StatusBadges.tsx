import type { ProjectLifecycle, WorkspaceAccessibility } from "../../../shared/contracts/index.js";
import { StatusTag } from "../../ui/StatusTag.js";
import { describeAccessibility, describeLifecycle, toStatusTone } from "./projectModel.js";

export function AccessibilityBadge({ value }: { value: WorkspaceAccessibility }) {
  const view = describeAccessibility(value);
  return <StatusTag label={view.label} tone={toStatusTone(view.tone)} />;
}

export function LifecycleBadge({ value }: { value: ProjectLifecycle }) {
  const view = describeLifecycle(value);
  return <StatusTag label={view.label} tone={toStatusTone(view.tone)} />;
}
