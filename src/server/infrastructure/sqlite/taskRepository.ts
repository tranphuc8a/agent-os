import { z } from "zod";
import {
  evidenceRefSchema,
  type AcceptanceCriterion,
  type CriterionLifecycle,
  type Task,
  type TaskLifecycle,
  type TaskPriority,
  type TaskStatusRecord,
  type TaskStatusSource,
} from "../../../shared/contracts/index.js";
import type { Db } from "./database.js";

type TaskRow = {
  task_id: string;
  project_id: string;
  title: string;
  description: string | null;
  priority: TaskPriority;
  lifecycle: TaskLifecycle;
  session_ids_json: string;
  run_ids_json: string;
  created_at: string;
  updated_at: string;
};

type RoleRow = { task_id: string; role: "owner" | "contributor" | "reviewer"; agent_id: string };

type CriterionRow = {
  criterion_id: string;
  task_id: string;
  description: string;
  required: number;
  lifecycle: CriterionLifecycle;
  evidence_json: string;
  verified_at: string | null;
};

type HistoryRow = {
  history_id: string;
  task_id: string;
  from_lifecycle: TaskLifecycle | null;
  to_lifecycle: TaskLifecycle;
  occurred_at: string;
  source: TaskStatusSource;
  event_id: string;
  reason: string | null;
  agent_id: string | null;
  run_id: string | null;
  session_id: string | null;
  related_task_id: string | null;
};

export type DependencyRow = {
  dependencyId: string;
  projectId: string;
  predecessorTaskId: string;
  successorTaskId: string;
  createdAt: string;
};

type DependencyDbRow = {
  dependency_id: string;
  project_id: string;
  predecessor_task_id: string;
  successor_task_id: string;
  created_at: string;
};

const stringList = z.array(z.string());
const evidenceList = z.array(evidenceRefSchema);

export type TaskRoles = { ownerAgentId?: string; contributorAgentIds: string[]; reviewerAgentIds: string[] };

function rolesOf(rows: readonly RoleRow[]): TaskRoles {
  const roles: TaskRoles = { contributorAgentIds: [], reviewerAgentIds: [] };
  for (const row of rows) {
    if (row.role === "owner") roles.ownerAgentId = row.agent_id;
    else if (row.role === "contributor") roles.contributorAgentIds.push(row.agent_id);
    else roles.reviewerAgentIds.push(row.agent_id);
  }
  return roles;
}

function toTask(row: TaskRow, roles: TaskRoles): Task {
  const task: Task = {
    taskId: row.task_id,
    projectId: row.project_id,
    title: row.title,
    priority: row.priority,
    lifecycle: row.lifecycle,
    contributorAgentIds: roles.contributorAgentIds,
    reviewerAgentIds: roles.reviewerAgentIds,
    sessionIds: stringList.parse(JSON.parse(row.session_ids_json)),
    runIds: stringList.parse(JSON.parse(row.run_ids_json)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.description !== null) task.description = row.description;
  if (roles.ownerAgentId !== undefined) task.ownerAgentId = roles.ownerAgentId;
  return task;
}

function toCriterion(row: CriterionRow): AcceptanceCriterion {
  const criterion: AcceptanceCriterion = {
    acceptanceCriterionId: row.criterion_id,
    taskId: row.task_id,
    description: row.description,
    required: row.required === 1,
    lifecycle: row.lifecycle,
    evidence: evidenceList.parse(JSON.parse(row.evidence_json)),
  };
  if (row.verified_at !== null) criterion.verifiedAt = row.verified_at;
  return criterion;
}

function toHistory(row: HistoryRow): TaskStatusRecord {
  const record: TaskStatusRecord = {
    historyId: row.history_id,
    taskId: row.task_id,
    from: row.from_lifecycle,
    to: row.to_lifecycle,
    occurredAt: row.occurred_at,
    source: row.source,
    eventId: row.event_id,
  };
  if (row.reason !== null) record.reason = row.reason;
  if (row.agent_id !== null) record.agentId = row.agent_id;
  if (row.run_id !== null) record.runId = row.run_id;
  if (row.session_id !== null) record.sessionId = row.session_id;
  if (row.related_task_id !== null) record.relatedTaskId = row.related_task_id;
  return record;
}

const toDependencyRow = (row: DependencyDbRow): DependencyRow => ({
  dependencyId: row.dependency_id,
  projectId: row.project_id,
  predecessorTaskId: row.predecessor_task_id,
  successorTaskId: row.successor_task_id,
  createdAt: row.created_at,
});

function insertRoles(db: Db, taskId: string, roles: TaskRoles): void {
  const statement = db.prepare("INSERT INTO task_roles (task_id, role, agent_id, position) VALUES (?, ?, ?, ?)");
  if (roles.ownerAgentId !== undefined) statement.run(taskId, "owner", roles.ownerAgentId, 0);
  roles.contributorAgentIds.forEach((agentId, index) => statement.run(taskId, "contributor", agentId, index));
  roles.reviewerAgentIds.forEach((agentId, index) => statement.run(taskId, "reviewer", agentId, index));
}

export function insertTask(db: Db, task: Task, searchText: string): void {
  db.prepare(
    `INSERT INTO tasks (task_id, project_id, title, description, priority, lifecycle, search_text,
       session_ids_json, run_ids_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    task.taskId,
    task.projectId,
    task.title,
    task.description ?? null,
    task.priority,
    task.lifecycle,
    searchText,
    JSON.stringify(task.sessionIds),
    JSON.stringify(task.runIds),
    task.createdAt,
    task.updatedAt,
  );
  insertRoles(db, task.taskId, task);
}

/** Rewrites the mutable columns and the roles of an existing task (identity/project/createdAt never change). */
export function saveTask(db: Db, task: Task, searchText: string): void {
  const info = db
    .prepare(
      `UPDATE tasks SET title = ?, description = ?, priority = ?, lifecycle = ?, search_text = ?, updated_at = ?
       WHERE task_id = ?`,
    )
    .run(
      task.title,
      task.description ?? null,
      task.priority,
      task.lifecycle,
      searchText,
      task.updatedAt,
      task.taskId,
    );
  if (info.changes !== 1) throw new Error(`task ${task.taskId} not found for update`);
  db.prepare("DELETE FROM task_roles WHERE task_id = ?").run(task.taskId);
  insertRoles(db, task.taskId, task);
}

function loadRoles(db: Db, taskIds: readonly string[]): Map<string, TaskRoles> {
  const byTask = new Map<string, RoleRow[]>();
  const statement = db.prepare("SELECT task_id, role, agent_id FROM task_roles WHERE task_id = ? ORDER BY role, position");
  for (const taskId of taskIds) byTask.set(taskId, statement.all(taskId) as RoleRow[]);
  return new Map([...byTask].map(([taskId, rows]) => [taskId, rolesOf(rows)]));
}

export function findTask(db: Db, taskId: string): Task | undefined {
  const row = db.prepare("SELECT * FROM tasks WHERE task_id = ?").get(taskId) as TaskRow | undefined;
  if (row === undefined) return undefined;
  return toTask(row, loadRoles(db, [taskId]).get(taskId) ?? { contributorAgentIds: [], reviewerAgentIds: [] });
}

export function findTasks(db: Db, taskIds: readonly string[]): Map<string, Task> {
  const tasks = new Map<string, Task>();
  for (const taskId of taskIds) {
    const task = findTask(db, taskId);
    if (task !== undefined) tasks.set(taskId, task);
  }
  return tasks;
}

export type TaskFilter = { projectId: string; lifecycle?: TaskLifecycle; terms: readonly string[]; limit: number };

/** Oldest first; every term must occur in the stored (folded) title/description text. */
export function listTasks(db: Db, { projectId, lifecycle, terms, limit }: TaskFilter): Task[] {
  const conditions = ["project_id = ?"];
  const params: (string | number)[] = [projectId];
  if (lifecycle !== undefined) {
    conditions.push("lifecycle = ?");
    params.push(lifecycle);
  }
  for (const term of terms) {
    conditions.push("instr(search_text, ?) > 0");
    params.push(term);
  }
  const rows = db
    .prepare(`SELECT * FROM tasks WHERE ${conditions.join(" AND ")} ORDER BY created_at, task_id LIMIT ?`)
    .all(...params, limit) as TaskRow[];
  const roles = loadRoles(
    db,
    rows.map((row) => row.task_id),
  );
  return rows.map((row) => toTask(row, roles.get(row.task_id) ?? { contributorAgentIds: [], reviewerAgentIds: [] }));
}

export function insertCriterion(
  db: Db,
  criterion: AcceptanceCriterion,
  position: number,
  createdAt: string,
): void {
  db.prepare(
    `INSERT INTO acceptance_criteria (criterion_id, task_id, position, description, required, lifecycle,
       evidence_json, verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    criterion.acceptanceCriterionId,
    criterion.taskId,
    position,
    criterion.description,
    criterion.required ? 1 : 0,
    criterion.lifecycle,
    JSON.stringify(criterion.evidence),
    criterion.verifiedAt ?? null,
    createdAt,
    createdAt,
  );
}

export function saveCriterion(db: Db, criterion: AcceptanceCriterion, updatedAt: string): void {
  const info = db
    .prepare(
      "UPDATE acceptance_criteria SET lifecycle = ?, evidence_json = ?, verified_at = ?, updated_at = ? WHERE criterion_id = ?",
    )
    .run(
      criterion.lifecycle,
      JSON.stringify(criterion.evidence),
      criterion.verifiedAt ?? null,
      updatedAt,
      criterion.acceptanceCriterionId,
    );
  if (info.changes !== 1) throw new Error(`criterion ${criterion.acceptanceCriterionId} not found for update`);
}

export function listCriteria(db: Db, taskId: string): AcceptanceCriterion[] {
  const rows = db
    .prepare("SELECT * FROM acceptance_criteria WHERE task_id = ? ORDER BY position")
    .all(taskId) as CriterionRow[];
  return rows.map(toCriterion);
}

export function listCriteriaOfTasks(db: Db, taskIds: readonly string[]): AcceptanceCriterion[] {
  return taskIds.flatMap((taskId) => listCriteria(db, taskId));
}

export function insertDependency(db: Db, dependency: DependencyRow): void {
  db.prepare(
    `INSERT INTO task_dependencies (dependency_id, project_id, predecessor_task_id, successor_task_id, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    dependency.dependencyId,
    dependency.projectId,
    dependency.predecessorTaskId,
    dependency.successorTaskId,
    dependency.createdAt,
  );
}

export function listDependencyRows(db: Db, projectId: string): DependencyRow[] {
  const rows = db
    .prepare("SELECT * FROM task_dependencies WHERE project_id = ? ORDER BY created_at, dependency_id")
    .all(projectId) as DependencyDbRow[];
  return rows.map(toDependencyRow);
}

export function findDependencyByPair(db: Db, predecessorTaskId: string, successorTaskId: string): DependencyRow | undefined {
  const row = db
    .prepare("SELECT * FROM task_dependencies WHERE predecessor_task_id = ? AND successor_task_id = ?")
    .get(predecessorTaskId, successorTaskId) as DependencyDbRow | undefined;
  return row === undefined ? undefined : toDependencyRow(row);
}

export function listPrerequisiteRows(db: Db, successorTaskId: string): DependencyRow[] {
  const rows = db
    .prepare("SELECT * FROM task_dependencies WHERE successor_task_id = ? ORDER BY created_at, dependency_id")
    .all(successorTaskId) as DependencyDbRow[];
  return rows.map(toDependencyRow);
}

export function listDependentRows(db: Db, predecessorTaskId: string): DependencyRow[] {
  const rows = db
    .prepare("SELECT * FROM task_dependencies WHERE predecessor_task_id = ? ORDER BY created_at, dependency_id")
    .all(predecessorTaskId) as DependencyDbRow[];
  return rows.map(toDependencyRow);
}

export type NewStatusRecord = Omit<TaskStatusRecord, "from"> & { from: TaskLifecycle | null; correlationId: string };

export function insertStatusRecord(db: Db, record: NewStatusRecord): void {
  db.prepare(
    `INSERT INTO task_status_history (history_id, task_id, from_lifecycle, to_lifecycle, occurred_at, source,
       event_id, reason, agent_id, run_id, session_id, related_task_id, correlation_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.historyId,
    record.taskId,
    record.from,
    record.to,
    record.occurredAt,
    record.source,
    record.eventId,
    record.reason ?? null,
    record.agentId ?? null,
    record.runId ?? null,
    record.sessionId ?? null,
    record.relatedTaskId ?? null,
    record.correlationId,
  );
}

export function listStatusHistory(db: Db, taskId: string): TaskStatusRecord[] {
  const rows = db
    .prepare("SELECT * FROM task_status_history WHERE task_id = ? ORDER BY rowid")
    .all(taskId) as HistoryRow[];
  return rows.map(toHistory);
}

/** The latest committed transition INTO `lifecycle` (the reference that proves a terminal outcome). */
export function findTransitionInto(
  db: Db,
  taskId: string,
  lifecycle: TaskLifecycle,
): TaskStatusRecord | undefined {
  const row = db
    .prepare("SELECT * FROM task_status_history WHERE task_id = ? AND to_lifecycle = ? ORDER BY rowid DESC LIMIT 1")
    .get(taskId, lifecycle) as HistoryRow | undefined;
  return row === undefined ? undefined : toHistory(row);
}
