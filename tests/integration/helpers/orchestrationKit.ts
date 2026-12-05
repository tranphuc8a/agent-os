import { randomUUID } from "node:crypto";
import type { EvidenceRef, NodeState, RunState } from "../../../src/shared/contracts/index.js";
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
import { createAgent, snapshotNow } from "./agentsKit.js";
import { startHarness, type Auth, type Harness, type HarnessOptions } from "./harness.js";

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
  const agentA = (await createAgent(h, auth, { name: "Agent A" })).agentId;
  const agentB = (await createAgent(h, auth, { name: "Agent B" })).agentId;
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
