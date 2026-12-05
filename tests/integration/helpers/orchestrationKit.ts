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
  insertNodeStateRecord,
  insertRun,
  insertRunNode,
  insertRunSnapshot,
  insertRunStateRecord,
  insertWorkflow,
  insertWorkflowVersion,
  type NewRun,
  type NewRunNode,
  type NewSnapshot,
} from "../../../src/server/infrastructure/sqlite/orchestrationRepository.js";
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

export async function setupOrchestration(options: HarnessOptions = {}): Promise<OrchEnv> {
  const h = await startHarness(options);
  const auth = await h.login();
  const projectId = seedProject(h);
  const otherProjectId = seedProject(h);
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
};

const contentJson = JSON.stringify({ nodes: [], edges: [] });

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
    contentJson,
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
    goal: "Goal",
    concurrencyLimit: 2,
    maxRetriesPerNode: 1,
    timeLimitMs: null,
    confirmedAt: STAMP,
    planHash: HASH,
    correlationId: randomUUID(),
    createdAt: STAMP,
    ...overrides.run,
  });
  const nodeA = randomUUID();
  const nodeB = randomUUID();
  if (overrides.withQueued !== false) queuedRecord(env, runId);
  if (overrides.withNodes !== false) {
    insertRunNode(db, {
      nodeId: nodeA,
      runId,
      nodeKey: "a",
      position: 0,
      title: "A",
      taskId: env.taskA,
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
      taskId: env.taskB,
      agentId: env.agentB,
      agentSnapshotId: env.snapshotB,
      agentRole: "owner",
      required: true,
      ...overrides.nodeB,
    });
    pendingRecord(env, nodeA);
    pendingRecord(env, nodeB);
  }
  return { workflowId, snapshotId, runId, nodeA, nodeB };
}

export function queuedRecord(env: OrchEnv, runId: string): void {
  insertRunStateRecord(env.h.container.db, runId, {
    from: null,
    to: "queued",
    step: 1,
    source: "user",
    evidence: [verified()],
    eventId: randomUUID(),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
}

export function pendingRecord(env: OrchEnv, nodeId: string): void {
  insertNodeStateRecord(env.h.container.db, nodeId, {
    from: null,
    to: "pending",
    step: 1,
    source: "user",
    evidence: [verified()],
    eventId: randomUUID(),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
}

export function nextRunState(
  env: OrchEnv,
  runId: string,
  to: RunState,
  options: { evidence?: EvidenceRef[]; source?: "user" | "scheduler" | "approval" | "runtime" | "recovery" } = {},
): void {
  const { db } = env.h.container;
  const last = db
    .prepare("SELECT step, to_state FROM run_state_history WHERE run_id = ? ORDER BY step DESC LIMIT 1")
    .get(runId) as { step: number; to_state: RunState };
  insertRunStateRecord(db, runId, {
    from: last.to_state,
    to,
    step: last.step + 1,
    source: options.source ?? "scheduler",
    evidence: options.evidence ?? [pendingEvidence()],
    eventId: randomUUID(),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
}

export function nextNodeState(
  env: OrchEnv,
  nodeId: string,
  to: NodeState,
  options: { evidence?: EvidenceRef[]; source?: "user" | "scheduler" | "approval" | "runtime" | "recovery" } = {},
): void {
  const { db } = env.h.container;
  const last = db
    .prepare("SELECT step, to_state FROM run_node_state_history WHERE node_id = ? ORDER BY step DESC LIMIT 1")
    .get(nodeId) as { step: number; to_state: NodeState };
  insertNodeStateRecord(db, nodeId, {
    from: last.to_state,
    to,
    step: last.step + 1,
    source: options.source ?? "scheduler",
    evidence: options.evidence ?? [pendingEvidence()],
    eventId: randomUUID(),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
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
