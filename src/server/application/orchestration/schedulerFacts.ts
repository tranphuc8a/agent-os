import type { NodeCause, RunSnapshot } from "../../../shared/contracts/index.js";
import { isStopUnsettled } from "../../domain/orchestration/controls.js";
import { dispatchHoldOf, type DispatchHold } from "../../domain/orchestration/recovery.js";
import type { AttemptFacts, NodeFacts, RunFacts } from "../../domain/orchestration/scheduling.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  countActiveAttempts,
  findLatestControl,
  findRun,
  listRetryAuthorizedAttemptIds,
  listRunAttempts,
  listRunNodes,
  readGate,
  type StoredAttempt,
  type StoredRun,
  type StoredRunNode,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { loadRunSnapshot } from "./orchestrationViews.js";
import type { SchedulerPorts } from "./schedulerPorts.js";

export type LoadedRun = {
  run: StoredRun;
  snapshot: RunSnapshot;
  facts: RunFacts;
  storedNodes: readonly StoredRunNode[];
  attempts: readonly StoredAttempt[];
};

function attemptFacts(attempt: StoredAttempt | undefined, ports: SchedulerPorts): AttemptFacts | undefined {
  if (attempt === undefined) return undefined;
  const live = attempt.state === "pending" || attempt.state === "running";
  const session = live ? ports.observation.observe(attempt.sessionId) : undefined;
  return {
    attemptId: attempt.attemptId,
    attemptNumber: attempt.attemptNumber,
    state: attempt.state,
    ...(attempt.reason === undefined ? {} : { reasonCode: attempt.reason }),
    ...(session === undefined ? {} : { session }),
  };
}

const approvalIdOf = (cause: NodeCause | undefined): string | undefined =>
  cause?.kind === "approval_pending" ? cause.approvalId : undefined;

/**
 * Everything the planner needs about one run, read from stored state through the ports; nothing is cached, so a
 * caller that reads it inside a transaction plans on exactly what that transaction will write against.
 */
export function loadRunFacts(db: Db, ports: SchedulerPorts, runId: string, holdOverride?: DispatchHold): LoadedRun | undefined {
  const run = findRun(db, runId);
  if (run === undefined) return undefined;
  const snapshot = loadRunSnapshot(db, run.snapshotId);
  if (snapshot === undefined) throw new Error(`run ${runId} has no snapshot`);
  const storedNodes = listRunNodes(db, runId);
  const attempts = listRunAttempts(db, runId);
  const authorizedRetries = listRetryAuthorizedAttemptIds(db, runId);
  const edges = snapshot.content.dependencyGraph.edges;
  const inside = new Set(storedNodes.map((node) => node.taskId));
  const nodes: NodeFacts[] = storedNodes.map((node) => {
    const latest = attempts.filter((attempt) => attempt.nodeId === node.nodeId).at(-1);
    const acceptance = ports.acceptance.read(node.taskId);
    const attempt = attemptFacts(latest, ports);
    const approvalId = approvalIdOf(node.cause);
    const approval = approvalId === undefined ? undefined : ports.approvals.stateOf(approvalId);
    return {
      nodeId: node.nodeId,
      key: node.nodeKey,
      taskId: node.taskId,
      position: node.position,
      required: node.required,
      state: node.state,
      ...(node.cause === undefined ? {} : { cause: node.cause }),
      dependsOn: edges.filter((edge) => edge.to === node.nodeKey).map((edge) => edge.from),
      ...(attempt === undefined ? {} : { attempt }),
      acceptanceVerified: acceptance.verified,
      externals: ports.prerequisites.externalsOf(node.taskId, inside),
      ...(approval === undefined ? {} : { approval }),
      ...(latest !== undefined && authorizedRetries.has(latest.attemptId) ? { retryAuthorized: true } : {}),
    };
  });
  const gate = readGate(db, runId);
  const latestControl = findLatestControl(db, runId);
  const hold = holdOverride ?? dispatchHoldOf(latestControl, nodes);
  return {
    run,
    snapshot,
    storedNodes,
    attempts,
    facts: {
      runState: run.status,
      gate: gate.state,
      concurrencyLimit: run.concurrencyLimit,
      activeAttempts: countActiveAttempts(db, runId),
      ending: isStopUnsettled(latestControl),
      ...(hold === undefined ? {} : { hold }),
      nodes,
    },
  };
}
