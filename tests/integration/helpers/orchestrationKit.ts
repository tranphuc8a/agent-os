import { randomUUID } from "node:crypto";
import {
  apiResultSchema,
  planPreviewSchema,
  runDetailSchema,
  workflowDetailSchema,
  type ApiResult,
  type EvidenceRef,
  type NodeState,
  type PlanPreview,
  type PlanRequest,
  type RunDetail,
  type RunState,
  type WorkflowDetail,
} from "../../../src/shared/contracts/index.js";
import {
  appendAttemptTransition,
  appendControlOutcome,
  appendGateChange,
  insertAttempt,
  insertRetryAuthorization,
  insertControl,
  insertRun,
  insertRunNode,
  insertRunSnapshot,
  insertWorkflow,
  insertWorkflowVersion,
  type NewRun,
  type NewRunNode,
  type NewSnapshot,
} from "../../../src/server/infrastructure/sqlite/orchestrationRepository.js";
import { insertGrant } from "../../../src/server/infrastructure/sqlite/projectRepository.js";
import { insertSession } from "../../../src/server/infrastructure/sqlite/sessionRepository.js";
import { createTask, seedProject } from "./tasksKit.js";
import { command, createAgent, snapshotNow } from "./agentsKit.js";
import { HOST_HEADER, startHarness, type Auth, type Harness, type HarnessOptions } from "./harness.js";
import { seedRuntime } from "./sessionsKit.js";

export const STAMP = "2026-12-06T09:00:00.000Z";
export const HASH = "a".repeat(64);

export const verified = (): EvidenceRef => ({
  source: "runs.verification",
  occurredAt: STAMP,
  eventId: randomUUID(),
  status: "verified",
});

export const pendingEvidence = (): EvidenceRef => ({ source: "runs.scheduler", occurredAt: STAMP, status: "pending" });

export type OrchEnv = {
  h: Harness;
  auth: Auth;
  projectId: string;
  otherProjectId: string;
  /** The `granted` workspace grant of `projectId` (a run cannot start without one); `otherProjectId` has none. */
  grantId: string;
  /** A registered `ready` runtime with verified start/output/stop; both agents use it. */
  runtimeId: string;
  agentA: string;
  agentB: string;
  snapshotA: string;
  snapshotB: string;
  taskA: string;
  taskB: string;
  taskOther: string;
  close(): Promise<void>;
};

/** Inserts a `granted` workspace grant for a seeded project and returns its id. */
export function grantWorkspace(h: Harness, projectId: string): string {
  const grantId = randomUUID();
  insertGrant(
    h.container.db,
    {
      grantId,
      projectId,
      canonicalWorkspaceRoot: "/seeded",
      scope: "project_workspace",
      lifecycle: "granted",
      grantedAt: STAMP,
      checkedAt: STAMP,
      evidence: [],
    },
    STAMP,
  );
  return grantId;
}

/** A real event of the journal: the state history refuses an `event_id` that is not in it. */
export function journalEvent(env: OrchEnv, entityId: string = randomUUID()): string {
  const eventId = randomUUID();
  env.h.container.journal.append(env.h.container.db, {
    eventId,
    entityType: "run",
    entityId,
    eventType: "TestEvent",
    occurredAt: STAMP,
    source: "orchestration",
    correlationId: randomUUID(),
    payload: {},
  });
  return eventId;
}

export async function setupOrchestration(options: HarnessOptions = {}): Promise<OrchEnv> {
  const h = await startHarness(options);
  const auth = await h.login();
  const projectId = seedProject(h);
  const otherProjectId = seedProject(h);
  const grantId = grantWorkspace(h, projectId);
  const runtimeId = seedRuntime(h);
  const agentA = (await createAgent(h, auth, { name: "Agent A", runtimeId })).agentId;
  const agentB = (await createAgent(h, auth, { name: "Agent B", runtimeId })).agentId;
  const snapshotA = snapshotNow(h, agentA);
  const snapshotB = snapshotNow(h, agentB);
  if (!snapshotA.ok || !snapshotB.ok) throw new Error("snapshot failed");
  const taskA = (await createTask(h, auth, projectId, { ownerAgentId: agentA })).task.taskId;
  const taskB = (await createTask(h, auth, projectId, { ownerAgentId: agentB })).task.taskId;
  const taskOther = (await createTask(h, auth, otherProjectId, { ownerAgentId: agentA })).task.taskId;
  return {
    h,
    auth,
    projectId,
    otherProjectId,
    grantId,
    runtimeId,
    agentA,
    agentB,
    snapshotA: snapshotA.data.snapshotId,
    snapshotB: snapshotB.data.snapshotId,
    taskA,
    taskB,
    taskOther,
    close: () => h.close(),
  };
}

export type SeededRun = {
  workflowId: string;
  snapshotId: string;
  runId: string;
  nodeA: string;
  nodeB: string;
};

export type SeedOverrides = {
  snapshot?: Partial<NewSnapshot>;
  run?: Partial<NewRun>;
  nodeA?: Partial<NewRunNode>;
  nodeB?: Partial<NewRunNode>;
  /** When false the nodes and their `pending` records are not written. */
  withNodes?: boolean;
  /** When false the run's `queued` record is not written. */
  withQueued?: boolean;
  /**
   * The nodes use copies of the two tasks unless this is false: a task is held by one run that has not ended, so
   * every seeded run needs tasks of its own.
   */
  freshTasks?: boolean;
};

/** A copy of a task row under a new id (no roles, criteria or dependencies): enough for a node of a seeded run. */
export function cloneTask(env: OrchEnv, taskId: string): string {
  const { db } = env.h.container;
  const row = db.prepare("SELECT * FROM tasks WHERE task_id = ?").get(taskId) as Record<string, unknown>;
  const copy = randomUUID();
  const columns = Object.keys(row).filter((column) => column !== "seq");
  db.prepare(`INSERT INTO tasks (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
    ...columns.map((column) => (column === "task_id" ? copy : (row[column] as never))),
  );
  return copy;
}

/** Snapshot content as far as the database reads it: the run's goal, policy and confirmation. */
export function snapshotContent(run: { goal: string; concurrencyLimit: number; maxRetriesPerNode: number; timeLimitMs: number | null; confirmedAt: string; planHash: string }): string {
  return JSON.stringify({
    runGoal: run.goal,
    policy: {
      concurrencyLimit: run.concurrencyLimit,
      retryPolicy: { maxRetriesPerNode: run.maxRetriesPerNode },
      timeLimitMs: run.timeLimitMs,
    },
    confirmation: { confirmed: true, confirmedAt: run.confirmedAt, planHash: run.planHash },
  });
}

const DEFAULT_RUN = {
  goal: "Goal",
  concurrencyLimit: 2,
  maxRetriesPerNode: 1,
  timeLimitMs: null,
  confirmedAt: STAMP,
  planHash: HASH,
};

/** Writes a workflow (version 1), a snapshot, a run and two required nodes the way the application will. */
export function seedRun(env: OrchEnv, overrides: SeedOverrides = {}): SeededRun {
  const { db } = env.h.container;
  const workflowId = randomUUID();
  const runId = randomUUID();
  const snapshotId = randomUUID();
  insertWorkflow(db, { workflowId, projectId: env.projectId, createdAt: STAMP });
  insertWorkflowVersion(db, {
    workflowId,
    version: 1,
    name: "Workflow",
    description: null,
    goal: "Goal",
    nodes: [],
    edges: [],
    contentHash: HASH,
    correlationId: randomUUID(),
    createdAt: STAMP,
  });
  insertRunSnapshot(db, {
    snapshotId,
    workflowId,
    workflowVersion: 1,
    projectId: env.projectId,
    contentJson: snapshotContent({ ...DEFAULT_RUN, ...overrides.run }),
    contentHash: HASH,
    planHash: HASH,
    createdAt: STAMP,
    ...overrides.snapshot,
  });
  insertRun(db, {
    runId,
    workflowId,
    workflowVersion: 1,
    projectId: env.projectId,
    snapshotId,
    ...DEFAULT_RUN,
    correlationId: randomUUID(),
    createdAt: STAMP,
    ...overrides.run,
  });
  const nodeA = randomUUID();
  const nodeB = randomUUID();
  const taskA = overrides.freshTasks !== false ? cloneTask(env, env.taskA) : env.taskA;
  const taskB = overrides.freshTasks !== false ? cloneTask(env, env.taskB) : env.taskB;
  if (overrides.withNodes !== false) {
    insertRunNode(db, {
      nodeId: nodeA,
      runId,
      nodeKey: "a",
      position: 0,
      title: "A",
      taskId: taskA,
      agentId: env.agentA,
      agentSnapshotId: env.snapshotA,
      agentRole: "owner",
      required: true,
      ...overrides.nodeA,
    });
    insertRunNode(db, {
      nodeId: nodeB,
      runId,
      nodeKey: "b",
      position: 1,
      title: "B",
      taskId: taskB,
      agentId: env.agentB,
      agentSnapshotId: env.snapshotB,
      agentRole: "owner",
      required: true,
      ...overrides.nodeB,
    });
    pendingRecord(env, nodeA);
    pendingRecord(env, nodeB);
  }
  if (overrides.withQueued !== false) queuedRecord(env, runId);
  return { workflowId, snapshotId, runId, nodeA, nodeB };
}

type RawRecord = {
  from: string | null;
  to: string;
  step: number;
  source: string;
  evidence: unknown;
  eventId: string;
  correlationId: string;
};

/**
 * Raw writers: they go straight to SQL and apply none of the TypeScript rules, so a test can show that the database
 * refuses what the application would never write. The application writes through `appendRunTransition` and
 * `appendNodeTransition`, which check the state machine first.
 */
export function rawHistoryRow(env: OrchEnv, kind: "run" | "node", id: string, record: Partial<RawRecord> & { to: string }): void {
  const table = kind === "run" ? "run_state_history" : "run_node_state_history";
  const idColumn = kind === "run" ? "run_id" : "node_id";
  const last = env.h.container.db
    .prepare(`SELECT step, to_state FROM ${table} WHERE ${idColumn} = ? ORDER BY step DESC LIMIT 1`)
    .get(id) as { step: number; to_state: string } | undefined;
  env.h.container.db
    .prepare(
      `INSERT INTO ${table} (${idColumn}, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      record.step ?? (last?.step ?? 0) + 1,
      record.from === undefined ? (last?.to_state ?? null) : record.from,
      record.to,
      record.source ?? "scheduler",
      JSON.stringify(record.evidence ?? [pendingEvidence()]),
      record.eventId ?? journalEvent(env),
      record.correlationId ?? randomUUID(),
      STAMP,
    );
}

export function queuedRecord(env: OrchEnv, runId: string): void {
  rawHistoryRow(env, "run", runId, { from: null, to: "queued", step: 1, source: "user", evidence: [verified()] });
}

export function pendingRecord(env: OrchEnv, nodeId: string): void {
  rawHistoryRow(env, "node", nodeId, { from: null, to: "pending", step: 1, source: "user", evidence: [verified()] });
}

type Options = { evidence?: EvidenceRef[]; source?: "user" | "scheduler" | "approval" | "runtime" | "recovery" };

/** Raw: moves a run to `to` whatever the state machine says (see `rawHistoryRow`). */
export function nextRunState(env: OrchEnv, runId: string, to: RunState, options: Options = {}): void {
  rawHistoryRow(env, "run", runId, { to, ...(options.source === undefined ? {} : { source: options.source }), ...(options.evidence === undefined ? {} : { evidence: options.evidence }) });
}

/** Raw: moves a node to `to` whatever the state machine says (see `rawHistoryRow`). */
export function nextNodeState(env: OrchEnv, nodeId: string, to: NodeState, options: Options = {}): void {
  rawHistoryRow(env, "node", nodeId, { to, ...(options.source === undefined ? {} : { source: options.source }), ...(options.evidence === undefined ? {} : { evidence: options.evidence }) });
}

export type WorkflowInput = {
  projectId: string;
  name: string;
  description?: string;
  goal: string;
  nodes: { key: string; title: string; taskId: string; agentId: string; agentRole: "owner" | "contributor" | "reviewer"; required: boolean }[];
  edges: { from: string; to: string }[];
};

/** build -> review: two required nodes, one edge, one agent each. */
export function definition(env: OrchEnv, overrides: Partial<WorkflowInput> = {}): WorkflowInput {
  return {
    projectId: env.projectId,
    name: "Release flow",
    goal: "Ship the release",
    nodes: [
      { key: "build", title: "Build", taskId: env.taskA, agentId: env.agentA, agentRole: "owner", required: true },
      { key: "review", title: "Review", taskId: env.taskB, agentId: env.agentB, agentRole: "owner", required: true },
    ],
    edges: [{ from: "build", to: "review" }],
    ...overrides,
  };
}

export async function createWorkflow(env: OrchEnv, overrides: Partial<WorkflowInput> = {}): Promise<WorkflowDetail> {
  const res = await command(env.h, env.auth, "workflow.create", definition(env, overrides));
  const parsed = workflowDetailResult.parse(res.body);
  if (!parsed.ok) throw new Error(`workflow.create failed: ${parsed.error.code} ${parsed.error.message}`);
  return parsed.data;
}

const workflowDetailResult = apiResultSchema(workflowDetailSchema);

export function planRequestOf(env: OrchEnv, detail: WorkflowDetail, overrides: Partial<PlanRequest> = {}): PlanRequest {
  return {
    workflowId: detail.workflow.workflowId,
    version: detail.latest.version,
    projectId: env.projectId,
    goal: "Run it for real",
    agentIds: [env.agentA, env.agentB],
    concurrencyLimit: 2,
    retryPolicy: { maxRetriesPerNode: 1 },
    ...overrides,
  };
}

export type PostOptions = { auth?: Auth | null; headers?: Record<string, string> };

export async function postPlan(env: OrchEnv, body: unknown, options: PostOptions = {}) {
  const auth = options.auth === undefined ? env.auth : options.auth;
  const res = await env.h.app.inject({
    method: "POST",
    url: "/api/workflow-plans",
    headers: {
      host: HOST_HEADER,
      "content-type": "application/json",
      ...(auth === null ? {} : { cookie: auth.cookie, "x-csrf-token": auth.csrf }),
      ...options.headers,
    },
    payload: JSON.stringify(body),
  });
  return { status: res.statusCode, body: res.json<ApiResult<PlanPreview>>(), raw: res.body };
}

export async function previewOf(env: OrchEnv, request: PlanRequest): Promise<PlanPreview> {
  const res = await postPlan(env, request);
  if (!res.body.ok) throw new Error(`plan failed: ${res.body.error.code} ${res.body.error.message}`);
  return planPreviewSchema.parse(res.body.data);
}

export function startPayload(request: PlanRequest, planHash: string, overrides: Record<string, unknown> = {}) {
  return { ...request, planHash, confirmed: true, ...overrides };
}

export function omit<T extends Record<string, unknown>, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy: Record<string, unknown> = { ...value };
  for (const key of keys) delete copy[key as string];
  return copy as Omit<T, K>;
}

/** A real run, started the way the browser does it: definition, plan, confirmed start. */
export async function startRun(env: OrchEnv, overrides: Partial<PlanRequest> = {}): Promise<RunDetail> {
  const detail = await createWorkflow(env);
  const request = planRequestOf(env, detail, overrides);
  const plan = await previewOf(env, request);
  const res = await command(env.h, env.auth, "workflow.run.start", startPayload(request, plan.planHash));
  const body = res.body;
  if (!body.ok) throw new Error(`workflow.run.start failed: ${body.error.code} ${body.error.message}`);
  return runDetailSchema.parse(body.data);
}

type NodeRow = { run_id: string; task_id: string; agent_id: string; agent_snapshot_id: string; project_id: string };

function nodeRow(env: OrchEnv, nodeId: string): NodeRow {
  return env.h.container.db
    .prepare(
      `SELECT n.run_id, n.task_id, n.agent_id, n.agent_snapshot_id, r.project_id
         FROM run_nodes n JOIN runs r ON r.run_id = n.run_id WHERE n.node_id = ?`,
    )
    .get(nodeId) as NodeRow;
}

/** A session carrying the run, task, agent and agent snapshot of a node, as the dispatch writes it. */
export function seedSession(env: OrchEnv, nodeId: string): string {
  const node = nodeRow(env, nodeId);
  const sessionId = randomUUID();
  insertSession(env.h.container.db, {
    sessionId,
    runtimeId: env.runtimeId,
    agentId: node.agent_id,
    agentSnapshotId: node.agent_snapshot_id,
    projectId: node.project_id,
    taskId: node.task_id,
    runId: node.run_id,
    createdAt: STAMP,
  });
  return sessionId;
}

/** Raw: one dispatch of a node (session + attempt, `pending`); the database decides whether it is allowed. */
/** Raw: records the user's confirmed retry of an attempt (what `workflow.node.retry` writes); the database re-checks it. */
export function authorizeRetry(env: OrchEnv, nodeId: string, previousAttemptId: string): void {
  const db = env.h.container.db;
  const known = db.prepare("SELECT 1 AS present FROM node_retry_authorizations WHERE previous_attempt_id = ?").get(previousAttemptId);
  if (known !== undefined) return;
  const state = db
    .prepare("SELECT to_state FROM node_attempt_state_history WHERE attempt_id = ? ORDER BY step DESC LIMIT 1")
    .get(previousAttemptId) as { to_state: string } | undefined;
  if (state?.to_state !== "failed" && state?.to_state !== "cancelled") return;
  const runId = (db.prepare("SELECT run_id FROM run_nodes WHERE node_id = ?").get(nodeId) as { run_id: string }).run_id;
  insertRetryAuthorization(db, {
    retryId: randomUUID(),
    runId,
    nodeId,
    previousAttemptId,
    eventId: journalEvent(env),
    correlationId: randomUUID(),
    requestedAt: STAMP,
  });
}

export function seedAttempt(env: OrchEnv, nodeId: string, sessionId: string = seedSession(env, nodeId)): { attemptId: string; sessionId: string } {
  const db = env.h.container.db;
  const last = db.prepare("SELECT attempt_id, attempt_number FROM node_attempts WHERE node_id = ? ORDER BY attempt_number DESC LIMIT 1").get(nodeId) as
    | { attempt_id: string; attempt_number: number }
    | undefined;
  const attemptId = randomUUID();
  if (last !== undefined) authorizeRetry(env, nodeId, last.attempt_id);
  insertAttempt(
    db,
    {
      attemptId,
      nodeId,
      attemptNumber: (last?.attempt_number ?? 0) + 1,
      retryOfAttemptId: last?.attempt_id ?? null,
      sessionId,
      createdAt: STAMP,
    },
    { evidence: [pendingEvidence()], eventId: journalEvent(env), correlationId: randomUUID() },
  );
  return { attemptId, sessionId };
}

export function endAttempt(env: OrchEnv, attemptId: string, to: "completed" | "failed" | "cancelled" = "completed"): void {
  appendAttemptTransition(env.h.container.db, attemptId, {
    to,
    source: "runtime",
    evidence: [verified()],
    eventId: journalEvent(env),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
}

/** Raw: gives the task one required criterion that owner evidence verified (what MOD-14 will write). */
export function rawVerifyCriteria(env: OrchEnv, taskId: string): void {
  const db = env.h.container.db;
  const existing = db.prepare("SELECT COUNT(*) AS n FROM acceptance_criteria WHERE task_id = ? AND required = 1").get(taskId) as { n: number };
  if (existing.n === 0) {
    db.prepare(
      `INSERT INTO acceptance_criteria (criterion_id, task_id, position, description, required, lifecycle, evidence_json, verified_at, created_at, updated_at)
       VALUES (?, ?, 0, 'Done', 1, 'verified', ?, ?, ?, ?)`,
    ).run(randomUUID(), taskId, JSON.stringify([verified()]), STAMP, STAMP, STAMP);
  } else {
    db.prepare("UPDATE acceptance_criteria SET lifecycle = 'verified', verified_at = ? WHERE task_id = ? AND required = 1").run(STAMP, taskId);
  }
}

/** Raw: ends the attempt of a running node, verifies its task's criteria and records the node `completed`. */
export function rawFinishNode(env: OrchEnv, nodeId: string, attemptId: string): void {
  endAttempt(env, attemptId);
  rawVerifyCriteria(env, nodeRow(env, nodeId).task_id);
  nextNodeState(env, nodeId, "completed", { evidence: [verified()] });
}

/** Raw: takes a node of a live run through queued -> running -> completed with the evidence the database asks for. */
export function rawCompleteNode(env: OrchEnv, nodeId: string): void {
  const { attemptId } = seedAttempt(env, nodeId);
  nextNodeState(env, nodeId, "queued");
  nextNodeState(env, nodeId, "running");
  rawFinishNode(env, nodeId, attemptId);
}

/** Raw: a node that is `running` with a live attempt. */
export function rawRunNode(env: OrchEnv, nodeId: string): { attemptId: string; sessionId: string } {
  const attempt = seedAttempt(env, nodeId);
  nextNodeState(env, nodeId, "queued");
  nextNodeState(env, nodeId, "running");
  return attempt;
}

/** Raw: a pause or resume that was requested, evidenced by the gate in the state it asks for, and confirmed. */
export function rawConfirmedControl(env: OrchEnv, runId: string, operation: "pause" | "resume"): string {
  const db = env.h.container.db;
  const controlId = randomUUID();
  insertControl(
    db,
    { controlId, runId, operation, eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: STAMP },
    { evidence: [pendingEvidence()], eventId: journalEvent(env) },
  );
  const gateStep = appendGateChange(db, runId, {
    to: operation === "pause" ? "closed" : "open",
    controlId,
    source: "user",
    evidence: [verified()],
    eventId: journalEvent(env),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
  appendControlOutcome(db, controlId, {
    outcome: "confirmed",
    gateStep,
    evidence: [verified()],
    eventId: journalEvent(env),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
  return controlId;
}

/** Raw: a confirmed pause, then the run `paused` (what the command does). */
export function rawPauseRun(env: OrchEnv, runId: string): string {
  const controlId = rawConfirmedControl(env, runId, "pause");
  nextRunState(env, runId, "paused", { source: "user" });
  return controlId;
}
