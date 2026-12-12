import { APPROVAL_ERROR_CODES, SESSION_ERROR_CODES } from "../../../shared/contracts/index.js";
import type {
  AttemptState,
  DependencyLifecycle,
  DispatchGateState,
  EvidenceRef,
  NodeCause,
  NodeState,
  RunCause,
  RunState,
  SessionLifecycle,
} from "../../../shared/contracts/index.js";
import { holdAllows, isLostOnRestart, type DispatchHold } from "./recovery.js";
import { isTerminalRunState, nodePath, runPath } from "./stateMachine.js";

/** What the session owner (MOD-05) says about the session of an attempt; read from its stored lifecycle, never from output text. */
export type SessionObservation = {
  lifecycle: SessionLifecycle;
  failureCode?: string;
  /** The transition into this lifecycle carries at least one verified evidence item. */
  verified: boolean;
  /** The evidence of that transition, as the session owner stored it. */
  evidence: readonly EvidenceRef[];
  /** Set when the `stopped` was asked for (a stop of the user, of a run, a shutdown): it is not an end of the work. */
  stopReason?: string;
};

export type AttemptFacts = {
  attemptId: string;
  attemptNumber: number;
  state: AttemptState;
  /** The stable code recorded with the attempt's current state (why it failed or was cancelled). */
  reasonCode?: string;
  session?: SessionObservation;
};

export type ExternalFact = { taskId: string; lifecycle: DependencyLifecycle };

export type NodeFacts = {
  nodeId: string;
  key: string;
  taskId: string;
  position: number;
  required: boolean;
  state: NodeState;
  /** Recorded with the transition into the node's current state. */
  cause?: NodeCause;
  /** Keys of the nodes that must be completed first (workflow edges and task dependencies of the snapshot). */
  dependsOn: readonly string[];
  /** The node's latest attempt. */
  attempt?: AttemptFacts;
  /** MOD-04's verdict on the task's required acceptance criteria. */
  acceptanceVerified: boolean;
  /** MOD-04 prerequisites of the task that are outside the workflow. */
  externals: readonly ExternalFact[];
  /**
   * What MOD-09 says about the approval named by an `approval_pending` cause (`closed`: denied, expired, cancelled,
   * consumed by another dispatch); `undefined` when the approval cannot be found.
   */
  approval?: "pending" | "approved" | "closed";
  /** The user confirmed a retry of the node's latest (failed or cancelled) attempt and no attempt has been made from it yet. */
  retryAuthorized?: boolean;
};

export type RunFacts = {
  runState: RunState;
  gate: DispatchGateState;
  concurrencyLimit: number;
  /** Attempts that are `pending` or `running`, counted by the database's own claim table. */
  activeAttempts: number;
  /**
   * A stop of the run (the user's, or the time limit's) has no verdict yet. The run is on its way to `cancelled` or
   * `failed`, so nothing completes meanwhile: not a node, not the run (the end the user or the limit asked for wins,
   * and it is confirmed only by evidence).
   */
  ending?: boolean;
  /**
   * Why nothing new is dispatched on the scheduler's own initiative (see `DispatchHold`): a control without a verdict, a
   * node lost on a restart that the user has not retried, or the startup recovery pass. Evidence is still followed.
   */
  hold?: DispatchHold;
  nodes: readonly NodeFacts[];
};

export type NodeStep = { to: NodeState; cause?: NodeCause };

export type Plan =
  | { kind: "none" }
  /** An attempt reached the end its session reported, and the node follows (possibly to `completed`). */
  | {
      kind: "settle_attempt";
      nodeKey: string;
      attemptId: string;
      attemptTo: AttemptState;
      attemptReasonCode?: string;
      nodeSteps: readonly NodeStep[];
      completesNode: boolean;
    }
  /** The session lives on: the attempt and node mirror it (running, or waiting for input). */
  | { kind: "follow_session"; nodeKey: string; attemptId: string; attemptTo?: AttemptState; nodeSteps: readonly NodeStep[] }
  /** The attempt ended earlier and the node waited for acceptance evidence that is verified now. */
  | { kind: "complete_node"; nodeKey: string; nodeSteps: readonly NodeStep[] }
  | { kind: "block_node"; nodeKey: string; cause: NodeCause }
  | { kind: "dispatch"; nodeKey: string }
  | { kind: "complete_run"; cancelNodeKeys: readonly string[] }
  | { kind: "settle_run"; to: RunState; cause?: RunCause };

export const REEVALUABLE_BLOCK_KINDS: readonly NodeCause["kind"][] = [
  "prerequisite_failed",
  "prerequisite_blocked",
  "prerequisite_cancelled",
  "external_prerequisite",
];

const isActiveAttempt = (attempt: AttemptFacts): boolean => attempt.state === "pending" || attempt.state === "running";

export type PredecessorVerdict = { kind: "satisfied" } | { kind: "unmet" } | { kind: "failed"; cause: NodeCause };

/**
 * Whether a predecessor node is done, still to come, or can no longer be satisfied (WO-003). A node whose attempt
 * failed waits for the user's retry decision (it is not `failed`), but its dependents are blocked meanwhile with the
 * attempt named as the cause.
 */
export type PredecessorFacts = Pick<NodeFacts, "key" | "taskId" | "state"> & { attempt?: Pick<AttemptFacts, "state"> };

export function predecessorVerdict(predecessor: PredecessorFacts): PredecessorVerdict {
  const named = { nodeKey: predecessor.key, taskId: predecessor.taskId };
  switch (predecessor.state) {
    case "completed":
      return { kind: "satisfied" };
    case "failed":
      return { kind: "failed", cause: { kind: "prerequisite_failed", ...named, code: "node_failed" } };
    case "cancelled":
      return { kind: "failed", cause: { kind: "prerequisite_cancelled", ...named, code: "node_cancelled" } };
    case "blocked":
      return { kind: "failed", cause: { kind: "prerequisite_blocked", ...named, code: "node_blocked" } };
    case "waiting":
      if (predecessor.attempt?.state === "failed") {
        return { kind: "failed", cause: { kind: "prerequisite_failed", ...named, code: "attempt_failed" } };
      }
      if (predecessor.attempt?.state === "cancelled") {
        return { kind: "failed", cause: { kind: "prerequisite_cancelled", ...named, code: "attempt_cancelled" } };
      }
      return { kind: "unmet" };
    default:
      return { kind: "unmet" };
  }
}

export type Readiness = { kind: "ready" } | { kind: "wait" } | { kind: "blocked"; cause: NodeCause };

/**
 * A node is ready only when EVERY prerequisite is satisfied by evidence: each predecessor node completed and each
 * MOD-04 prerequisite outside the workflow `satisfied`. One that can no longer be satisfied blocks the node with that
 * prerequisite as the cause; one that is merely not done yet makes it wait.
 */
export function readinessOf(node: NodeFacts, byKey: ReadonlyMap<string, NodeFacts>): Readiness {
  let waiting = false;
  for (const key of [...node.dependsOn].sort()) {
    const predecessor = byKey.get(key);
    if (predecessor === undefined) throw new Error(`node ${node.key} depends on unknown node ${key}`);
    const verdict = predecessorVerdict(predecessor);
    if (verdict.kind === "failed") return { kind: "blocked", cause: verdict.cause };
    if (verdict.kind === "unmet") waiting = true;
  }
  for (const external of [...node.externals].sort((a, b) => (a.taskId < b.taskId ? -1 : 1))) {
    if (external.lifecycle === "failed" || external.lifecycle === "blocked") {
      return { kind: "blocked", cause: { kind: "external_prerequisite", taskId: external.taskId, code: external.lifecycle } };
    }
    if (external.lifecycle !== "satisfied") waiting = true;
  }
  return waiting ? { kind: "wait" } : { kind: "ready" };
}

/**
 * A node the scheduler may (re)consider for dispatch or blocking: not started, one whose retry the user confirmed
 * (waiting or blocked after a failed or cancelled attempt), or blocked for a reason that can pass.
 * A node blocked by a refusal or an approval is asked again (the owner of the answer, MOD-09/MOD-05, decides afresh),
 * except behind a pending approval and after the user's own denial, which stays until the user asks again.
 */
export function isReconsiderable(node: NodeFacts): boolean {
  if (node.state === "pending") return true;
  if (node.retryAuthorized === true && (node.state === "waiting" || node.state === "blocked")) return true;
  if (node.state !== "blocked" || node.cause === undefined) return false;
  if (REEVALUABLE_BLOCK_KINDS.includes(node.cause.kind)) return true;
  if (node.cause.kind === "approval_pending") return node.approval !== "pending";
  return node.cause.kind === "dispatch_refused" && node.cause.code !== APPROVAL_ERROR_CODES.denied;
}

/** Whether two causes say the same thing (same fields, whatever the order they were built in). */
export function sameNodeCause(a: NodeCause | undefined, b: NodeCause | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const entries = (cause: NodeCause): string =>
    JSON.stringify(Object.entries(cause).filter(([, value]) => value !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)));
  return entries(a) === entries(b);
}

/** The predecessor nodes a `pending` node still waits for (derived on every read; never stored). */
export function waitingOnKeys(
  node: Pick<NodeFacts, "state" | "dependsOn">,
  byKey: ReadonlyMap<string, PredecessorFacts>,
): string[] {
  if (node.state !== "pending") return [];
  return [...node.dependsOn].sort().filter((key) => {
    const predecessor = byKey.get(key);
    return predecessor !== undefined && predecessorVerdict(predecessor).kind === "unmet";
  });
}

/** The states to enter, in order, to get a node from `from` to `to`; each intermediate state is marked as a bridge. */
export function nodeStepsTo(from: NodeState, to: NodeState, cause?: NodeCause): NodeStep[] | undefined {
  const path = nodePath(from, to);
  if (path === undefined) return undefined;
  return path.map((state, index): NodeStep => {
    if (index < path.length - 1) return { to: state, cause: { kind: "bridge", via: state } };
    return cause === undefined ? { to: state } : { to: state, cause };
  });
}

export function runStepsTo(from: RunState, to: RunState, cause?: RunCause): { to: RunState; cause?: RunCause }[] | undefined {
  const path = runPath(from, to);
  if (path === undefined) return undefined;
  return path.map((state, index) => {
    if (index < path.length - 1) return { to: state, cause: { kind: "bridge" as const, via: state } };
    return cause === undefined ? { to: state } : { to: state, cause };
  });
}

function followSession(node: NodeFacts, attempt: AttemptFacts, session: SessionObservation): Plan {
  const attemptNumber = attempt.attemptNumber;
  const failure = (to: "failed" | "cancelled", kind: "attempt_failed" | "attempt_cancelled", code: string | undefined): Plan => {
    const lost = to === "failed" && code === SESSION_ERROR_CODES.backendRestarted;
    const cause: NodeCause = { kind: lost ? "session_lost_on_restart" : kind, attemptNumber, ...(code === undefined ? {} : { code }) };
    // Only a node that never ran (`queued`) has no way to `waiting`; it is blocked, a start that failed.
    const nodeSteps: NodeStep[] =
      node.state === "queued" ? [{ to: "blocked", cause }] : node.state === "running" ? [{ to: "waiting", cause }] : [];
    return {
      kind: "settle_attempt",
      nodeKey: node.key,
      attemptId: attempt.attemptId,
      attemptTo: to,
      ...(code === undefined ? {} : { attemptReasonCode: code }),
      nodeSteps,
      completesNode: false,
    };
  };
  switch (session.lifecycle) {
    case "creating":
      return { kind: "none" };
    case "running": {
      const nodeSteps = node.state === "queued" || node.state === "waiting" ? (nodeStepsTo(node.state, "running") ?? []) : [];
      const attemptTo = attempt.state === "pending" ? "running" : undefined;
      if (nodeSteps.length === 0 && attemptTo === undefined) return { kind: "none" };
      return { kind: "follow_session", nodeKey: node.key, attemptId: attempt.attemptId, ...(attemptTo === undefined ? {} : { attemptTo }), nodeSteps };
    }
    case "waiting": {
      const nodeSteps =
        node.state === "queued" || node.state === "running"
          ? (nodeStepsTo(node.state, "waiting", { kind: "session_waiting_input", attemptNumber }) ?? [])
          : [];
      const attemptTo = attempt.state === "pending" ? "running" : undefined;
      if (nodeSteps.length === 0 && attemptTo === undefined) return { kind: "none" };
      return { kind: "follow_session", nodeKey: node.key, attemptId: attempt.attemptId, ...(attemptTo === undefined ? {} : { attemptTo }), nodeSteps };
    }
    case "stopped": {
      if (!session.verified) return { kind: "none" };
      if (session.stopReason !== undefined) {
        // Stopped on request: the work did not end, so nothing here completes it.
        const byUser = session.stopReason === "user_stop";
        const cause: NodeCause = byUser
          ? { kind: "session_stopped_by_user", attemptNumber, code: session.stopReason }
          : { kind: "attempt_cancelled", attemptNumber, code: session.stopReason };
        // The user's stop parks the node in `waiting` whatever its state (a queued node passes through `running`);
        // another stop of a node that never ran is a start that did not happen, so it is blocked.
        const nodeSteps: NodeStep[] =
          byUser && (node.state === "queued" || node.state === "running")
            ? (nodeStepsTo(node.state, "waiting", cause) ?? [])
            : node.state === "queued"
              ? [{ to: "blocked", cause }]
              : node.state === "running"
                ? [{ to: "waiting", cause }]
                : [];
        return {
          kind: "settle_attempt",
          nodeKey: node.key,
          attemptId: attempt.attemptId,
          attemptTo: "cancelled",
          attemptReasonCode: session.stopReason,
          nodeSteps,
          completesNode: false,
        };
      }
      const target = node.acceptanceVerified ? "completed" : "waiting";
      const cause: NodeCause | undefined = node.acceptanceVerified ? undefined : { kind: "awaiting_acceptance_evidence", attemptNumber };
      const nodeSteps = node.state === target ? [] : (nodeStepsTo(node.state, target, cause) ?? []);
      return {
        kind: "settle_attempt",
        nodeKey: node.key,
        attemptId: attempt.attemptId,
        attemptTo: "completed",
        nodeSteps,
        completesNode: node.acceptanceVerified,
      };
    }
    case "failed":
      return failure("failed", "attempt_failed", session.failureCode);
    case "cancelled":
      return failure("cancelled", "attempt_cancelled", session.failureCode);
    case "archived":
      return failure("failed", "attempt_failed", "SESSION_ARCHIVED_UNOBSERVED");
  }
}

/** What to do about a node because of what its attempt or session evidence says; `none` when nothing follows from it. */
function planFromEvidence(node: NodeFacts): Plan {
  const attempt = node.attempt;
  if (attempt === undefined) return { kind: "none" };
  if (isActiveAttempt(attempt)) {
    return attempt.session === undefined ? { kind: "none" } : followSession(node, attempt, attempt.session);
  }
  if (attempt.state === "completed" && node.state === "waiting" && node.acceptanceVerified) {
    const nodeSteps = nodeStepsTo("waiting", "completed");
    return nodeSteps === undefined ? { kind: "none" } : { kind: "complete_node", nodeKey: node.key, nodeSteps };
  }
  return { kind: "none" };
}

/** `waiting` too: a run with no live attempt that finds a node to dispatch goes back to `running` with that dispatch. */
const DISPATCHABLE_RUN_STATES: readonly RunState[] = ["queued", "running", "waiting"];

export const canDispatchInRunState = (state: RunState): boolean => DISPATCHABLE_RUN_STATES.includes(state);

/** Nodes (by position) that are ready to be dispatched now, except those the caller already tried without progress. */
export function dispatchCandidates(facts: RunFacts, skip: ReadonlySet<string> = new Set()): NodeFacts[] {
  const byKey = new Map(facts.nodes.map((node) => [node.key, node]));
  return [...facts.nodes]
    .sort((a, b) => a.position - b.position)
    .filter((node) => !skip.has(node.key) && isReconsiderable(node) && readinessOf(node, byKey).kind === "ready");
}

/**
 * A run completes when its required nodes did and nothing is alive, with ONE more condition: no node (required or not)
 * may have an attempt that is lost on a restart. Its process may still run, and completing the run would cancel that node
 * (an optional one) and release the task claims over a process nobody has accounted for. Such a run waits for the user:
 * retry the node, or abandon the run.
 */
function runCompletable(facts: RunFacts): boolean {
  const required = facts.nodes.filter((node) => node.required);
  return (
    facts.ending !== true &&
    required.length > 0 &&
    required.every((node) => node.state === "completed") &&
    facts.activeAttempts === 0 &&
    !facts.nodes.some((node) => isLostOnRestart(node.attempt))
  );
}

/**
 * The single next thing the scheduler should do for a run, from facts only (the application reads the facts and
 * performs the step in one transaction, then asks again until `none`). Order: what the evidence of sessions says
 * first, then completion, then blocking, then dispatch within the confirmed concurrency limit, last the run's own state.
 */
export function planNext(input: RunFacts, skip: ReadonlySet<string> = new Set()): Plan {
  if (isTerminalRunState(input.runState)) return { kind: "none" };
  const facts: RunFacts =
    input.ending === true ? { ...input, nodes: input.nodes.map((node) => ({ ...node, acceptanceVerified: false })) } : input;
  const byPosition = [...facts.nodes].sort((a, b) => a.position - b.position);
  for (const node of byPosition) {
    const plan = planFromEvidence(node);
    if (plan.kind !== "none") return plan;
  }
  if (runCompletable(facts)) {
    return {
      kind: "complete_run",
      cancelNodeKeys: byPosition.filter((node) => !node.required && node.state !== "completed" && node.state !== "cancelled" && node.state !== "failed").map((node) => node.key),
    };
  }
  const byKey = new Map(facts.nodes.map((node) => [node.key, node]));
  for (const node of byPosition) {
    if (node.state !== "pending") continue;
    const readiness = readinessOf(node, byKey);
    if (readiness.kind === "blocked") return { kind: "block_node", nodeKey: node.key, cause: readiness.cause };
  }
  const candidates = dispatchCandidates(facts, skip);
  const gateOpen = facts.gate === "open";
  if (gateOpen && canDispatchInRunState(facts.runState) && facts.activeAttempts < facts.concurrencyLimit) {
    const first = candidates.find((candidate) => holdAllows(facts.hold, candidate));
    if (first !== undefined) return { kind: "dispatch", nodeKey: first.key };
  }
  return settleRun(facts);
}

/**
 * The run's own state follows its attempts: `running` while one is alive, `waiting` when none is and nothing can be
 * dispatched. A `queued` run has not started and a `paused` run is the user's: neither is touched here. A run goes
 * to `running` only with a successful dispatch (or a live attempt), never because a node merely looks ready.
 */
function settleRun(facts: RunFacts): Plan {
  if (facts.runState === "paused" || facts.runState === "queued") return { kind: "none" };
  const target: RunState = facts.activeAttempts > 0 ? "running" : "waiting";
  if (target === facts.runState) return { kind: "none" };
  if (runStepsTo(facts.runState, target) === undefined) return { kind: "none" };
  return {
    kind: "settle_run",
    to: target,
    cause: target === "running" ? { kind: "work_available" } : { kind: "no_progress_possible" },
  };
}

/** Human-readable text of a cause for the `reason` column and views (ids and codes only). */
export function describeCause(cause: NodeCause): string {
  const code = cause.code === undefined ? "" : ` (${cause.code})`;
  switch (cause.kind) {
    case "prerequisite_failed":
      return `prerequisite node "${cause.nodeKey ?? "?"}" failed${code}`;
    case "prerequisite_blocked":
      return `prerequisite node "${cause.nodeKey ?? "?"}" is blocked`;
    case "prerequisite_cancelled":
      return `prerequisite node "${cause.nodeKey ?? "?"}" was cancelled${code}`;
    case "external_prerequisite":
      return `prerequisite task ${cause.taskId ?? "?"} outside the workflow cannot be satisfied${code}`;
    case "dispatch_refused":
      return `dispatch refused${code}`;
    case "approval_pending":
      return `waiting for approval ${cause.approvalId ?? "?"}`;
    case "attempt_failed":
      return `attempt ${cause.attemptNumber ?? "?"} failed${code}`;
    case "attempt_cancelled":
      return `attempt ${cause.attemptNumber ?? "?"} was cancelled${code}`;
    case "session_waiting_input":
      return `the session of attempt ${cause.attemptNumber ?? "?"} waits for input`;
    case "session_stopped_by_user":
      return `the session of attempt ${cause.attemptNumber ?? "?"} was stopped by the user`;
    case "session_lost_on_restart":
      return `the session of attempt ${cause.attemptNumber ?? "?"} could not be verified after a restart${code}`;
    case "awaiting_acceptance_evidence":
      return `attempt ${cause.attemptNumber ?? "?"} ended; the acceptance criteria are not verified yet`;
    case "not_needed":
      return "not needed: every required node completed";
    case "bridge":
      return `passes through ${cause.via ?? "?"}: the transition table has no direct move`;
  }
}

/**
 * The cause to show for a node: what was recorded when it blocked, and for a waiting node what its attempt says now
 * (the node does not change state when only the reason changes).
 */
export function effectiveCause(node: Pick<NodeFacts, "state" | "cause"> & { attempt?: Pick<AttemptFacts, "attemptNumber" | "state" | "reasonCode"> }): NodeCause | undefined {
  if (node.state === "waiting" && node.attempt !== undefined) {
    const attemptNumber = node.attempt.attemptNumber;
    switch (node.attempt.state) {
      case "failed":
        return node.attempt.reasonCode === SESSION_ERROR_CODES.backendRestarted
          ? { kind: "session_lost_on_restart", attemptNumber, code: SESSION_ERROR_CODES.backendRestarted }
          : { kind: "attempt_failed", attemptNumber };
      case "cancelled":
        return node.attempt.reasonCode === "user_stop"
          ? { kind: "session_stopped_by_user", attemptNumber, code: "user_stop" }
          : { kind: "attempt_cancelled", attemptNumber };
      case "completed":
        return { kind: "awaiting_acceptance_evidence", attemptNumber };
      default:
        return { kind: "session_waiting_input", attemptNumber };
    }
  }
  return node.cause;
}
