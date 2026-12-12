import { z } from "zod";
import {
  evidenceRefSchema,
  nodeCauseSchema,
  runCauseSchema,
  workflowEdgeSchema,
  workflowNodeSchema,
  type AgentRole,
  type AttemptState,
  type DispatchGateState,
  type EvidenceRef,
  type NodeCause,
  type NodeState,
  type RunCause,
  type RunControlOperation,
  type RunControlOrigin,
  type RunControlOutcomeState,
  type RunState,
  type RunStateSource,
  type WorkflowEdge,
  type WorkflowLifecycle,
  type WorkflowNode,
} from "../../../shared/contracts/index.js";
import {
  checkAttemptTransition,
  checkNodeTransition,
  checkRunTransition,
  isAllowedControlOutcome,
  type VerifiedCompletion,
  type VerifiedNodeCompletion,
} from "../../domain/orchestration/stateMachine.js";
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

export type StoredRunNode = NewRunNode & {
  state: NodeState;
  updatedAt: string;
  cause?: NodeCause;
  /** Evidence of the transition into the current state. */
  evidence: EvidenceRef[];
};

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
  cause_json: string | null;
  evidence_json: string;
};

/**
 * What a blocked node is blocked by now: the cause it was blocked with, or the latest refusal noted since (a blocked
 * node cannot be rewritten, so the newer cause is appended to its own history of notes).
 */
export type NewBlockerNote = { cause: NodeCause; eventId: string; correlationId: string; occurredAt: string };

export function appendBlockerNote(db: Db, nodeId: string, note: NewBlockerNote): void {
  const step = (db.prepare("SELECT COALESCE(MAX(step), 0) + 1 AS next FROM run_node_blocker_history WHERE node_id = ?").get(nodeId) as { next: number }).next;
  const stateStep = (db.prepare("SELECT MAX(step) AS current FROM run_node_state_history WHERE node_id = ?").get(nodeId) as { current: number | null }).current;
  if (stateStep === null) throw new Error("a blocker note needs a node with a state");
  db.prepare(
    `INSERT INTO run_node_blocker_history (node_id, step, node_state_step, cause_json, event_id, correlation_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(nodeId, step, stateStep, JSON.stringify(nodeCauseSchema.parse(note.cause)), note.eventId, note.correlationId, note.occurredAt);
}

export function listRunNodes(db: Db, runId: string): StoredRunNode[] {
  const rows = db
    .prepare(
      `SELECT n.node_id, n.run_id, n.node_key, n.position, n.title, n.task_id, n.agent_id, n.agent_snapshot_id,
              n.agent_role, n.required, h.to_state AS state, h.occurred_at AS updated_at,
              COALESCE(
                (SELECT b.cause_json FROM run_node_blocker_history b
                  WHERE b.node_id = n.node_id AND b.node_state_step = h.step ORDER BY b.step DESC LIMIT 1),
                h.cause_json
              ) AS cause_json,
              h.evidence_json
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
    evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
    ...(row.cause_json === null ? {} : { cause: nodeCauseSchema.parse(JSON.parse(row.cause_json)) }),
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

export type NewTransition<S extends string, C = never> = {
  to: S;
  source: RunStateSource;
  evidence: readonly EvidenceRef[];
  reason?: string;
  cause?: C;
  eventId: string;
  correlationId: string;
  occurredAt: string;
};

const RUN_STEP = "SELECT step, to_state FROM run_state_history WHERE run_id = ? ORDER BY step DESC LIMIT 1";
const NODE_STEP = "SELECT step, to_state FROM run_node_state_history WHERE node_id = ? ORDER BY step DESC LIMIT 1";

const historyValues = (
  id: string,
  step: number,
  from: string | null,
  transition: Omit<NewTransition<string>, "cause">,
): (string | number | null)[] => [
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

const causeValue = (transition: NewTransition<string, object>): string | null =>
  transition.cause === undefined ? null : JSON.stringify(transition.cause);

function insertRunHistoryRow(db: Db, runId: string, step: number, from: string | null, transition: NewTransition<string, object>): void {
  db.prepare(
    `INSERT INTO run_state_history
       (run_id, step, from_state, to_state, source, evidence_json, reason, event_id, correlation_id, occurred_at, cause_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(...historyValues(runId, step, from, transition), causeValue(transition));
}

function insertNodeHistoryRow(db: Db, nodeId: string, step: number, from: string | null, transition: NewTransition<string, object>): void {
  db.prepare(
    `INSERT INTO run_node_state_history
       (node_id, step, from_state, to_state, source, evidence_json, reason, event_id, correlation_id, occurred_at, cause_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(...historyValues(nodeId, step, from, transition), causeValue(transition));
}

/**
 * The only way a run's state is written. `step` and `from` are not the caller's to give: they come from the stored
 * history, and the state machine decides whether the move is allowed before anything is written. `completed` needs a
 * `VerifiedCompletion` that names exactly the run's required nodes. The database re-checks all of it (triggers).
 */
export function appendRunTransition(
  db: Db,
  runId: string,
  transition: NewTransition<RunState, RunCause>,
  completion?: VerifiedCompletion,
): void {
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

/** `completed` needs a `VerifiedNodeCompletion` (only `verifyNodeCompletion` makes one); the database re-checks it. */
export function appendNodeTransition(
  db: Db,
  nodeId: string,
  transition: NewTransition<NodeState, NodeCause>,
  completion?: VerifiedNodeCompletion,
): void {
  const last = db.prepare(NODE_STEP).get(nodeId) as { step: number; to_state: NodeState } | undefined;
  const from = last?.to_state ?? null;
  const verdict = checkNodeTransition(
    { from, to: transition.to, source: transition.source, evidence: transition.evidence },
    completion,
  );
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

export type StoredRunStateRecord = Omit<NewStateRecord<RunState>, "correlationId"> & { cause?: RunCause };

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
    cause_json: string | null;
  }[];
  return rows.map((row) => ({
    step: row.step,
    from: row.from_state,
    to: row.to_state,
    source: row.source,
    evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
    ...(row.reason === null ? {} : { reason: row.reason }),
    ...(row.cause_json === null ? {} : { cause: runCauseSchema.parse(JSON.parse(row.cause_json)) }),
    eventId: row.event_id,
    occurredAt: row.occurred_at,
  }));
}

export type NewAttempt = {
  attemptId: string;
  nodeId: string;
  attemptNumber: number;
  retryOfAttemptId: string | null;
  sessionId: string;
  createdAt: string;
};

export type StoredAttempt = NewAttempt & {
  seq: number;
  runId: string;
  state: AttemptState;
  updatedAt: string;
  evidence: EvidenceRef[];
  reason?: string;
};

type AttemptRow = {
  seq: number;
  attempt_id: string;
  node_id: string;
  run_id: string;
  attempt_number: number;
  retry_of_attempt_id: string | null;
  session_id: string;
  created_at: string;
  state: AttemptState;
  updated_at: string;
  evidence_json: string;
  reason: string | null;
};

const ATTEMPT_SELECT = `SELECT a.seq, a.attempt_id, a.node_id, n.run_id, a.attempt_number, a.retry_of_attempt_id, a.session_id,
       a.created_at, h.to_state AS state, h.occurred_at AS updated_at, h.evidence_json, h.reason
  FROM node_attempts a
  JOIN run_nodes n ON n.node_id = a.node_id
  JOIN node_attempt_state_history h ON h.attempt_id = a.attempt_id
   AND h.step = (SELECT MAX(step) FROM node_attempt_state_history WHERE attempt_id = a.attempt_id)`;

const toAttempt = (row: AttemptRow): StoredAttempt => ({
  seq: row.seq,
  attemptId: row.attempt_id,
  nodeId: row.node_id,
  runId: row.run_id,
  attemptNumber: row.attempt_number,
  retryOfAttemptId: row.retry_of_attempt_id,
  sessionId: row.session_id,
  createdAt: row.created_at,
  state: row.state,
  updatedAt: row.updated_at,
  evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
  ...(row.reason === null ? {} : { reason: row.reason }),
});

const ATTEMPT_STEP = "SELECT step, to_state FROM node_attempt_state_history WHERE attempt_id = ? ORDER BY step DESC LIMIT 1";

/**
 * Records one dispatch: the attempt row and its first state (`pending`), in the caller's transaction. The database
 * refuses an attempt for a run that is not live, with the gate closed, beyond the concurrency limit, for a node that
 * already has a live attempt, or whose session does not carry the node's run, task, agent and agent snapshot.
 */
export function insertAttempt(
  db: Db,
  attempt: NewAttempt,
  first: { evidence: readonly EvidenceRef[]; eventId: string; correlationId: string },
): void {
  const verdict = checkAttemptTransition({ from: null, to: "pending", source: "scheduler", evidence: first.evidence });
  if (!verdict.ok) throw new TransitionRejectedError(verdict.reason);
  db.prepare(
    `INSERT INTO node_attempts (attempt_id, node_id, attempt_number, retry_of_attempt_id, session_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(attempt.attemptId, attempt.nodeId, attempt.attemptNumber, attempt.retryOfAttemptId, attempt.sessionId, attempt.createdAt);
  db.prepare(
    `INSERT INTO node_attempt_state_history
       (attempt_id, step, from_state, to_state, source, evidence_json, reason, event_id, correlation_id, occurred_at)
     VALUES (?, 1, NULL, 'pending', 'scheduler', ?, NULL, ?, ?, ?)`,
  ).run(attempt.attemptId, JSON.stringify(first.evidence), first.eventId, first.correlationId, attempt.createdAt);
}

export function appendAttemptTransition(db: Db, attemptId: string, transition: NewTransition<AttemptState>): void {
  const last = db.prepare(ATTEMPT_STEP).get(attemptId) as { step: number; to_state: AttemptState } | undefined;
  const from = last?.to_state ?? null;
  const verdict = checkAttemptTransition({ from, to: transition.to, source: transition.source, evidence: transition.evidence });
  if (!verdict.ok) throw new TransitionRejectedError(verdict.reason);
  db.prepare(
    `INSERT INTO node_attempt_state_history
       (attempt_id, step, from_state, to_state, source, evidence_json, reason, event_id, correlation_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(...historyValues(attemptId, (last?.step ?? 0) + 1, from, transition));
}

export function listRunAttempts(db: Db, runId: string): StoredAttempt[] {
  return (db.prepare(`${ATTEMPT_SELECT} WHERE n.run_id = ? ORDER BY a.seq`).all(runId) as AttemptRow[]).map(toAttempt);
}

export function findAttemptBySession(db: Db, sessionId: string): StoredAttempt | undefined {
  const row = db.prepare(`${ATTEMPT_SELECT} WHERE a.session_id = ?`).get(sessionId) as AttemptRow | undefined;
  return row === undefined ? undefined : toAttempt(row);
}

/** Attempts that are pending or running, from the database's claim table (the number the concurrency limit is held to). */
export function countActiveAttempts(db: Db, runId: string): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM active_run_attempts WHERE run_id = ?").get(runId) as { n: number }).n;
}

/** Runs that have an attempt in flight, whatever the state of the run. */
export function listRunIdsWithActiveAttempts(db: Db): string[] {
  return (db.prepare("SELECT DISTINCT run_id FROM active_run_attempts ORDER BY run_id").all() as { run_id: string }[]).map(
    (row) => row.run_id,
  );
}

export type StoredGate = { state: DispatchGateState; step: number; since?: string; evidence: EvidenceRef[]; controlId?: string };

/** The gate is the last row of its history; a run whose gate was never closed has no row and is open. */
export function readGate(db: Db, runId: string): StoredGate {
  const row = db
    .prepare(
      "SELECT step, to_state, control_id, evidence_json, occurred_at FROM run_dispatch_gate_history WHERE run_id = ? ORDER BY step DESC LIMIT 1",
    )
    .get(runId) as { step: number; to_state: DispatchGateState; control_id: string; evidence_json: string; occurred_at: string } | undefined;
  if (row === undefined) return { state: "open", step: 0, evidence: [] };
  return {
    state: row.to_state,
    step: row.step,
    since: row.occurred_at,
    evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
    controlId: row.control_id,
  };
}

export type NewGateChange = {
  to: DispatchGateState;
  controlId: string;
  source: "user" | "scheduler" | "recovery";
  evidence: readonly EvidenceRef[];
  eventId: string;
  correlationId: string;
  occurredAt: string;
};

/** Appends the gate's next state; the step and the previous state come from the stored history. Returns the step. */
export function appendGateChange(db: Db, runId: string, change: NewGateChange): number {
  const last = readGate(db, runId);
  if (last.step > 0 && last.state === change.to) throw new TransitionRejectedError(`the dispatch gate is already ${change.to}`);
  if (change.evidence.length === 0) throw new TransitionRejectedError("a gate change needs evidence");
  const step = last.step + 1;
  db.prepare(
    `INSERT INTO run_dispatch_gate_history
       (run_id, step, from_state, to_state, control_id, source, evidence_json, event_id, correlation_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    runId,
    step,
    last.step === 0 ? null : last.state,
    change.to,
    change.controlId,
    change.source,
    JSON.stringify(change.evidence),
    change.eventId,
    change.correlationId,
    change.occurredAt,
  );
  return step;
}

export type NewControl = {
  controlId: string;
  runId: string;
  operation: RunControlOperation;
  /** Absent = the user's own request; `time_limit` = the scheduler's stop once the confirmed time limit passed. */
  origin?: RunControlOrigin;
  reason?: string;
  eventId: string;
  correlationId: string;
  requestedAt: string;
};

export type StoredControl = {
  seq: number;
  controlId: string;
  runId: string;
  operation: RunControlOperation;
  origin: RunControlOrigin;
  outcome: RunControlOutcomeState;
  outcomeStep: number;
  gateStep?: number;
  requestedAt: string;
  updatedAt: string;
  reason?: string;
  evidence: EvidenceRef[];
};

type ControlRow = {
  seq: number;
  control_id: string;
  run_id: string;
  operation: RunControlOperation;
  origin: RunControlOrigin;
  reason: string | null;
  requested_at: string;
  outcome: RunControlOutcomeState;
  outcome_step: number;
  gate_step: number | null;
  updated_at: string;
  evidence_json: string;
};

const CONTROL_SELECT = `SELECT c.seq, c.control_id, c.run_id, c.operation, c.origin, c.reason, c.requested_at,
       o.outcome, o.step AS outcome_step, o.gate_step, o.occurred_at AS updated_at, o.evidence_json
  FROM run_controls c
  JOIN run_control_outcomes o ON o.control_id = c.control_id
   AND o.step = (SELECT MAX(step) FROM run_control_outcomes WHERE control_id = c.control_id)`;

const toControl = (row: ControlRow): StoredControl => ({
  seq: row.seq,
  controlId: row.control_id,
  runId: row.run_id,
  operation: row.operation,
  origin: row.origin,
  outcome: row.outcome,
  outcomeStep: row.outcome_step,
  ...(row.gate_step === null ? {} : { gateStep: row.gate_step }),
  requestedAt: row.requested_at,
  updatedAt: row.updated_at,
  ...(row.reason === null ? {} : { reason: row.reason }),
  evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
});

/** Records the request and its first outcome (`pending`) together, so a control never exists without an outcome. */
export function insertControl(db: Db, control: NewControl, pending: { evidence: readonly EvidenceRef[]; eventId: string }): void {
  if (pending.evidence.length === 0) throw new TransitionRejectedError("a control outcome needs evidence");
  db.prepare(
    `INSERT INTO run_controls (control_id, run_id, operation, origin, requested_by, reason, event_id, correlation_id, requested_at)
     VALUES (?, ?, ?, ?, 'user', ?, ?, ?, ?)`,
  ).run(control.controlId, control.runId, control.operation, control.origin ?? "user", control.reason ?? null, control.eventId, control.correlationId, control.requestedAt);
  db.prepare(
    `INSERT INTO run_control_outcomes
       (control_id, step, from_outcome, outcome, gate_step, evidence_json, reason, event_id, correlation_id, occurred_at)
     VALUES (?, 1, NULL, 'pending', NULL, ?, NULL, ?, ?, ?)`,
  ).run(control.controlId, JSON.stringify(pending.evidence), pending.eventId, control.correlationId, control.requestedAt);
}

export type NewControlOutcome = {
  outcome: Exclude<RunControlOutcomeState, "pending">;
  /** The gate row that evidences a confirmation; required for `confirmed`, refused otherwise. */
  gateStep?: number;
  evidence: readonly EvidenceRef[];
  reason?: string;
  eventId: string;
  correlationId: string;
  occurredAt: string;
};

export function appendControlOutcome(db: Db, controlId: string, next: NewControlOutcome): void {
  const last = db
    .prepare("SELECT step, outcome FROM run_control_outcomes WHERE control_id = ? ORDER BY step DESC LIMIT 1")
    .get(controlId) as { step: number; outcome: RunControlOutcomeState } | undefined;
  if (last === undefined) throw new TransitionRejectedError("a control has no outcome yet");
  if (!isAllowedControlOutcome(last.outcome, next.outcome)) {
    throw new TransitionRejectedError(`${last.outcome} -> ${next.outcome} is not an allowed control outcome`);
  }
  if ((next.outcome === "confirmed") !== (next.gateStep !== undefined)) {
    throw new TransitionRejectedError("only a confirmed control names the gate step that evidences it");
  }
  if (next.evidence.length === 0) throw new TransitionRejectedError("a control outcome needs evidence");
  db.prepare(
    `INSERT INTO run_control_outcomes
       (control_id, step, from_outcome, outcome, gate_step, evidence_json, reason, event_id, correlation_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    controlId,
    last.step + 1,
    last.outcome,
    next.outcome,
    next.gateStep ?? null,
    JSON.stringify(next.evidence),
    next.reason ?? null,
    next.eventId,
    next.correlationId,
    next.occurredAt,
  );
}

export function findControl(db: Db, controlId: string): StoredControl | undefined {
  const row = db.prepare(`${CONTROL_SELECT} WHERE c.control_id = ?`).get(controlId) as ControlRow | undefined;
  return row === undefined ? undefined : toControl(row);
}

/** The newest control of a run, whatever its outcome. */
export function findLatestControl(db: Db, runId: string): StoredControl | undefined {
  const row = db.prepare(`${CONTROL_SELECT} WHERE c.run_id = ? ORDER BY c.seq DESC LIMIT 1`).get(runId) as ControlRow | undefined;
  return row === undefined ? undefined : toControl(row);
}

/** Newest first; the cursor is the `seq` of the last control of the previous page. */
export function listControls(db: Db, runId: string, page: { cursor?: number; limit: number }): StoredControl[] {
  const rows =
    page.cursor === undefined
      ? (db.prepare(`${CONTROL_SELECT} WHERE c.run_id = ? ORDER BY c.seq DESC LIMIT ?`).all(runId, page.limit) as ControlRow[])
      : (db
          .prepare(`${CONTROL_SELECT} WHERE c.run_id = ? AND c.seq < ? ORDER BY c.seq DESC LIMIT ?`)
          .all(runId, page.cursor, page.limit) as ControlRow[]);
  return rows.map(toControl);
}

/** Controls still `pending` or `unknown`: the ones the scheduler must try to settle (oldest first). */
export function listUnsettledControls(db: Db): StoredControl[] {
  return (db.prepare(`${CONTROL_SELECT} WHERE o.outcome IN ('pending', 'unknown') ORDER BY c.seq`).all() as ControlRow[]).map(toControl);
}

/** The attempts of a run that are pending or running, from the claim table, with the session each one started. */
export function listLiveAttempts(db: Db, runId: string): { attemptId: string; nodeId: string; sessionId: string }[] {
  return (
    db
      .prepare(
        `SELECT a.attempt_id, a.node_id, a.session_id FROM active_run_attempts c
           JOIN node_attempts a ON a.attempt_id = c.attempt_id WHERE c.run_id = ? ORDER BY a.seq`,
      )
      .all(runId) as { attempt_id: string; node_id: string; session_id: string }[]
  ).map((row) => ({ attemptId: row.attempt_id, nodeId: row.node_id, sessionId: row.session_id }));
}

export type NewRetryAuthorization = {
  retryId: string;
  runId: string;
  nodeId: string;
  previousAttemptId: string;
  reason?: string;
  eventId: string;
  correlationId: string;
  requestedAt: string;
};

/** The user's confirmed retry of the latest attempt of a node; the database re-checks the policy and the node's state. */
export function insertRetryAuthorization(db: Db, retry: NewRetryAuthorization): void {
  db.prepare(
    `INSERT INTO node_retry_authorizations
       (retry_id, run_id, node_id, previous_attempt_id, requested_by, reason, event_id, correlation_id, requested_at)
     VALUES (?, ?, ?, ?, 'user', ?, ?, ?, ?)`,
  ).run(retry.retryId, retry.runId, retry.nodeId, retry.previousAttemptId, retry.reason ?? null, retry.eventId, retry.correlationId, retry.requestedAt);
}

/** The attempts of a run whose retry the user confirmed (a retry attempt is made from each one, then it is spent). */
export function listRetryAuthorizedAttemptIds(db: Db, runId: string): Set<string> {
  return new Set(
    (db.prepare("SELECT previous_attempt_id FROM node_retry_authorizations WHERE run_id = ?").all(runId) as { previous_attempt_id: string }[]).map(
      (row) => row.previous_attempt_id,
    ),
  );
}

export type NewInstruction = {
  instructionId: string;
  runId: string;
  nodeId: string;
  attemptId: string;
  sessionId: string;
  delivery: "sent" | "failed" | "unknown";
  contentSha256: string;
  length: number;
  evidence: readonly EvidenceRef[];
  eventId: string;
  correlationId: string;
  recordedAt: string;
};

/** Records that an instruction was handed over (or not): who, when, which attempt, the hash and length, never the text. */
export function insertInstruction(db: Db, instruction: NewInstruction): void {
  if (instruction.evidence.length === 0) throw new TransitionRejectedError("an instruction record needs evidence");
  db.prepare(
    `INSERT INTO node_instructions
       (instruction_id, run_id, node_id, attempt_id, session_id, delivery, content_sha256, length, evidence_json, event_id, correlation_id, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    instruction.instructionId,
    instruction.runId,
    instruction.nodeId,
    instruction.attemptId,
    instruction.sessionId,
    instruction.delivery,
    instruction.contentSha256,
    instruction.length,
    JSON.stringify(instruction.evidence),
    instruction.eventId,
    instruction.correlationId,
    instruction.recordedAt,
  );
}

export type NewAbandonment = {
  abandonmentId: string;
  runId: string;
  /** The stop that had no verdict; absent when the run is abandoned only because of attempts lost on a restart. */
  controlId?: string;
  /** Attempts alive (pending or running) that the abandonment cancels. */
  unresolvedAttempts: number;
  /** Attempts lost on a restart that it closes with the run (they stay `failed`). */
  lostAttempts: number;
  reason?: string;
  evidence: readonly EvidenceRef[];
  eventId: string;
  correlationId: string;
  abandonedAt: string;
};

/**
 * The user's recorded decision to close a run whose stop was never proven; written BEFORE the attempts, nodes and run
 * are ended, because the database accepts those ends only for a run that has this row (and this row only while
 * attempts are alive and the stop has gone without a verdict for the whole wait).
 */
export function insertAbandonment(db: Db, abandonment: NewAbandonment): void {
  if (abandonment.evidence.length === 0) throw new TransitionRejectedError("an abandonment needs evidence");
  db.prepare(
    `INSERT INTO run_abandonments
       (abandonment_id, run_id, control_id, requested_by, acknowledged_unverified_stop, unresolved_attempts, lost_attempts, reason, evidence_json, event_id, correlation_id, abandoned_at)
     VALUES (?, ?, ?, 'user', 1, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    abandonment.abandonmentId,
    abandonment.runId,
    abandonment.controlId ?? null,
    abandonment.unresolvedAttempts,
    abandonment.lostAttempts,
    abandonment.reason ?? null,
    JSON.stringify(abandonment.evidence),
    abandonment.eventId,
    abandonment.correlationId,
    abandonment.abandonedAt,
  );
}

export type StoredAbandonment = {
  abandonmentId: string;
  runId: string;
  controlId?: string;
  unresolvedAttempts: number;
  lostAttempts: number;
  abandonedAt: string;
};

export function findAbandonment(db: Db, runId: string): StoredAbandonment | undefined {
  const row = db
    .prepare("SELECT abandonment_id, run_id, control_id, unresolved_attempts, lost_attempts, abandoned_at FROM run_abandonments WHERE run_id = ?")
    .get(runId) as
    | { abandonment_id: string; run_id: string; control_id: string | null; unresolved_attempts: number; lost_attempts: number; abandoned_at: string }
    | undefined;
  return row === undefined
    ? undefined
    : {
        abandonmentId: row.abandonment_id,
        runId: row.run_id,
        ...(row.control_id === null ? {} : { controlId: row.control_id }),
        unresolvedAttempts: row.unresolved_attempts,
        lostAttempts: row.lost_attempts,
        abandonedAt: row.abandoned_at,
      };
}

/**
 * The attempts the user abandoned and the session each ran in: the sessions that may still be alive, because the
 * abandonment touched none of them. Whether one still lives is MOD-05's to say.
 */
export function listAbandonedAttemptSessions(db: Db): { attemptId: string; sessionId: string; runId: string }[] {
  return (
    db
      .prepare(
        `SELECT a.attempt_id, a.session_id, n.run_id FROM run_abandonments b
           JOIN run_nodes n ON n.run_id = b.run_id
           JOIN node_attempts a ON a.node_id = n.node_id
          WHERE EXISTS (SELECT 1 FROM node_attempt_state_history h WHERE h.attempt_id = a.attempt_id AND h.reason = 'abandoned_unverified')
          ORDER BY a.seq`,
      )
      .all() as { attempt_id: string; session_id: string; run_id: string }[]
  ).map((row) => ({ attemptId: row.attempt_id, sessionId: row.session_id, runId: row.run_id }));
}

/** The runs of which the user recorded an abandonment and that held one of these tasks, oldest first. */
export function listAbandonedRunIdsOfTasks(db: Db, taskIds: readonly string[]): string[] {
  if (taskIds.length === 0) return [];
  const marks = taskIds.map(() => "?").join(", ");
  return (
    db
      .prepare(
        `SELECT DISTINCT b.run_id, b.seq FROM run_abandonments b JOIN run_nodes n ON n.run_id = b.run_id WHERE n.task_id IN (${marks}) ORDER BY b.seq`,
      )
      .all(...taskIds) as { run_id: string }[]
  ).map((row) => row.run_id);
}

/** Whether a stop (the user's or the time limit's) was ever asked for the run, whatever came of it. */
export function hasStopControl(db: Db, runId: string): boolean {
  return db.prepare("SELECT 1 AS found FROM run_controls WHERE run_id = ? AND operation = 'stop' LIMIT 1").get(runId) !== undefined;
}
