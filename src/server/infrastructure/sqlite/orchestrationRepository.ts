import { z } from "zod";
import {
  evidenceRefSchema,
  workflowEdgeSchema,
  workflowNodeSchema,
  type AgentRole,
  type EvidenceRef,
  type NodeState,
  type RunState,
  type RunStateSource,
  type WorkflowEdge,
  type WorkflowLifecycle,
  type WorkflowNode,
} from "../../../shared/contracts/index.js";
import { checkNodeTransition, checkRunTransition, type VerifiedCompletion } from "../../domain/orchestration/stateMachine.js";
import type { Db } from "./database.js";

const structureSchema = z.object({ nodes: z.array(workflowNodeSchema), edges: z.array(workflowEdgeSchema) });
const evidenceListSchema = z.array(evidenceRefSchema);

export type StoredWorkflow = {
  seq: number;
  workflowId: string;
  projectId: string;
  createdAt: string;
  archivedAt: string | null;
  latestVersion: number;
  latestCreatedAt: string;
  latestName: string;
};

export type StoredVersion = {
  workflowId: string;
  version: number;
  name: string;
  description: string | null;
  goal: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  contentHash: string;
  createdAt: string;
};

export type NewVersion = Omit<StoredVersion, "version"> & { version: number; correlationId: string };

type WorkflowRow = {
  seq: number;
  workflow_id: string;
  project_id: string;
  created_at: string;
  archived_at: string | null;
  latest_version: number;
  latest_created_at: string;
  latest_name: string;
};

type VersionRow = {
  workflow_id: string;
  version: number;
  name: string;
  description: string | null;
  goal: string;
  content_json: string;
  content_hash: string;
  created_at: string;
};

const WORKFLOW_SELECT = `SELECT d.seq, d.workflow_id, d.project_id, d.created_at, a.archived_at,
       v.version AS latest_version, v.created_at AS latest_created_at, v.name AS latest_name
  FROM workflow_definitions d
  JOIN workflow_versions v ON v.workflow_id = d.workflow_id
   AND v.version = (SELECT MAX(version) FROM workflow_versions WHERE workflow_id = d.workflow_id)
  LEFT JOIN workflow_archivals a ON a.workflow_id = d.workflow_id`;

const toWorkflow = (row: WorkflowRow): StoredWorkflow => ({
  seq: row.seq,
  workflowId: row.workflow_id,
  projectId: row.project_id,
  createdAt: row.created_at,
  archivedAt: row.archived_at,
  latestVersion: row.latest_version,
  latestCreatedAt: row.latest_created_at,
  latestName: row.latest_name,
});

export const lifecycleOf = (workflow: Pick<StoredWorkflow, "archivedAt">): WorkflowLifecycle =>
  workflow.archivedAt === null ? "active" : "archived";

function toVersion(row: VersionRow): StoredVersion {
  const structure = structureSchema.parse(JSON.parse(row.content_json));
  return {
    workflowId: row.workflow_id,
    version: row.version,
    name: row.name,
    description: row.description,
    goal: row.goal,
    nodes: structure.nodes,
    edges: structure.edges,
    contentHash: row.content_hash,
    createdAt: row.created_at,
  };
}

export function insertWorkflow(db: Db, workflow: { workflowId: string; projectId: string; createdAt: string }): void {
  db.prepare("INSERT INTO workflow_definitions (workflow_id, project_id, created_at) VALUES (?, ?, ?)").run(
    workflow.workflowId,
    workflow.projectId,
    workflow.createdAt,
  );
}

export function insertWorkflowVersion(db: Db, version: NewVersion): void {
  db.prepare(
    `INSERT INTO workflow_versions
       (workflow_id, version, name, description, goal, content_json, content_hash, correlation_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    version.workflowId,
    version.version,
    version.name,
    version.description,
    version.goal,
    JSON.stringify({ nodes: version.nodes, edges: version.edges }),
    version.contentHash,
    version.correlationId,
    version.createdAt,
  );
}

export function insertWorkflowArchival(db: Db, row: { workflowId: string; correlationId: string; archivedAt: string }): void {
  db.prepare("INSERT INTO workflow_archivals (workflow_id, correlation_id, archived_at) VALUES (?, ?, ?)").run(
    row.workflowId,
    row.correlationId,
    row.archivedAt,
  );
}

export function findWorkflow(db: Db, workflowId: string): StoredWorkflow | undefined {
  const row = db.prepare(`${WORKFLOW_SELECT} WHERE d.workflow_id = ?`).get(workflowId) as WorkflowRow | undefined;
  return row === undefined ? undefined : toWorkflow(row);
}

export type WorkflowFilter = { projectId?: string; lifecycle?: WorkflowLifecycle; cursor?: number; limit: number };

/** Newest first by creation order (`seq`); the cursor is the `seq` of the last row of the previous page. */
export function listWorkflows(db: Db, filter: WorkflowFilter): StoredWorkflow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.projectId !== undefined) {
    where.push("d.project_id = ?");
    params.push(filter.projectId);
  }
  if (filter.lifecycle === "archived") where.push("a.archived_at IS NOT NULL");
  if (filter.lifecycle === "active") where.push("a.archived_at IS NULL");
  if (filter.cursor !== undefined) {
    where.push("d.seq < ?");
    params.push(filter.cursor);
  }
  const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
  const rows = db
    .prepare(`${WORKFLOW_SELECT}${clause} ORDER BY d.seq DESC LIMIT ?`)
    .all(...params, filter.limit) as WorkflowRow[];
  return rows.map(toWorkflow);
}

export function findWorkflowVersion(db: Db, workflowId: string, version: number): StoredVersion | undefined {
  const row = db
    .prepare("SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?")
    .get(workflowId, version) as VersionRow | undefined;
  return row === undefined ? undefined : toVersion(row);
}

export function listWorkflowVersionSummaries(
  db: Db,
  workflowId: string,
): { version: number; contentHash: string; createdAt: string }[] {
  const rows = db
    .prepare("SELECT version, content_hash, created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY version DESC")
    .all(workflowId) as { version: number; content_hash: string; created_at: string }[];
  return rows.map((row) => ({ version: row.version, contentHash: row.content_hash, createdAt: row.created_at }));
}

export type NewSnapshot = {
  snapshotId: string;
  workflowId: string;
  workflowVersion: number;
  projectId: string;
  contentJson: string;
  contentHash: string;
  planHash: string;
  createdAt: string;
};

export function insertRunSnapshot(db: Db, snapshot: NewSnapshot): void {
  db.prepare(
    `INSERT INTO run_snapshots
       (snapshot_id, workflow_id, workflow_version, project_id, content_json, content_hash, plan_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    snapshot.snapshotId,
    snapshot.workflowId,
    snapshot.workflowVersion,
    snapshot.projectId,
    snapshot.contentJson,
    snapshot.contentHash,
    snapshot.planHash,
    snapshot.createdAt,
  );
}

export function findRunSnapshot(db: Db, snapshotId: string): NewSnapshot | undefined {
  const row = db.prepare("SELECT * FROM run_snapshots WHERE snapshot_id = ?").get(snapshotId) as
    | {
        snapshot_id: string;
        workflow_id: string;
        workflow_version: number;
        project_id: string;
        content_json: string;
        content_hash: string;
        plan_hash: string;
        created_at: string;
      }
    | undefined;
  return row === undefined
    ? undefined
    : {
        snapshotId: row.snapshot_id,
        workflowId: row.workflow_id,
        workflowVersion: row.workflow_version,
        projectId: row.project_id,
        contentJson: row.content_json,
        contentHash: row.content_hash,
        planHash: row.plan_hash,
        createdAt: row.created_at,
      };
}

export type NewRun = {
  runId: string;
  workflowId: string;
  workflowVersion: number;
  projectId: string;
  snapshotId: string;
  goal: string;
  concurrencyLimit: number;
  maxRetriesPerNode: number;
  timeLimitMs: number | null;
  confirmedAt: string;
  planHash: string;
  correlationId: string;
  createdAt: string;
};

export function insertRun(db: Db, run: NewRun): void {
  db.prepare(
    `INSERT INTO runs
       (run_id, workflow_id, workflow_version, project_id, snapshot_id, goal, concurrency_limit, max_retries_per_node,
        time_limit_ms, confirmed_at, plan_hash, correlation_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    run.runId,
    run.workflowId,
    run.workflowVersion,
    run.projectId,
    run.snapshotId,
    run.goal,
    run.concurrencyLimit,
    run.maxRetriesPerNode,
    run.timeLimitMs,
    run.confirmedAt,
    run.planHash,
    run.correlationId,
    run.createdAt,
  );
}

export type StoredRun = Omit<NewRun, "correlationId"> & {
  seq: number;
  /** Derived: the last row of the run's state history. */
  status: RunState;
  updatedAt: string;
  evidence: EvidenceRef[];
};

type RunRow = {
  seq: number;
  run_id: string;
  workflow_id: string;
  workflow_version: number;
  project_id: string;
  snapshot_id: string;
  goal: string;
  concurrency_limit: number;
  max_retries_per_node: number;
  time_limit_ms: number | null;
  confirmed_at: string;
  plan_hash: string;
  created_at: string;
  status: RunState;
  updated_at: string;
  state_evidence: string;
};

const RUN_SELECT = `SELECT r.seq, r.run_id, r.workflow_id, r.workflow_version, r.project_id, r.snapshot_id, r.goal,
       r.concurrency_limit, r.max_retries_per_node, r.time_limit_ms, r.confirmed_at, r.plan_hash, r.created_at,
       h.to_state AS status, h.occurred_at AS updated_at, h.evidence_json AS state_evidence
  FROM runs r
  JOIN run_state_history h ON h.run_id = r.run_id
   AND h.step = (SELECT MAX(step) FROM run_state_history WHERE run_id = r.run_id)`;

const toRun = (row: RunRow): StoredRun => ({
  seq: row.seq,
  runId: row.run_id,
  workflowId: row.workflow_id,
  workflowVersion: row.workflow_version,
  projectId: row.project_id,
  snapshotId: row.snapshot_id,
  goal: row.goal,
  concurrencyLimit: row.concurrency_limit,
  maxRetriesPerNode: row.max_retries_per_node,
  timeLimitMs: row.time_limit_ms,
  confirmedAt: row.confirmed_at,
  planHash: row.plan_hash,
  createdAt: row.created_at,
  status: row.status,
  updatedAt: row.updated_at,
  evidence: evidenceListSchema.parse(JSON.parse(row.state_evidence)),
});

export function findRun(db: Db, runId: string): StoredRun | undefined {
  const row = db.prepare(`${RUN_SELECT} WHERE r.run_id = ?`).get(runId) as RunRow | undefined;
  return row === undefined ? undefined : toRun(row);
}

export type RunFilter = { projectId?: string; workflowId?: string; status?: RunState; cursor?: number; limit: number };

export function listRuns(db: Db, filter: RunFilter): StoredRun[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.projectId !== undefined) {
    where.push("r.project_id = ?");
    params.push(filter.projectId);
  }
  if (filter.workflowId !== undefined) {
    where.push("r.workflow_id = ?");
    params.push(filter.workflowId);
  }
  if (filter.status !== undefined) {
    where.push("h.to_state = ?");
    params.push(filter.status);
  }
  if (filter.cursor !== undefined) {
    where.push("r.seq < ?");
    params.push(filter.cursor);
  }
  const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
  const rows = db.prepare(`${RUN_SELECT}${clause} ORDER BY r.seq DESC LIMIT ?`).all(...params, filter.limit) as RunRow[];
  return rows.map(toRun);
}

export type NewRunNode = {
  nodeId: string;
  runId: string;
  nodeKey: string;
  position: number;
  title: string;
  taskId: string;
  agentId: string;
  agentSnapshotId: string;
  agentRole: AgentRole;
  required: boolean;
};

export function insertRunNode(db: Db, node: NewRunNode): void {
  db.prepare(
    `INSERT INTO run_nodes
       (node_id, run_id, node_key, position, title, task_id, agent_id, agent_snapshot_id, agent_role, required)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    node.nodeId,
    node.runId,
    node.nodeKey,
    node.position,
    node.title,
    node.taskId,
    node.agentId,
    node.agentSnapshotId,
    node.agentRole,
    node.required ? 1 : 0,
  );
}

export type StoredRunNode = NewRunNode & { state: NodeState; updatedAt: string };

type NodeRow = {
  node_id: string;
  run_id: string;
  node_key: string;
  position: number;
  title: string;
  task_id: string;
  agent_id: string;
  agent_snapshot_id: string;
  agent_role: AgentRole;
  required: number;
  state: NodeState;
  updated_at: string;
};

export function listRunNodes(db: Db, runId: string): StoredRunNode[] {
  const rows = db
    .prepare(
      `SELECT n.node_id, n.run_id, n.node_key, n.position, n.title, n.task_id, n.agent_id, n.agent_snapshot_id,
              n.agent_role, n.required, h.to_state AS state, h.occurred_at AS updated_at
         FROM run_nodes n
         JOIN run_node_state_history h ON h.node_id = n.node_id
          AND h.step = (SELECT MAX(step) FROM run_node_state_history WHERE node_id = n.node_id)
        WHERE n.run_id = ?
        ORDER BY n.position`,
    )
    .all(runId) as NodeRow[];
  return rows.map((row) => ({
    nodeId: row.node_id,
    runId: row.run_id,
    nodeKey: row.node_key,
    position: row.position,
    title: row.title,
    taskId: row.task_id,
    agentId: row.agent_id,
    agentSnapshotId: row.agent_snapshot_id,
    agentRole: row.agent_role,
    required: row.required === 1,
    state: row.state,
    updatedAt: row.updated_at,
  }));
}

/** The agents a run captured: the agent of every agent snapshot its nodes use. */
export function listRunAgentIds(db: Db, runId: string): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT s.agent_id FROM run_nodes n
           JOIN agent_snapshots s ON s.snapshot_id = n.agent_snapshot_id
          WHERE n.run_id = ? ORDER BY s.agent_id`,
      )
      .all(runId) as { agent_id: string }[]
  ).map((row) => row.agent_id);
}

export type NewStateRecord<S extends string> = {
  from: S | null;
  to: S;
  step: number;
  source: RunStateSource;
  evidence: readonly EvidenceRef[];
  reason?: string;
  eventId: string;
  correlationId: string;
  occurredAt: string;
};

/** A transition the state machine refuses, or one whose proof does not match the stored run. Never the user's input. */
export class TransitionRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransitionRejectedError";
  }
}

export type NewTransition<S extends string> = {
  to: S;
  source: RunStateSource;
  evidence: readonly EvidenceRef[];
  reason?: string;
  eventId: string;
  correlationId: string;
  occurredAt: string;
};

const RUN_STEP = "SELECT step, to_state FROM run_state_history WHERE run_id = ? ORDER BY step DESC LIMIT 1";
const NODE_STEP = "SELECT step, to_state FROM run_node_state_history WHERE node_id = ? ORDER BY step DESC LIMIT 1";

const historyValues = (id: string, step: number, from: string | null, transition: NewTransition<string>): (string | number | null)[] => [
  id,
  step,
  from,
  transition.to,
  transition.source,
  JSON.stringify(transition.evidence),
  transition.reason ?? null,
  transition.eventId,
  transition.correlationId,
  transition.occurredAt,
];

function insertRunHistoryRow(db: Db, runId: string, step: number, from: string | null, transition: NewTransition<string>): void {
  db.prepare(
    `INSERT INTO run_state_history
       (run_id, step, from_state, to_state, source, evidence_json, reason, event_id, correlation_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(...historyValues(runId, step, from, transition));
}

function insertNodeHistoryRow(db: Db, nodeId: string, step: number, from: string | null, transition: NewTransition<string>): void {
  db.prepare(
    `INSERT INTO run_node_state_history
       (node_id, step, from_state, to_state, source, evidence_json, reason, event_id, correlation_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(...historyValues(nodeId, step, from, transition));
}

/**
 * The only way a run's state is written. `step` and `from` are not the caller's to give: they come from the stored
 * history, and the state machine decides whether the move is allowed before anything is written. `completed` needs a
 * `VerifiedCompletion` that names exactly the run's required nodes. The database re-checks all of it (triggers).
 */
export function appendRunTransition(db: Db, runId: string, transition: NewTransition<RunState>, completion?: VerifiedCompletion): void {
  const last = db.prepare(RUN_STEP).get(runId) as { step: number; to_state: RunState } | undefined;
  const from = last?.to_state ?? null;
  const verdict = checkRunTransition(
    { from, to: transition.to, source: transition.source, evidence: transition.evidence },
    completion,
  );
  if (!verdict.ok) throw new TransitionRejectedError(verdict.reason);
  if (transition.to === "completed") {
    const required = (
      db.prepare("SELECT node_key FROM run_nodes WHERE run_id = ? AND required = 1 ORDER BY node_key").all(runId) as {
        node_key: string;
      }[]
    ).map((row) => row.node_key);
    const proven = [...(completion?.requiredNodeKeys ?? [])].sort();
    if (JSON.stringify(required) !== JSON.stringify(proven)) {
      throw new TransitionRejectedError("the completion proof does not name exactly the required nodes of the run");
    }
  }
  insertRunHistoryRow(db, runId, (last?.step ?? 0) + 1, from, transition);
}

export function appendNodeTransition(db: Db, nodeId: string, transition: NewTransition<NodeState>): void {
  const last = db.prepare(NODE_STEP).get(nodeId) as { step: number; to_state: NodeState } | undefined;
  const from = last?.to_state ?? null;
  const verdict = checkNodeTransition({ from, to: transition.to, source: transition.source, evidence: transition.evidence });
  if (!verdict.ok) throw new TransitionRejectedError(verdict.reason);
  insertNodeHistoryRow(db, nodeId, (last?.step ?? 0) + 1, from, transition);
}

/** Runs that have not ended, from the database's own claim table (no scan of the state history). */
export function listActiveRunIds(db: Db): string[] {
  return (db.prepare("SELECT DISTINCT run_id FROM active_run_tasks ORDER BY run_id").all() as { run_id: string }[]).map(
    (row) => row.run_id,
  );
}

/** The run that currently holds a task, if any. */
export function findActiveRunOfTask(db: Db, taskId: string): string | undefined {
  const row = db.prepare("SELECT run_id FROM active_run_tasks WHERE task_id = ?").get(taskId) as { run_id: string } | undefined;
  return row?.run_id;
}

export type StoredRunStateRecord = Omit<NewStateRecord<RunState>, "correlationId">;

export function listRunStateRecords(db: Db, runId: string): StoredRunStateRecord[] {
  const rows = db
    .prepare("SELECT * FROM run_state_history WHERE run_id = ? ORDER BY step")
    .all(runId) as {
    step: number;
    from_state: RunState | null;
    to_state: RunState;
    source: RunStateSource;
    evidence_json: string;
    reason: string | null;
    event_id: string;
    occurred_at: string;
  }[];
  return rows.map((row) => ({
    step: row.step,
    from: row.from_state,
    to: row.to_state,
    source: row.source,
    evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
    ...(row.reason === null ? {} : { reason: row.reason }),
    eventId: row.event_id,
    occurredAt: row.occurred_at,
  }));
}
