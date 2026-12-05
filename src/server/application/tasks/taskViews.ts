import type {
  AcceptanceCriterion,
  Dependency,
  Task,
  TaskDetail,
  TaskList,
  TaskView,
} from "../../../shared/contracts/index.js";
import { evaluateDependency, judgePrerequisites } from "../../domain/tasks/dependencyEvaluation.js";
import { isTerminalTask } from "../../domain/tasks/taskRules.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  findTask,
  findTransitionInto,
  listCriteria,
  listCriteriaOfTasks,
  listDependencyRows,
  listDependentRows,
  listPrerequisiteRows,
  listStatusHistory,
  listTasks,
  type DependencyRow,
  type TaskFilter,
} from "../../infrastructure/sqlite/taskRepository.js";

/** Evaluates dependency edges against the predecessors' committed state (never stored, always fresh). */
export function buildDependencies(db: Db, rows: readonly DependencyRow[]): Dependency[] {
  const tasks = new Map<string, Task | undefined>();
  const taskOf = (taskId: string): Task | undefined => {
    if (!tasks.has(taskId)) tasks.set(taskId, findTask(db, taskId));
    return tasks.get(taskId);
  };
  return rows.map((row) => {
    const predecessor = taskOf(row.predecessorTaskId);
    if (predecessor === undefined) throw new Error(`dependency ${row.dependencyId} has no predecessor`);
    const transition = isTerminalTask(predecessor.lifecycle)
      ? findTransitionInto(db, predecessor.taskId, predecessor.lifecycle)
      : undefined;
    const evaluation = evaluateDependency({
      taskId: predecessor.taskId,
      title: predecessor.title,
      lifecycle: predecessor.lifecycle,
      ...(transition === undefined
        ? {}
        : { terminalTransition: { eventId: transition.eventId, occurredAt: transition.occurredAt } }),
    });
    const dependency: Dependency = {
      dependencyId: row.dependencyId,
      projectId: row.projectId,
      predecessorTaskId: row.predecessorTaskId,
      successorTaskId: row.successorTaskId,
      lifecycle: evaluation.lifecycle,
      evidence: evaluation.evidence,
      predecessorTitle: predecessor.title,
      predecessorLifecycle: predecessor.lifecycle,
      createdAt: row.createdAt,
      updatedAt: transition !== undefined && transition.occurredAt > row.createdAt ? transition.occurredAt : row.createdAt,
    };
    if (evaluation.reason !== undefined) dependency.reason = evaluation.reason;
    return dependency;
  });
}

export function prerequisitesOf(db: Db, taskId: string): Dependency[] {
  return buildDependencies(db, listPrerequisiteRows(db, taskId));
}

/** Verdict used by the dispatch gate and by status transitions. */
export function prerequisiteVerdict(db: Db, taskId: string) {
  return judgePrerequisites(
    prerequisitesOf(db, taskId).map((dependency) => ({
      evaluation: {
        lifecycle: dependency.lifecycle,
        evidence: dependency.evidence,
        ...(dependency.reason === undefined ? {} : { reason: dependency.reason }),
      },
    })),
  );
}

const isDispatchEligible = (task: Task, prerequisites: readonly Dependency[]): boolean =>
  task.lifecycle === "pending" && prerequisites.every((dependency) => dependency.lifecycle === "satisfied");

export function toTaskView(task: Task, prerequisites: readonly Dependency[]): TaskView {
  return { ...task, dispatchEligible: isDispatchEligible(task, prerequisites) };
}

/** Full read of one task; undefined when it does not exist. */
export function buildTaskDetail(db: Db, taskId: string): TaskDetail | undefined {
  const task = findTask(db, taskId);
  if (task === undefined) return undefined;
  const prerequisites = prerequisitesOf(db, taskId);
  return {
    task: toTaskView(task, prerequisites),
    acceptanceCriteria: listCriteria(db, taskId),
    prerequisites,
    dependents: buildDependencies(db, listDependentRows(db, taskId)),
    history: listStatusHistory(db, taskId),
  };
}

/** Tasks of ONE project plus the criteria and dependencies a table/graph needs, in one read. */
export function buildTaskList(db: Db, filter: TaskFilter): TaskList {
  const tasks = listTasks(db, filter);
  const ids = new Set(tasks.map((task) => task.taskId));
  const dependencies = buildDependencies(db, listDependencyRows(db, filter.projectId));
  const criteria: AcceptanceCriterion[] = listCriteriaOfTasks(db, [...ids]);
  return {
    tasks: tasks.map((task) =>
      toTaskView(
        task,
        dependencies.filter((dependency) => dependency.successorTaskId === task.taskId),
      ),
    ),
    acceptanceCriteria: criteria,
    dependencies: dependencies.filter(
      (dependency) => ids.has(dependency.successorTaskId) || ids.has(dependency.predecessorTaskId),
    ),
  };
}
