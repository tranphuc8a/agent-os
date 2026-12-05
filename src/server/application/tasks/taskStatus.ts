import { randomUUID } from "node:crypto";
import {
  TASK_ERROR_CODES,
  TASK_EVENT_TYPES,
  type Task,
  type TaskDetail,
  type TaskLifecycle,
  type TaskStatusSource,
} from "../../../shared/contracts/index.js";
import { checkCompletion } from "../../domain/tasks/acceptance.js";
import {
  BROWSER_RESERVED_TARGETS,
  canTransitionTask,
  isTerminalTask,
  needsSatisfiedPrerequisites,
} from "../../domain/tasks/taskRules.js";
import { nextUpdatedAt } from "../../domain/projects/search.js";
import {
  findTask,
  insertStatusRecord,
  listCriteria,
  listDependentRows,
  saveTask,
} from "../../infrastructure/sqlite/taskRepository.js";
import { buildTaskDetail, prerequisiteVerdict } from "./taskViews.js";
import { appendTaskEvent, taskFailure, type TaskEventContext, type TaskOutcome } from "./taskSupport.js";
import { searchTextOf } from "./taskText.js";
import type { Tx } from "../unitOfWork.js";

export type StatusChangeRequest = {
  taskId: string;
  to: TaskLifecycle;
  source: TaskStatusSource;
  expectedUpdatedAt?: string | undefined;
  reason?: string | undefined;
  /** Canonical references owned by MOD-02/05/07; stored with the transition (TK-007). */
  agentId?: string | undefined;
  runId?: string | undefined;
  sessionId?: string | undefined;
  relatedTaskId?: string | undefined;
};

/** Writes one transition: task row, TaskStatusChanged event and the append-only history row. */
export function applyTransition(tx: Tx, ctx: TaskEventContext, task: Task, request: StatusChangeRequest): Task {
  const updated: Task = {
    ...task,
    lifecycle: request.to,
    updatedAt: nextUpdatedAt(task.updatedAt, ctx.now()),
  };
  saveTask(tx.db, updated, searchTextOf(updated.title, updated.description));
  const event = appendTaskEvent(tx, ctx, task.taskId, TASK_EVENT_TYPES.statusChanged, {
    taskId: task.taskId,
    projectId: task.projectId,
    from: task.lifecycle,
    to: request.to,
    source: request.source,
    ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
    ...(request.runId === undefined ? {} : { runId: request.runId }),
    ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
    ...(request.relatedTaskId === undefined ? {} : { relatedTaskId: request.relatedTaskId }),
  });
  insertStatusRecord(tx.db, {
    historyId: randomUUID(),
    taskId: task.taskId,
    from: task.lifecycle,
    to: request.to,
    occurredAt: event.occurredAt,
    source: request.source,
    eventId: event.eventId,
    correlationId: ctx.correlationId,
    ...(request.reason === undefined ? {} : { reason: request.reason }),
    ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
    ...(request.runId === undefined ? {} : { runId: request.runId }),
    ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
    ...(request.relatedTaskId === undefined ? {} : { relatedTaskId: request.relatedTaskId }),
  });
  return updated;
}

/**
 * Re-evaluates the dependents of `predecessorTaskId` after its state changed (TK-008): a `blocked`
 * dependent whose prerequisites are now ALL satisfied becomes `pending`; a `pending` one with an
 * open prerequisite becomes `blocked`. Running/waiting dependents are never mutated silently.
 */
export function reevaluateDependents(tx: Tx, ctx: TaskEventContext, predecessorTaskId: string): void {
  for (const row of listDependentRows(tx.db, predecessorTaskId)) {
    const successor = findTask(tx.db, row.successorTaskId);
    if (successor === undefined || isTerminalTask(successor.lifecycle)) continue;
    const verdict = prerequisiteVerdict(tx.db, successor.taskId);
    if (verdict.ok && successor.lifecycle === "blocked") {
      applyTransition(tx, ctx, successor, {
        taskId: successor.taskId,
        to: "pending",
        source: "dependency",
        relatedTaskId: predecessorTaskId,
      });
    } else if (!verdict.ok && successor.lifecycle === "pending") {
      applyTransition(tx, ctx, successor, {
        taskId: successor.taskId,
        to: "blocked",
        source: "dependency",
        relatedTaskId: predecessorTaskId,
      });
    }
  }
}

export type StatusPolicy = {
  /** True for requests that come from the browser: `failed` and `blocked` are reserved for their owners. */
  fromBrowser: boolean;
};

/**
 * The one use case that changes a task's lifecycle. Order of checks: existence, terminal
 * immutability, optimistic concurrency, browser-reserved targets, shared transition map,
 * prerequisite gate, acceptance (completion) gate. `completed` is only ever reached when every
 * required criterion is `verified` in the database; nothing the caller sends can stand in for that.
 * MOD-07 (execution/recovery sources) calls this directly inside its own unit of work.
 */
export function changeTaskStatus(
  tx: Tx,
  ctx: TaskEventContext,
  request: StatusChangeRequest,
  policy: StatusPolicy,
): TaskOutcome<TaskDetail> {
  const task = findTask(tx.db, request.taskId);
  if (task === undefined) return taskFailure(TASK_ERROR_CODES.notFound, "Task not found", request.taskId);
  if (isTerminalTask(task.lifecycle)) {
    return taskFailure(
      TASK_ERROR_CODES.terminalImmutable,
      `The task is ${task.lifecycle}; terminal states never change (retry creates a new attempt in MOD-07)`,
      task.taskId,
    );
  }
  if (request.expectedUpdatedAt !== undefined && request.expectedUpdatedAt !== task.updatedAt) {
    return taskFailure(
      TASK_ERROR_CODES.updateConflict,
      "The task changed since it was read; reload it and retry",
      task.taskId,
    );
  }
  if (policy.fromBrowser && BROWSER_RESERVED_TARGETS.includes(request.to)) {
    return taskFailure(
      TASK_ERROR_CODES.invalidTransition,
      `"${request.to}" is set by execution or dependency evaluation, not by the user`,
      task.taskId,
    );
  }
  if (needsSatisfiedPrerequisites(task.lifecycle, request.to)) {
    const verdict = prerequisiteVerdict(tx.db, task.taskId);
    if (!verdict.ok) {
      return taskFailure(
        verdict.kind === "failed"
          ? TASK_ERROR_CODES.prerequisiteFailed
          : TASK_ERROR_CODES.prerequisiteUnsatisfied,
        `The task stays blocked until every prerequisite is satisfied: ${verdict.reasons.join("; ")}`,
        task.taskId,
      );
    }
  }
  if (!canTransitionTask(task.lifecycle, request.to)) {
    return taskFailure(
      TASK_ERROR_CODES.invalidTransition,
      `A ${task.lifecycle} task cannot become ${request.to}`,
      task.taskId,
    );
  }
  if (request.to === "completed") {
    const completion = checkCompletion(listCriteria(tx.db, task.taskId));
    if (!completion.ok) {
      return taskFailure(
        completion.kind === "unavailable"
          ? TASK_ERROR_CODES.acceptanceUnavailable
          : TASK_ERROR_CODES.acceptanceMissing,
        completion.message,
        task.taskId,
      );
    }
  }
  applyTransition(tx, ctx, task, request);
  if (isTerminalTask(request.to)) reevaluateDependents(tx, ctx, task.taskId);
  const detail = buildTaskDetail(tx.db, task.taskId);
  if (detail === undefined) throw new Error("task vanished inside its own transaction");
  return { ok: true, data: detail };
}
