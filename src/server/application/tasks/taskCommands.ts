import { randomUUID } from "node:crypto";
import {
  addDependencyInputSchema,
  acceptanceEvidenceInputSchema,
  BROWSER_EVIDENCE_SOURCE,
  createTaskInputSchema,
  setTaskStatusInputSchema,
  TASK_ADD_ACCEPTANCE_EVIDENCE,
  TASK_ADD_DEPENDENCY,
  TASK_CREATE,
  TASK_ERROR_CODES,
  TASK_EVENT_TYPES,
  TASK_EVIDENCE_MAX_PER_CRITERION,
  TASK_SET_STATUS,
  TASK_UPDATE,
  updateTaskInputSchema,
  type AcceptanceCriterion,
  type AddDependencyData,
  type AddEvidenceData,
  type EvidenceRef,
  type Task,
  type TaskDetail,
} from "../../../shared/contracts/index.js";
import { findCycleThroughNewEdge } from "../../domain/tasks/dag.js";
import { isActiveTask, isTerminalTask } from "../../domain/tasks/taskRules.js";
import { nextUpdatedAt } from "../../domain/projects/search.js";
import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import {
  findDependencyByPair,
  findTask,
  insertCriterion,
  insertDependency,
  insertStatusRecord,
  insertTask,
  listCriteria,
  listDependencyRows,
  saveCriterion,
  saveTask,
} from "../../infrastructure/sqlite/taskRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { applyTransition, changeTaskStatus } from "./taskStatus.js";
import { appendTaskEvent, taskFailure } from "./taskSupport.js";
import { searchTextOf } from "./taskText.js";
import { buildDependencies, buildTaskDetail, prerequisiteVerdict } from "./taskViews.js";

const notFound = (taskId: string) => taskFailure(TASK_ERROR_CODES.notFound, "Task not found", taskId);

const MAX_TITLE_IN_MESSAGE = 60;
const shortTitle = (title: string) =>
  title.length > MAX_TITLE_IN_MESSAGE ? `${title.slice(0, MAX_TITLE_IN_MESSAGE)}...` : title;

function requireDetail(db: Db, taskId: string): TaskDetail {
  const detail = buildTaskDetail(db, taskId);
  if (detail === undefined) throw new Error("task vanished inside its own transaction");
  return detail;
}

/** Each referenced agent must exist and not be deleted (disabled/draft agents may still be assigned). */
function checkAgents(db: Db, role: string, agentIds: readonly string[]) {
  for (const agentId of agentIds) {
    const agent = findAgent(db, agentId);
    if (agent === undefined) {
      return taskFailure(TASK_ERROR_CODES.ownerInvalid, `The ${role} agent does not exist`, agentId);
    }
    if (agent.lifecycle === "deleted") {
      return taskFailure(TASK_ERROR_CODES.ownerInvalid, `The ${role} agent was deleted`, agentId);
    }
  }
  return undefined;
}

export const createTaskCommand = defineCommand({
  name: TASK_CREATE,
  payloadSchema: createTaskInputSchema,
  handler: (tx, input, ctx): CommandOutcome<TaskDetail> => {
    const project = getProject(tx.db, input.projectId);
    if (project === undefined) {
      return taskFailure(TASK_ERROR_CODES.projectInvalid, "The project does not exist", input.projectId);
    }
    if (project.lifecycle === "archived") {
      return taskFailure(TASK_ERROR_CODES.projectInvalid, "The project is archived", input.projectId);
    }
    const contributors = input.contributorAgentIds ?? [];
    const reviewers = input.reviewerAgentIds ?? [];
    const problem =
      checkAgents(tx.db, "owner", input.ownerAgentId === undefined ? [] : [input.ownerAgentId]) ??
      checkAgents(tx.db, "contributor", contributors) ??
      checkAgents(tx.db, "reviewer", reviewers);
    if (problem !== undefined) return problem;

    const now = ctx.now();
    const task: Task = {
      taskId: randomUUID(),
      projectId: input.projectId,
      title: input.title,
      priority: input.priority,
      lifecycle: "pending",
      contributorAgentIds: contributors,
      reviewerAgentIds: reviewers,
      sessionIds: [],
      runIds: [],
      createdAt: now,
      updatedAt: now,
    };
    if (input.description !== undefined && input.description !== "") task.description = input.description;
    if (input.ownerAgentId !== undefined) task.ownerAgentId = input.ownerAgentId;
    insertTask(tx.db, task, searchTextOf(task.title, task.description));
    const criteria = input.acceptanceCriteria ?? [];
    criteria.forEach((criterion, position) => {
      insertCriterion(
        tx.db,
        {
          acceptanceCriterionId: randomUUID(),
          taskId: task.taskId,
          description: criterion.description,
          required: criterion.required,
          lifecycle: "pending",
          evidence: [],
        },
        position,
        now,
      );
    });
    const event = appendTaskEvent(tx, ctx, task.taskId, TASK_EVENT_TYPES.created, {
      taskId: task.taskId,
      projectId: task.projectId,
      title: task.title,
      priority: task.priority,
      lifecycle: task.lifecycle,
      criteriaCount: criteria.length,
    });
    insertStatusRecord(tx.db, {
      historyId: randomUUID(),
      taskId: task.taskId,
      from: null,
      to: "pending",
      occurredAt: event.occurredAt,
      source: "user",
      eventId: event.eventId,
      correlationId: ctx.correlationId,
    });
    return { data: requireDetail(tx.db, task.taskId) };
  },
});

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export const updateTaskCommand = defineCommand({
  name: TASK_UPDATE,
  payloadSchema: updateTaskInputSchema,
  handler: (tx, input, ctx): CommandOutcome<TaskDetail> => {
    const current = findTask(tx.db, input.taskId);
    if (current === undefined) return notFound(input.taskId);
    if (isTerminalTask(current.lifecycle)) {
      return taskFailure(
        TASK_ERROR_CODES.terminalImmutable,
        `The task is ${current.lifecycle}; terminal tasks are not edited`,
        current.taskId,
      );
    }
    if (input.expectedUpdatedAt !== current.updatedAt) {
      return taskFailure(
        TASK_ERROR_CODES.updateConflict,
        "The task changed since it was read; reload it and retry",
        current.taskId,
      );
    }
    const next: Task = { ...current, updatedAt: nextUpdatedAt(current.updatedAt, ctx.now()) };
    const changedFields: string[] = [];
    if (input.title !== undefined && input.title !== current.title) {
      next.title = input.title;
      changedFields.push("title");
    }
    if (input.description !== undefined) {
      const description = input.description === null || input.description === "" ? undefined : input.description;
      if (description !== current.description) {
        if (description === undefined) delete next.description;
        else next.description = description;
        changedFields.push("description");
      }
    }
    if (input.priority !== undefined && input.priority !== current.priority) {
      next.priority = input.priority;
      changedFields.push("priority");
    }
    if (input.ownerAgentId !== undefined) {
      const owner = input.ownerAgentId === null ? undefined : input.ownerAgentId;
      if (owner !== current.ownerAgentId) {
        if (owner === undefined) delete next.ownerAgentId;
        else next.ownerAgentId = owner;
        changedFields.push("ownerAgentId");
      }
    }
    if (input.contributorAgentIds !== undefined && !sameList(input.contributorAgentIds, current.contributorAgentIds)) {
      next.contributorAgentIds = input.contributorAgentIds;
      changedFields.push("contributorAgentIds");
    }
    if (input.reviewerAgentIds !== undefined && !sameList(input.reviewerAgentIds, current.reviewerAgentIds)) {
      next.reviewerAgentIds = input.reviewerAgentIds;
      changedFields.push("reviewerAgentIds");
    }
    if (
      next.ownerAgentId !== undefined &&
      (next.contributorAgentIds.includes(next.ownerAgentId) || next.reviewerAgentIds.includes(next.ownerAgentId))
    ) {
      return taskFailure(
        TASK_ERROR_CODES.rolesInvalid,
        "The owner must not be listed as contributor or reviewer",
        current.taskId,
      );
    }
    const introduced = {
      owner: changedFields.includes("ownerAgentId") && next.ownerAgentId !== undefined ? [next.ownerAgentId] : [],
      contributor: next.contributorAgentIds.filter((id) => !current.contributorAgentIds.includes(id)),
      reviewer: next.reviewerAgentIds.filter((id) => !current.reviewerAgentIds.includes(id)),
    };
    const problem =
      checkAgents(tx.db, "owner", introduced.owner) ??
      checkAgents(tx.db, "contributor", introduced.contributor) ??
      checkAgents(tx.db, "reviewer", introduced.reviewer);
    if (problem !== undefined) return problem;

    saveTask(tx.db, next, searchTextOf(next.title, next.description));
    appendTaskEvent(tx, ctx, next.taskId, TASK_EVENT_TYPES.updated, {
      taskId: next.taskId,
      projectId: next.projectId,
      changedFields,
    });
    return { data: requireDetail(tx.db, next.taskId) };
  },
});

export const setTaskStatusCommand = defineCommand({
  name: TASK_SET_STATUS,
  payloadSchema: setTaskStatusInputSchema,
  handler: (tx, input, ctx): CommandOutcome<TaskDetail> => {
    const outcome = changeTaskStatus(
      tx,
      ctx,
      {
        taskId: input.taskId,
        to: input.status,
        source: "user",
        expectedUpdatedAt: input.expectedUpdatedAt,
        reason: input.reason,
      },
      { fromBrowser: true },
    );
    return outcome.ok ? { data: outcome.data } : outcome;
  },
});

const idsAndTitles = (nodes: readonly { taskId: string; title: string }[]) =>
  nodes.map((node) => `${node.taskId} ("${shortTitle(node.title)}")`);

export const addDependencyCommand = defineCommand({
  name: TASK_ADD_DEPENDENCY,
  payloadSchema: addDependencyInputSchema,
  handler: (tx, input, ctx): CommandOutcome<AddDependencyData> => {
    if (input.predecessorTaskId === input.successorTaskId) {
      return taskFailure(TASK_ERROR_CODES.dependencySelf, "A task cannot depend on itself", input.successorTaskId);
    }
    const predecessor = findTask(tx.db, input.predecessorTaskId);
    if (predecessor === undefined) return notFound(input.predecessorTaskId);
    const successor = findTask(tx.db, input.successorTaskId);
    if (successor === undefined) return notFound(input.successorTaskId);
    if (predecessor.projectId !== successor.projectId) {
      return taskFailure(
        TASK_ERROR_CODES.dependencyCrossProject,
        "Both tasks of a dependency must belong to the same project",
        successor.taskId,
      );
    }
    const project = getProject(tx.db, successor.projectId);
    if (project === undefined || project.lifecycle === "archived") {
      return taskFailure(TASK_ERROR_CODES.projectInvalid, "The project is archived", successor.projectId);
    }
    if (isTerminalTask(successor.lifecycle)) {
      return taskFailure(
        TASK_ERROR_CODES.terminalImmutable,
        `The successor is ${successor.lifecycle}; terminal tasks gain no new prerequisites`,
        successor.taskId,
      );
    }
    if (findDependencyByPair(tx.db, predecessor.taskId, successor.taskId) !== undefined) {
      return taskFailure(TASK_ERROR_CODES.dependencyExists, "This dependency already exists", successor.taskId);
    }
    const cycle = findCycleThroughNewEdge(
      listDependencyRows(tx.db, successor.projectId),
      predecessor.taskId,
      successor.taskId,
    );
    if (cycle !== undefined) {
      const path = idsAndTitles(cycle.map((taskId) => findTask(tx.db, taskId) ?? { taskId, title: "" }));
      return taskFailure(
        TASK_ERROR_CODES.dependencyCycle,
        `This dependency would create a cycle through ${cycle.length} tasks: ${[...path, path[0]].join(" -> ")}`,
        successor.taskId,
      );
    }

    const row = {
      dependencyId: randomUUID(),
      projectId: successor.projectId,
      predecessorTaskId: predecessor.taskId,
      successorTaskId: successor.taskId,
      createdAt: ctx.now(),
    };
    insertDependency(tx.db, row);
    appendTaskEvent(tx, ctx, successor.taskId, TASK_EVENT_TYPES.dependencyAdded, {
      dependencyId: row.dependencyId,
      projectId: row.projectId,
      predecessorTaskId: predecessor.taskId,
      successorTaskId: successor.taskId,
    });
    const open = !prerequisiteVerdict(tx.db, successor.taskId).ok;
    let activeTaskUnchanged = false;
    if (open && successor.lifecycle === "pending") {
      applyTransition(tx, ctx, successor, {
        taskId: successor.taskId,
        to: "blocked",
        source: "dependency",
        relatedTaskId: predecessor.taskId,
      });
    } else if (open && isActiveTask(successor.lifecycle)) {
      activeTaskUnchanged = true;
    }
    const [dependency] = buildDependencies(tx.db, [row]);
    if (dependency === undefined) throw new Error("dependency vanished inside its own transaction");
    return { data: { dependency, successor: requireDetail(tx.db, successor.taskId), activeTaskUnchanged } };
  },
});

/** Browser evidence is a user claim: always `pending`, always source `user.claimed`. */
function asUserClaim(item: EvidenceRef): { claim: EvidenceRef; altered: boolean } {
  const claim: EvidenceRef = {
    source: BROWSER_EVIDENCE_SOURCE,
    occurredAt: item.occurredAt,
    status: "pending",
  };
  if (item.eventId !== undefined) claim.eventId = item.eventId;
  return { claim, altered: item.status !== "pending" || item.source !== BROWSER_EVIDENCE_SOURCE };
}

export const addAcceptanceEvidenceCommand = defineCommand({
  name: TASK_ADD_ACCEPTANCE_EVIDENCE,
  payloadSchema: acceptanceEvidenceInputSchema,
  handler: (tx, input, ctx): CommandOutcome<AddEvidenceData> => {
    const task = findTask(tx.db, input.taskId);
    if (task === undefined) return notFound(input.taskId);
    if (isTerminalTask(task.lifecycle)) {
      return taskFailure(TASK_ERROR_CODES.terminalImmutable, `The task is ${task.lifecycle}`, task.taskId);
    }
    const criterion = listCriteria(tx.db, task.taskId).find(
      (candidate) => candidate.acceptanceCriterionId === input.acceptanceCriterionId,
    );
    if (criterion === undefined) {
      return taskFailure(TASK_ERROR_CODES.criterionNotFound, "Acceptance criterion not found", task.taskId);
    }
    if (criterion.evidence.length + input.evidence.length > TASK_EVIDENCE_MAX_PER_CRITERION) {
      return taskFailure(
        TASK_ERROR_CODES.evidenceLimit,
        `A criterion keeps at most ${TASK_EVIDENCE_MAX_PER_CRITERION} evidence items`,
        task.taskId,
      );
    }
    const claims = input.evidence.map(asUserClaim);
    const downgraded = claims.filter((entry) => entry.altered).length;
    const updated: AcceptanceCriterion = {
      ...criterion,
      evidence: [...criterion.evidence, ...claims.map((entry) => entry.claim)],
    };
    saveCriterion(tx.db, updated, ctx.now());
    appendTaskEvent(tx, ctx, task.taskId, TASK_EVENT_TYPES.evidenceAdded, {
      taskId: task.taskId,
      projectId: task.projectId,
      acceptanceCriterionId: criterion.acceptanceCriterionId,
      count: claims.length,
      origin: "browser",
      status: "pending",
      downgraded,
    });
    return {
      data: {
        task: requireDetail(tx.db, task.taskId),
        acceptanceCriterionId: criterion.acceptanceCriterionId,
        downgraded,
      },
    };
  },
});

export const taskCommands: readonly Command[] = [
  createTaskCommand,
  updateTaskCommand,
  setTaskStatusCommand,
  addDependencyCommand,
  addAcceptanceEvidenceCommand,
];
