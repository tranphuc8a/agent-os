import type {
  CriterionLifecycle,
  DependencyLifecycle,
  EvidenceRef,
  TaskLifecycle,
} from "../../../shared/contracts/index.js";
import { StatusTag, type StatusTone } from "../../ui/StatusTag.js";
import {
  describeCriterion,
  describeDependencyLifecycle,
  describeEvidence,
  describeTaskLifecycle,
  type StatusView,
  type Tone,
} from "./tasksView.js";

const TONES: Readonly<Record<Tone, StatusTone>> = {
  ok: "success",
  bad: "error",
  wait: "neutral",
  todo: "warning",
};

/** A status as Vietnamese text plus icon and colour from StatusTag; colour is only a reinforcement. */
export function Badge({ view, tone }: { view: StatusView; tone?: StatusTone }) {
  return <StatusTag label={view.label} tone={tone ?? TONES[view.tone]} />;
}

export const TaskStatusBadge = ({ lifecycle }: { lifecycle: TaskLifecycle }) => (
  <Badge view={describeTaskLifecycle(lifecycle)} {...(lifecycle === "running" ? { tone: "processing" as const } : {})} />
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
