import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_EVENT_SOURCE,
  ORCHESTRATION_EVENT_TYPES as EVENTS,
  type EvidenceRef,
  type NodeCause,
  type RunCause,
  type RunState,
} from "../../../shared/contracts/index.js";
import type { DispatchHold } from "../../domain/orchestration/recovery.js";
import { planNext, describeCause, nodeStepsTo, runStepsTo, sameNodeCause, type NodeStep, type Plan } from "../../domain/orchestration/scheduling.js";
import { verifyCompletion, verifyNodeCompletion, type VerifiedNodeCompletion } from "../../domain/orchestration/stateMachine.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  appendAttemptTransition,
  appendBlockerNote,
  appendNodeTransition,
  appendRunTransition,
  insertAttempt,
  type StoredAttempt,
  type StoredRunNode,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";
import { getLiveGrant, getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { withTransaction, type Tx, type UnitOfWorkDeps } from "../unitOfWork.js";
import { appendOrchestrationEvent, type OrchestrationContext } from "./orchestrationSupport.js";
import { loadRunFacts, type LoadedRun } from "./schedulerFacts.js";
import type { SchedulerPorts } from "./schedulerPorts.js";

/**
 * `stalled`: the node was asked about and cannot go on now (a refusal, written as a cause when it is new); the pass
 * leaves it alone and the scheduler asks again only on a signal or after its backoff. `progressed` may name the node
 * that was dispatched, whose backoff (if any) is over.
 */
export type StepResult = { kind: "idle" } | { kind: "progressed"; dispatchedNodeKey?: string } | { kind: "stalled"; nodeKey: string };

type StepEnv = { tx: Tx; ctx: OrchestrationContext; ports: SchedulerPorts; loaded: LoadedRun; at: string };

const verifiedOwner = (at: string, eventId: string): EvidenceRef => ({
  source: ORCHESTRATION_EVENT_SOURCE,
  occurredAt: at,
  eventId,
  status: "verified",
});

function announce(
  env: StepEnv,
  eventType: string,
  payload: Record<string, string | number | boolean | string[] | null>,
): { eventId: string; owner: EvidenceRef } {
  const eventId = randomUUID();
  appendOrchestrationEvent(env.tx, env.ctx, "run", env.loaded.run.runId, eventType, payload, eventId);
  return { eventId, owner: verifiedOwner(env.at, eventId) };
}

function nodeOf(env: StepEnv, key: string): StoredRunNode {
  const node = env.loaded.storedNodes.find((candidate) => candidate.nodeKey === key);
  if (node === undefined) throw new Error(`the plan names unknown node ${key}`);
  return node;
}

type Written = { source: "scheduler" | "runtime"; evidence: readonly EvidenceRef[]; eventId: string };

function writeNodeSteps(env: StepEnv, node: StoredRunNode, steps: readonly NodeStep[], written: Written, proof?: VerifiedNodeCompletion): void {
  for (const step of steps) {
    appendNodeTransition(
      env.tx.db,
      node.nodeId,
      {
        to: step.to,
        source: written.source,
        evidence: written.evidence,
        ...(step.cause === undefined ? {} : { cause: step.cause, reason: describeCause(step.cause) }),
        eventId: written.eventId,
        correlationId: env.ctx.correlationId,
        occurredAt: env.at,
      },
      proof,
    );
  }
}

function writeRunSteps(
  env: StepEnv,
  steps: readonly { to: RunState; cause?: RunCause }[],
  evidence: readonly EvidenceRef[],
  eventId: string,
  completion?: Parameters<typeof appendRunTransition>[3],
): void {
  for (const step of steps) {
    appendRunTransition(
      env.tx.db,
      env.loaded.run.runId,
      {
        to: step.to,
        source: "scheduler",
        evidence,
        ...(step.cause === undefined ? {} : { cause: step.cause }),
        eventId,
        correlationId: env.ctx.correlationId,
        occurredAt: env.at,
      },
      step.to === "completed" ? completion : undefined,
    );
  }
}

function attemptOf(env: StepEnv, attemptId: string): StoredAttempt {
  const attempt = env.loaded.attempts.find((candidate) => candidate.attemptId === attemptId);
  if (attempt === undefined) throw new Error(`the plan names unknown attempt ${attemptId}`);
  return attempt;
}

function settleAttempt(env: StepEnv, plan: Extract<Plan, { kind: "settle_attempt" }>): StepResult {
  const node = nodeOf(env, plan.nodeKey);
  const attempt = attemptOf(env, plan.attemptId);
  const session = env.ports.observation.observe(attempt.sessionId);
  const { eventId, owner } = announce(env, EVENTS.attemptStateChanged, {
    runId: env.loaded.run.runId,
    nodeKey: plan.nodeKey,
    attemptId: attempt.attemptId,
    attemptNumber: attempt.attemptNumber,
    from: attempt.state,
    to: plan.attemptTo,
    ...(plan.attemptReasonCode === undefined ? {} : { reasonCode: plan.attemptReasonCode }),
  });
  const evidence = [owner, ...(session?.evidence ?? [])];
  const last = plan.nodeSteps.at(-1);
  const completing = plan.completesNode && last?.to === "completed";
  const before = completing ? plan.nodeSteps.slice(0, -1) : plan.nodeSteps;
  writeNodeSteps(env, node, before, { source: "runtime", evidence, eventId });
  appendAttemptTransition(env.tx.db, attempt.attemptId, {
    to: plan.attemptTo,
    source: "runtime",
    evidence,
    ...(plan.attemptReasonCode === undefined ? {} : { reason: plan.attemptReasonCode }),
    eventId,
    correlationId: env.ctx.correlationId,
    occurredAt: env.at,
  });
  if (completing && last !== undefined) completeNode(env, node, [last], eventId, owner);
  return { kind: "progressed" };
}

function completeNode(env: StepEnv, node: StoredRunNode, steps: readonly NodeStep[], eventId: string, owner: EvidenceRef): void {
  const acceptance = env.ports.acceptance.read(node.taskId);
  const verdict = verifyNodeCompletion({
    attemptState: "completed",
    acceptanceVerified: acceptance.verified,
    acceptanceEvidence: acceptance.evidence,
  });
  if (!verdict.ok) throw new Error(`the plan completes node ${node.nodeKey} without proof: ${verdict.missing}`);
  writeNodeSteps(env, node, steps, { source: "runtime", evidence: [owner, ...acceptance.evidence], eventId }, verdict.proof);
}

function followSession(env: StepEnv, plan: Extract<Plan, { kind: "follow_session" }>): StepResult {
  const node = nodeOf(env, plan.nodeKey);
  const attempt = attemptOf(env, plan.attemptId);
  const session = env.ports.observation.observe(attempt.sessionId);
  const { eventId, owner } = announce(env, EVENTS.attemptStateChanged, {
    runId: env.loaded.run.runId,
    nodeKey: plan.nodeKey,
    attemptId: attempt.attemptId,
    attemptNumber: attempt.attemptNumber,
    from: attempt.state,
    to: plan.attemptTo ?? attempt.state,
  });
  const evidence = [owner, ...(session?.evidence ?? [])];
  if (plan.attemptTo !== undefined) {
    appendAttemptTransition(env.tx.db, attempt.attemptId, {
      to: plan.attemptTo,
      source: "runtime",
      evidence,
      eventId,
      correlationId: env.ctx.correlationId,
      occurredAt: env.at,
    });
  }
  writeNodeSteps(env, node, plan.nodeSteps, { source: "runtime", evidence, eventId });
  return { kind: "progressed" };
}

function completeLateNode(env: StepEnv, plan: Extract<Plan, { kind: "complete_node" }>): StepResult {
  const node = nodeOf(env, plan.nodeKey);
  const { eventId, owner } = announce(env, EVENTS.nodeStateChanged, {
    runId: env.loaded.run.runId,
    nodeKey: plan.nodeKey,
    from: node.state,
    to: "completed",
  });
  const steps = plan.nodeSteps;
  const last = steps.at(-1);
  if (last === undefined) return { kind: "idle" };
  writeNodeSteps(env, node, steps.slice(0, -1), { source: "scheduler", evidence: [owner], eventId });
  completeNode(env, node, [last], eventId, owner);
  return { kind: "progressed" };
}

function blockNode(env: StepEnv, nodeKey: string, cause: NodeCause): StepResult {
  const node = nodeOf(env, nodeKey);
  if (node.state === "blocked") return noteBlocker(env, node, cause);
  const steps = nodeStepsTo(node.state, "blocked", cause);
  if (steps === undefined || steps.length === 0) return { kind: "stalled", nodeKey };
  const { eventId, owner } = announce(env, EVENTS.nodeStateChanged, {
    runId: env.loaded.run.runId,
    nodeKey,
    from: node.state,
    to: "blocked",
    cause: cause.kind,
    ...(cause.code === undefined ? {} : { code: cause.code }),
  });
  writeNodeSteps(env, node, steps, { source: "scheduler", evidence: [owner], eventId });
  return { kind: "progressed" };
}

/**
 * A node that is blocked already was asked again and answered with a cause: the same answer writes nothing (no state
 * change, no event), a different one is appended to the node's notes of that blocked state (the table has no
 * blocked -> blocked), so the history grows with what changed and never with how often it was asked.
 */
function noteBlocker(env: StepEnv, node: StoredRunNode, cause: NodeCause): StepResult {
  if (sameNodeCause(node.cause, cause)) return { kind: "stalled", nodeKey: node.nodeKey };
  const { eventId } = announce(env, EVENTS.nodeBlockerChanged, {
    runId: env.loaded.run.runId,
    nodeKey: node.nodeKey,
    cause: cause.kind,
    ...(cause.code === undefined ? {} : { code: cause.code }),
  });
  appendBlockerNote(env.tx.db, node.nodeId, { cause, eventId, correlationId: env.ctx.correlationId, occurredAt: env.at });
  return { kind: "stalled", nodeKey: node.nodeKey };
}

/** Plan-level facts that must still hold at the moment of the dispatch; a code names the one that does not. */
function planFactChanged(db: Db, env: StepEnv, node: StoredRunNode): string | undefined {
  const { run } = env.loaded;
  const project = getProject(db, run.projectId);
  if (project === undefined || project.lifecycle === "archived") return "PROJECT_NOT_USABLE";
  if (getLiveGrant(db, run.projectId)?.lifecycle !== "granted") return "WORKSPACE_GRANT_NOT_GRANTED";
  const agent = findAgent(db, node.agentId);
  if (agent === undefined || agent.lifecycle !== "active") return "AGENT_NOT_ACTIVE";
  return undefined;
}

function dispatch(env: StepEnv, nodeKey: string): StepResult {
  const { run } = env.loaded;
  const node = nodeOf(env, nodeKey);
  const refuse = (cause: NodeCause): StepResult => {
    // A node waiting for its retry has no way to `blocked` (the table passes through `running`, which needs a live
    // attempt): it stays as it is and is asked again on a signal or after the backoff.
    if (node.state !== "waiting") blockNode(env, nodeKey, cause);
    return { kind: "stalled", nodeKey };
  };
  const changed = planFactChanged(env.tx.db, env, node);
  if (changed !== undefined) return refuse({ kind: "dispatch_refused", code: changed });

  const outcome = env.ports.dispatch.startForRun(env.tx, env.ctx, {
    runId: run.runId,
    nodeId: node.nodeId,
    taskId: node.taskId,
    projectId: run.projectId,
    agentId: node.agentId,
    agentSnapshotId: node.agentSnapshotId,
  });
  if (outcome.kind === "refused") return refuse({ kind: "dispatch_refused", code: outcome.code });
  if (outcome.kind === "approval") return refuse({ kind: "approval_pending", approvalId: outcome.approvalId });

  const previous = env.loaded.attempts.filter((attempt) => attempt.nodeId === node.nodeId).at(-1);
  const attemptId = randomUUID();
  const attemptNumber = (previous?.attemptNumber ?? 0) + 1;
  const { eventId, owner } = announce(env, EVENTS.attemptDispatched, {
    runId: run.runId,
    nodeKey,
    attemptId,
    attemptNumber,
    sessionId: outcome.sessionId,
  });
  // The run goes to `running` with the dispatch (never because a node merely looks ready), and before the attempt:
  // the database accepts an attempt only for a queued or running run.
  if (run.status === "queued" || run.status === "waiting") {
    const runSteps = runStepsTo(run.status, "running", { kind: "work_available" });
    if (runSteps !== undefined) writeRunSteps(env, runSteps, [owner], eventId);
  }
  insertAttempt(
    env.tx.db,
    { attemptId, nodeId: node.nodeId, attemptNumber, retryOfAttemptId: previous?.attemptId ?? null, sessionId: outcome.sessionId, createdAt: env.at },
    { evidence: [owner, ...outcome.evidence], eventId, correlationId: env.ctx.correlationId },
  );
  const steps = nodeStepsTo(node.state, "queued");
  if (steps === undefined) throw new Error(`node ${nodeKey} cannot be queued from ${node.state}`);
  writeNodeSteps(env, node, steps, { source: "scheduler", evidence: [owner], eventId });
  return { kind: "progressed", dispatchedNodeKey: nodeKey };
}

function completeRun(env: StepEnv, plan: Extract<Plan, { kind: "complete_run" }>): StepResult {
  const { run, facts, storedNodes } = env.loaded;
  const verdict = verifyCompletion(
    storedNodes.map((node) => ({
      key: node.nodeKey,
      required: node.required,
      state: node.state,
      evidence: node.evidence,
      acceptanceVerified: facts.nodes.find((candidate) => candidate.key === node.nodeKey)?.acceptanceVerified ?? false,
    })),
  );
  if (!verdict.ok) return { kind: "idle" };
  const steps = runStepsTo(run.status, "completed", { kind: "completed_required_nodes" });
  if (steps === undefined) return { kind: "idle" };
  const { eventId, owner } = announce(env, EVENTS.runStateChanged, {
    runId: run.runId,
    from: run.status,
    to: "completed",
    lifecycle: "completed",
  });
  for (const key of plan.cancelNodeKeys) {
    const node = nodeOf(env, key);
    const cancel = nodeStepsTo(node.state, "cancelled", { kind: "not_needed" });
    if (cancel !== undefined) writeNodeSteps(env, node, cancel, { source: "scheduler", evidence: [owner], eventId });
  }
  writeRunSteps(env, steps, [owner], eventId, verdict.proof);
  return { kind: "progressed" };
}

function settleRun(env: StepEnv, plan: Extract<Plan, { kind: "settle_run" }>): StepResult {
  const { run } = env.loaded;
  const steps = runStepsTo(run.status, plan.to, plan.cause);
  if (steps === undefined || steps.length === 0) return { kind: "idle" };
  const { eventId, owner } = announce(env, EVENTS.runStateChanged, {
    runId: run.runId,
    from: run.status,
    to: plan.to,
    lifecycle: plan.to,
  });
  writeRunSteps(env, steps, [owner], eventId);
  return { kind: "progressed" };
}

/**
 * One planned step for one run, decided AND written in a single transaction. The facts are read inside it, so the
 * claim on a dispatch (the concurrency limit, the open gate, the live run, a node that has no live attempt) is checked
 * against exactly what this transaction then writes, and the database re-checks all of it with its own constraints.
 */
export function runSchedulerStep(
  uow: UnitOfWorkDeps,
  ports: SchedulerPorts,
  runId: string,
  skip: ReadonlySet<string>,
  clock: () => number,
  hold?: DispatchHold,
): StepResult {
  return withTransaction(uow, (tx): StepResult => {
    const loaded = loadRunFacts(tx.db, ports, runId, hold);
    if (loaded === undefined) return { kind: "idle" };
    const plan = planNext(loaded.facts, skip);
    if (plan.kind === "none") return { kind: "idle" };
    const at = new Date(clock()).toISOString();
    const env: StepEnv = { tx, ctx: { now: () => at, correlationId: randomUUID() }, ports, loaded, at };
    switch (plan.kind) {
      case "settle_attempt":
        return settleAttempt(env, plan);
      case "follow_session":
        return followSession(env, plan);
      case "complete_node":
        return completeLateNode(env, plan);
      case "block_node":
        return blockNode(env, plan.nodeKey, plan.cause);
      case "dispatch":
        return dispatch(env, plan.nodeKey);
      case "complete_run":
        return completeRun(env, plan);
      case "settle_run":
        return settleRun(env, plan);
    }
  });
}
