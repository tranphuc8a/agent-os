import type {
  CriterionLifecycle,
  DependencyLifecycle,
  EvidenceRef,
  TaskLifecycle,
} from "../../../shared/contracts/index.js";
import {
  describeCriterion,
  describeDependencyLifecycle,
  describeEvidence,
  describeTaskLifecycle,
  type StatusView,
} from "./tasksView.js";
import "./tasks.css";

/** A status as icon shape plus Vietnamese text; colour is only a reinforcement. */
export function Badge({ view }: { view: StatusView }) {
  return (
    <span className={`task-badge task-badge--${view.tone}`}>
      <span aria-hidden="true">{view.icon}</span>
      <span>{view.label}</span>
    </span>
  );
}

export const TaskStatusBadge = ({ lifecycle }: { lifecycle: TaskLifecycle }) => (
  <Badge view={describeTaskLifecycle(lifecycle)} />
);

export const DependencyBadge = ({ lifecycle }: { lifecycle: DependencyLifecycle }) => (
  <Badge view={describeDependencyLifecycle(lifecycle)} />
);

export const CriterionBadge = ({ lifecycle }: { lifecycle: CriterionLifecycle }) => (
  <Badge view={describeCriterion(lifecycle)} />
);

export function EvidenceBadge({ evidence }: { evidence: EvidenceRef }) {
  const view = describeEvidence(evidence);
  return <Badge view={{ label: view.label, icon: view.icon, tone: view.tone }} />;
}
