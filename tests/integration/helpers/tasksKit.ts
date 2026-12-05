import { randomUUID } from "node:crypto";
import {
  apiResultSchema,
  taskDetailSchema,
  taskListSchema,
  type EvidenceRef,
  type TaskDetail,
  type TaskLifecycle,
} from "../../../src/shared/contracts/index.js";
import { recordAcceptanceOutcome } from "../../../src/server/application/tasks/acceptanceEvidence.js";
import { changeTaskStatus, type StatusChangeRequest } from "../../../src/server/application/tasks/taskStatus.js";
import { withTransaction } from "../../../src/server/application/unitOfWork.js";
import { command, get } from "./agentsKit.js";
import type { Auth, Harness } from "./harness.js";

export { command, createAgent, get, seedProject } from "./agentsKit.js";

export const taskDetailResult = apiResultSchema(taskDetailSchema);
export const taskListResult = apiResultSchema(taskListSchema);

export type CriterionSeed = { description: string; required: boolean };

export type TaskSeed = {
  title?: string;
  description?: string;
  priority?: "low" | "medium" | "high";
  ownerAgentId?: string;
  contributorAgentIds?: string[];
  reviewerAgentIds?: string[];
  acceptanceCriteria?: CriterionSeed[];
};

export const REQUIRED_PAIR: CriterionSeed[] = [
  { description: "Tests pass", required: true },
  { description: "Docs updated", required: true },
];

export async function createTask(
  h: Harness,
  auth: Auth,
  projectId: string,
  seed: TaskSeed = {},
): Promise<TaskDetail> {
  const res = await command(h, auth, "task.create", { projectId, title: "Task", priority: "medium", ...seed });
  const parsed = taskDetailResult.parse(res.body);
  if (!parsed.ok) throw new Error(`task.create failed: ${parsed.error.code} ${parsed.error.message}`);
  return parsed.data;
}

export async function setStatus(h: Harness, auth: Auth, taskId: string, status: TaskLifecycle) {
  return command(h, auth, "task.setStatus", { taskId, status });
}

export async function readTask(h: Harness, auth: Auth, projectId: string, taskId: string): Promise<TaskDetail> {
  const res = await get(h, auth, `/api/tasks/${taskId}?projectId=${projectId}`);
  const parsed = taskDetailResult.parse(res.body);
  if (!parsed.ok) throw new Error(`read failed: ${parsed.error.code}`);
  return parsed.data;
}

const ownerContext = () => ({ now: () => new Date().toISOString(), correlationId: randomUUID() });

/** What MOD-07/MOD-16 would do: a status change from an owner source, inside the backend. */
export function ownerStatus(h: Harness, request: StatusChangeRequest) {
  return withTransaction(h.container, (tx) => changeTaskStatus(tx, ownerContext(), request, { fromBrowser: false }));
}

export const ownerEvidence = (): EvidenceRef => ({
  source: "runs.verification",
  occurredAt: new Date().toISOString(),
  eventId: randomUUID(),
  status: "verified",
});

/** What an owner module (MOD-07/14) does to verify a criterion. */
export function ownerCriterion(
  h: Harness,
  taskId: string,
  acceptanceCriterionId: string,
  outcome: "verified" | "failed" | "unavailable" = "verified",
  evidence: EvidenceRef[] = [ownerEvidence()],
) {
  return withTransaction(h.container, (tx) =>
    recordAcceptanceOutcome(tx, ownerContext(), { taskId, acceptanceCriterionId, outcome, evidence }),
  );
}

/** Runs a task through pending -> running (browser path) and returns the refreshed detail. */
export async function startTask(h: Harness, auth: Auth, task: TaskDetail): Promise<TaskDetail> {
  const res = taskDetailResult.parse((await setStatus(h, auth, task.task.taskId, "running")).body);
  if (!res.ok) throw new Error(`start failed: ${res.error.code}`);
  return res.data;
}

export async function addDependency(h: Harness, auth: Auth, predecessorTaskId: string, successorTaskId: string) {
  return command(h, auth, "task.addDependency", { predecessorTaskId, successorTaskId });
}
