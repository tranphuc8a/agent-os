import {
  TASK_TERMINAL_LIFECYCLES,
  type CriterionLifecycle,
  type TaskLifecycle,
} from "../../../shared/contracts/index.js";

/** contracts.md "Shared lifecycle state and transition map" for Task. */
const TASK_TRANSITIONS: Readonly<Record<TaskLifecycle, readonly TaskLifecycle[]>> = {
  pending: ["blocked", "running", "waiting", "cancelled"],
  blocked: ["pending", "waiting", "cancelled"],
  running: ["waiting", "failed", "completed", "cancelled"],
  waiting: ["running", "blocked", "failed", "cancelled"],
  failed: [],
  completed: [],
  cancelled: [],
};

const CRITERION_TRANSITIONS: Readonly<Record<CriterionLifecycle, readonly CriterionLifecycle[]>> = {
  pending: ["verified", "failed", "unavailable"],
  verified: [],
  failed: [],
  unavailable: [],
};

export function isTerminalTask(lifecycle: TaskLifecycle): boolean {
  return TASK_TERMINAL_LIFECYCLES.includes(lifecycle);
}

export function canTransitionTask(from: TaskLifecycle, to: TaskLifecycle): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export function canTransitionCriterion(from: CriterionLifecycle, to: CriterionLifecycle): boolean {
  return CRITERION_TRANSITIONS[from].includes(to);
}

/**
 * Targets that only an owner of the fact may set: `failed` is a definitive failure of the task's
 * own execution and `blocked` is derived from prerequisites. The browser may not request them.
 */
export const BROWSER_RESERVED_TARGETS: readonly TaskLifecycle[] = ["failed", "blocked"];

/**
 * Entering running/pending/completed needs every prerequisite satisfied (prerequisites in error
 * prevent dispatch). `running -> waiting` does not: a dependency added after the start never
 * silently mutates an active run (design §6).
 */
export function needsSatisfiedPrerequisites(from: TaskLifecycle, to: TaskLifecycle): boolean {
  if (to === "waiting") return from !== "running";
  return to === "running" || to === "completed" || to === "pending";
}

export function isActiveTask(lifecycle: TaskLifecycle): boolean {
  return lifecycle === "running" || lifecycle === "waiting";
}
