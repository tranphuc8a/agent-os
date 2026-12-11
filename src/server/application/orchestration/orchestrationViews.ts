import {
  RUN_DETAIL_CONTROLS_SHOWN,
  runSnapshotContentSchema,
  type NodeAttempt,
  type Run,
  type RunActiveWork,
  type RunControl,
  type RunDetail,
  type RunGate,
  type RunNode,
  type RunSnapshot,
  type RunSnapshotContent,
  type RunSnapshotSummary,
  type Workflow,
  type WorkflowDetail,
  type WorkflowVersion,
} from "../../../shared/contracts/index.js";
import { abandonableAtMs } from "../../domain/orchestration/controls.js";
import { abandonBasisOf, tasksWithUnverifiedProcess } from "./abandonFacts.js";
import { dispatchHoldOf, recoveryOf } from "../../domain/orchestration/recovery.js";
import { effectiveCause, waitingOnKeys } from "../../domain/orchestration/scheduling.js";
import { isTerminalRunState } from "../../domain/orchestration/stateMachine.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  findAbandonment,
  findLatestControl,
  findRun,
  findRunSnapshot,
  hasStopControl,
  findWorkflow,
  findWorkflowVersion,
  lifecycleOf,
  listControls,
  listRetryAuthorizedAttemptIds,
  listRunAttempts,
  listRunNodes,
  listRunStateRecords,
  listWorkflowVersionSummaries,
  readGate,
  type NewSnapshot,
  type StoredAttempt,
  type StoredControl,
  type StoredGate,
  type StoredRun,
  type StoredVersion,
  type StoredWorkflow,
} from "../../infrastructure/sqlite/orchestrationRepository.js";

export function toWorkflow(workflow: StoredWorkflow): Workflow {
  return {
    workflowId: workflow.workflowId,
    projectId: workflow.projectId,
    name: workflow.latestName,
    lifecycle: lifecycleOf(workflow),
    latestVersion: workflow.latestVersion,
    createdAt: workflow.createdAt,
    updatedAt: workflow.latestCreatedAt,
    ...(workflow.archivedAt === null ? {} : { archivedAt: workflow.archivedAt }),
  };
}

export function toVersion(version: StoredVersion): WorkflowVersion {
  return {
    workflowId: version.workflowId,
    version: version.version,
    name: version.name,
    ...(version.description === null ? {} : { description: version.description }),
    goal: version.goal,
    nodes: version.nodes,
    edges: version.edges,
    contentHash: version.contentHash,
    createdAt: version.createdAt,
  };
}

export function loadWorkflowDetail(db: Db, workflowId: string): WorkflowDetail | undefined {
  const workflow = findWorkflow(db, workflowId);
  if (workflow === undefined) return undefined;
  const latest = findWorkflowVersion(db, workflowId, workflow.latestVersion);
  if (latest === undefined) throw new Error(`workflow ${workflowId} has no latest version`);
  return { workflow: toWorkflow(workflow), latest: toVersion(latest), versions: listWorkflowVersionSummaries(db, workflowId) };
}

export function toRun(run: StoredRun): Run {
  return {
    runId: run.runId,
    workflowId: run.workflowId,
    workflowVersion: run.workflowVersion,
    projectId: run.projectId,
    snapshotId: run.snapshotId,
    goal: run.goal,
    status: run.status,
    concurrencyLimit: run.concurrencyLimit,
    retryPolicy: { maxRetriesPerNode: run.maxRetriesPerNode },
    timeLimitMs: run.timeLimitMs,
    confirmedAt: run.confirmedAt,
    planHash: run.planHash,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    evidence: run.evidence,
  };
}

function parseSnapshot(stored: NewSnapshot): RunSnapshot {
  const content: RunSnapshotContent = runSnapshotContentSchema.parse(JSON.parse(stored.contentJson));
  return {
    snapshotId: stored.snapshotId,
    workflowId: stored.workflowId,
    workflowVersion: stored.workflowVersion,
    projectId: stored.projectId,
    createdAt: stored.createdAt,
    contentHash: stored.contentHash,
    planHash: stored.planHash,
    content,
  };
}

export function loadRunSnapshot(db: Db, snapshotId: string): RunSnapshot | undefined {
  const stored = findRunSnapshot(db, snapshotId);
  return stored === undefined ? undefined : parseSnapshot(stored);
}

const summaryOf = (snapshot: RunSnapshot): RunSnapshotSummary => ({
  snapshotId: snapshot.snapshotId,
  workflowId: snapshot.workflowId,
  workflowVersion: snapshot.workflowVersion,
  createdAt: snapshot.createdAt,
  contentHash: snapshot.contentHash,
  planHash: snapshot.planHash,
  agentSnapshotIds: snapshot.content.agents.map((agent) => agent.agentSnapshotId),
  policy: snapshot.content.policy,
  capabilityEvidence: snapshot.content.capabilityEvidence.map((runtime) => ({
    runtimeId: runtime.runtimeId,
    found: runtime.found,
    ...(runtime.lifecycle === undefined ? {} : { lifecycle: runtime.lifecycle }),
    capabilities: runtime.capabilities,
  })),
});

export const toAttempt = (attempt: StoredAttempt): NodeAttempt => ({
  attemptId: attempt.attemptId,
  nodeId: attempt.nodeId,
  attemptNumber: attempt.attemptNumber,
  retryOfAttemptId: attempt.retryOfAttemptId,
  sessionId: attempt.sessionId,
  state: attempt.state,
  createdAt: attempt.createdAt,
  updatedAt: attempt.updatedAt,
  evidence: attempt.evidence,
});

export const toControl = (control: StoredControl): RunControl => ({
  controlId: control.controlId,
  runId: control.runId,
  operation: control.operation,
  origin: control.origin,
  outcome: control.outcome,
  ...(control.outcome === "confirmed" ? { gateState: control.operation === "resume" ? "open" : "closed" } : {}),
  requestedAt: control.requestedAt,
  updatedAt: control.updatedAt,
  ...(control.reason === undefined ? {} : { reason: control.reason }),
  evidence: control.evidence,
});

export const toGate = (gate: StoredGate): RunGate => ({
  state: gate.state,
  ...(gate.since === undefined ? {} : { since: gate.since }),
  evidence: gate.evidence,
});

export function loadRunDetail(db: Db, runId: string): RunDetail | undefined {
  const run = findRun(db, runId);
  if (run === undefined) return undefined;
  const snapshot = loadRunSnapshot(db, run.snapshotId);
  if (snapshot === undefined) throw new Error(`run ${runId} has no snapshot`);
  const edges = snapshot.content.dependencyGraph.edges;
  const attempts = listRunAttempts(db, runId);
  const authorizedRetries = listRetryAuthorizedAttemptIds(db, runId);
  const gate = readGate(db, runId);
  const storedNodes = listRunNodes(db, runId);
  const byKey = new Map(
    storedNodes.map((node) => {
      const own = attempts.filter((attempt) => attempt.nodeId === node.nodeId);
      const latest = own[own.length - 1];
      return [node.nodeKey, { key: node.nodeKey, taskId: node.taskId, state: node.state, ...(latest === undefined ? {} : { attempt: { state: latest.state } }) }] as const;
    }),
  );
  const idByKey = new Map(storedNodes.map((node) => [node.nodeKey, node.nodeId] as const));
  const nodes: RunNode[] = storedNodes.map((node) => {
    const own = attempts.filter((attempt) => attempt.nodeId === node.nodeId);
    const latest = own[own.length - 1];
    const dependsOn = edges.filter((edge) => edge.to === node.nodeKey).map((edge) => edge.from).sort();
    const cause = effectiveCause({
      state: node.state,
      ...(node.cause === undefined ? {} : { cause: node.cause }),
      ...(latest === undefined
        ? {}
        : {
            attempt: {
              attemptNumber: latest.attemptNumber,
              state: latest.state,
              ...(latest.reason === undefined ? {} : { reasonCode: latest.reason }),
            },
          }),
    });
    return {
      nodeId: node.nodeId,
      runId: node.runId,
      key: node.nodeKey,
      position: node.position,
      title: node.title,
      taskId: node.taskId,
      agentId: node.agentId,
      agentSnapshotId: node.agentSnapshotId,
      agentRole: node.agentRole,
      required: node.required,
      dependsOn,
      waitingOn: waitingOnKeys({ state: node.state, dependsOn }, byKey).flatMap((key) => idByKey.get(key) ?? []),
      state: node.state,
      updatedAt: node.updatedAt,
      ...(cause === undefined ? {} : { cause }),
      attempts: own.map(toAttempt),
      retriesUsed: Math.max(0, own.length - 1),
      retryAuthorized: latest !== undefined && authorizedRetries.has(latest.attemptId),
      ...(latest === undefined ? {} : { currentAttemptId: latest.attemptId, sessionId: latest.sessionId }),
    };
  });
  const activeWork: RunActiveWork[] = nodes.flatMap((node) =>
    node.attempts
      .filter((attempt) => attempt.state === "pending" || attempt.state === "running")
      .map((attempt) => ({
        nodeId: node.nodeId,
        nodeKey: node.key,
        nodeState: node.state,
        attemptId: attempt.attemptId,
        attemptState: attempt.state,
        sessionId: attempt.sessionId,
      })),
  );
  const latestControl = findLatestControl(db, runId);
  const nodeAttempts = storedNodes.map((node) => {
    const latest = attempts.filter((attempt) => attempt.nodeId === node.nodeId).at(-1);
    return {
      key: node.nodeKey,
      retryAuthorized: latest !== undefined && authorizedRetries.has(latest.attemptId),
      ...(latest === undefined ? {} : { attempt: { state: latest.state, attemptNumber: latest.attemptNumber, ...(latest.reason === undefined ? {} : { reasonCode: latest.reason }) } }),
    };
  });
  const abandonableAt = abandonableAtMs(abandonBasisOf(db, run));
  const earlier = isTerminalRunState(run.status) ? new Map<string, string>() : tasksWithUnverifiedProcess(db, storedNodes.map((node) => node.taskId), { excludeRunId: runId });
  const recovery = recoveryOf({
    earlierProcessUnverified: storedNodes.filter((node) => earlier.has(node.taskId)).map((node) => node.nodeKey),
    nodes: nodeAttempts,
    hold: isTerminalRunState(run.status) ? undefined : dispatchHoldOf(latestControl, nodeAttempts),
    abandoned: findAbandonment(db, runId) !== undefined,
    hasStop: hasStopControl(db, runId),
    ...(abandonableAt === undefined ? {} : { abandonableAt: new Date(abandonableAt).toISOString() }),
  });
  return {
    run: toRun(run),
    snapshot: summaryOf(snapshot),
    nodes,
    history: listRunStateRecords(db, runId).map((record) => ({ ...record, evidence: [...record.evidence] })),
    gate: toGate(gate),
    controls: listControls(db, runId, { limit: RUN_DETAIL_CONTROLS_SHOWN }).map((control) => toControl(control)),
    activeWork,
    recovery,
  };
}
