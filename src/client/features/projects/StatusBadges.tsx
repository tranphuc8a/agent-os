import type { ProjectLifecycle, WorkspaceAccessibility } from "../../../shared/contracts/index.js";
import { describeAccessibility, describeLifecycle, toneClass } from "./projectModel.js";

export function AccessibilityBadge({ value }: { value: WorkspaceAccessibility }) {
  const view = describeAccessibility(value);
  return (
    <span className={`status ${toneClass(view.tone)}`}>
      <span className="status__icon" aria-hidden="true">{view.icon}</span>
      <span>{view.label}</span>
    </span>
  );
}

export function LifecycleBadge({ value }: { value: ProjectLifecycle }) {
  const view = describeLifecycle(value);
  return (
    <span className={`status ${toneClass(view.tone)}`}>
      <span className="status__icon" aria-hidden="true">{view.icon}</span>
      <span>{view.label}</span>
    </span>
  );
}
