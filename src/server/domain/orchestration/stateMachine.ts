import {
  NODE_TERMINAL_STATES,
  RUN_STATE_SOURCES,
  RUN_TERMINAL_STATES,
  type AttemptState,
  type DispatchGateState,
  type EvidenceRef,
  type NodeState,
  type RunControlOperation,
  type RunControlOutcomeState,
  type RunState,
  type RunStateSource,
} from "../../../shared/contracts/index.js";

const ACTIVE_RUN_RECOVERY: readonly RunState[] = ["running", "cancelled", "failed", "completed"];

/**
 * Explicit run transition table (docs/design/contracts.md "Shared lifecycle state and transition map"). A terminal
 * state has no row: it never moves again, a retry is a new attempt of a node, never a new life for the run.
 */
export const RUN_TRANSITIONS: Readonly<Record<RunState, readonly RunState[]>> = {
  queued: ["planning", "running", "cancelled", "failed"],
  planning: ["queued", "running", "awaiting_approval", "blocked", "cancelled", "failed"],
  running: ["waiting", "awaiting_approval", "blocked", "paused", "completed", "failed", "cancelled"],
  waiting: ACTIVE_RUN_RECOVERY,
  paused: ACTIVE_RUN_RECOVERY,
  blocked: ACTIVE_RUN_RECOVERY,
  awaiting_approval: ACTIVE_RUN_RECOVERY,
  completed: [],
  failed: [],
  cancelled: [],
};

const NODE_RECOVERY: readonly NodeState[] = ["queued", "running", "cancelled", "failed"];

export const NODE_TRANSITIONS: Readonly<Record<NodeState, readonly NodeState[]>> = {
  pending: ["queued", "cancelled", "blocked"],
  queued: ["running", "cancelled", "blocked"],
  running: ["awaiting_approval", "waiting", "blocked", "completed", "failed", "cancelled", "paused"],
  awaiting_approval: NODE_RECOVERY,
  waiting: NODE_RECOVERY,
  blocked: NODE_RECOVERY,
  paused: NODE_RECOVERY,
  completed: [],
  failed: [],
  cancelled: [],
};

export const isTerminalRunState = (state: RunState): boolean => RUN_TERMINAL_STATES.includes(state);
export const isTerminalNodeState = (state: NodeState): boolean => NODE_TERMINAL_STATES.includes(state);

export const isAllowedRunTransition = (from: RunState, to: RunState): boolean => RUN_TRANSITIONS[from].includes(to);
export const isAllowedNodeTransition = (from: NodeState, to: NodeState): boolean => NODE_TRANSITIONS[from].includes(to);

export type CancelVerdict = { ok: true } | { ok: false; code: "not_cancellable_state" | "active_attempt"; reason: string };

/**
 * A run is cancelled by the user from any state its table allows, but only when no attempt is alive: cancelling does
 * not touch sessions (stopping them is the run stop of 7b-2), so a live attempt would be left without a run to
 * report to. Nodes that have not ended are cancelled with the run.
 */
export function checkRunCancel(state: RunState, activeAttempts: number): CancelVerdict {
  if (!isAllowedRunTransition(state, "cancelled")) {
    return { ok: false, code: "not_cancellable_state", reason: `a run that is ${state} cannot be cancelled` };
  }
  if (activeAttempts > 0) {
    return { ok: false, code: "active_attempt", reason: `the run still has ${activeAttempts} live attempt(s); wait for them to end` };
  }
  return { ok: true };
}

declare const completionBrand: unique symbol;

/**
 * Proof that a run may be recorded as completed. Only `verifyCompletion` makes one, and only when every required node
 * is completed with verified evidence and its task's acceptance criteria are verified. Message text, terminal output
 * and a snapshot are not evidence of completion (docs/modules/07 §6).
 */
export type VerifiedCompletion = { readonly [completionBrand]: true; readonly requiredNodeKeys: readonly string[] };

export type CompletionFacts = {
  key: string;
  required: boolean;
  state: NodeState;
  /** Evidence of the transition into the node's current state. */
  evidence: readonly EvidenceRef[];
  /** MOD-04's verdict on the node task's required acceptance criteria. */
  acceptanceVerified: boolean;
};

export type CompletionVerdict = { ok: true; proof: VerifiedCompletion } | { ok: false; missing: string[] };

export function verifyCompletion(nodes: readonly CompletionFacts[]): CompletionVerdict {
  const required = nodes.filter((node) => node.required);
  const missing: string[] = [];
  if (required.length === 0) missing.push("no required node");
  for (const node of required) {
    if (node.state !== "completed") missing.push(`${node.key}: node is ${node.state}, not completed`);
    else if (!node.evidence.some((item) => item.status === "verified")) missing.push(`${node.key}: no verified completion evidence`);
    else if (!node.acceptanceVerified) missing.push(`${node.key}: acceptance criteria are not verified`);
  }
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, proof: { requiredNodeKeys: required.map((node) => node.key) } as unknown as VerifiedCompletion };
}

export type Transition<S extends string> = {
  from: S | null;
  to: S;
  source: RunStateSource;
  evidence: readonly EvidenceRef[];
};

export type TransitionVerdict = { ok: true } | { ok: false; reason: string };

function commonChecks(source: string, evidence: readonly EvidenceRef[]): string | undefined {
  if (!(RUN_STATE_SOURCES as readonly string[]).includes(source)) return `unknown source "${source}"`;
  if (evidence.length === 0) return "a transition needs evidence";
  return undefined;
}

/**
 * Whether a run may go `from` -> `to`. `from: null` is the creation of the run: it can only enter `queued` and only
 * from the user's confirmed start. `completed` also needs a `VerifiedCompletion`; nothing in step 7a can produce one.
 */
export function checkRunTransition(
  transition: Transition<RunState>,
  completion?: VerifiedCompletion,
): TransitionVerdict {
  const { from, to, source, evidence } = transition;
  const common = commonChecks(source, evidence);
  if (common !== undefined) return { ok: false, reason: common };
  if (from === null) {
    return to === "queued" && source === "user"
      ? { ok: true }
      : { ok: false, reason: "a run is created queued, from the user's confirmed start" };
  }
  if (isTerminalRunState(from)) return { ok: false, reason: `a ${from} run never changes state` };
  if (!isAllowedRunTransition(from, to)) return { ok: false, reason: `${from} -> ${to} is not an allowed run transition` };
  if (to === "completed" && completion === undefined) {
    return { ok: false, reason: "completed needs verified completion of every required node" };
  }
  return { ok: true };
}

declare const nodeCompletionBrand: unique symbol;

/**
 * Proof that a NODE may be recorded as completed: its latest attempt ended without error AND its task's required
 * acceptance criteria are verified by owner evidence. Only `verifyNodeCompletion` makes one.
 */
export type VerifiedNodeCompletion = { readonly [nodeCompletionBrand]: true; readonly evidence: readonly EvidenceRef[] };

export type NodeCompletionFacts = {
  /** State of the node's latest attempt; absent when the node never had one. */
  attemptState: AttemptState | undefined;
  /** MOD-04's verdict on the task's required acceptance criteria. */
  acceptanceVerified: boolean;
  /** The owner evidence behind that verdict. */
  acceptanceEvidence: readonly EvidenceRef[];
};

export type NodeCompletionVerdict = { ok: true; proof: VerifiedNodeCompletion } | { ok: false; missing: string };

export function verifyNodeCompletion(facts: NodeCompletionFacts): NodeCompletionVerdict {
  if (facts.attemptState !== "completed") {
    return { ok: false, missing: `the latest attempt is ${facts.attemptState ?? "absent"}, not completed` };
  }
  if (!facts.acceptanceVerified) return { ok: false, missing: "the acceptance criteria of the task are not verified" };
  if (!facts.acceptanceEvidence.some((item) => item.status === "verified")) {
    return { ok: false, missing: "there is no verified acceptance evidence" };
  }
  return { ok: true, proof: { evidence: facts.acceptanceEvidence } as unknown as VerifiedNodeCompletion };
}

export function checkNodeTransition(
  transition: { from: NodeState | null; to: NodeState; source: RunStateSource; evidence: readonly EvidenceRef[] },
  completion?: VerifiedNodeCompletion,
): TransitionVerdict {
  const { from, to, source, evidence } = transition;
  const common = commonChecks(source, evidence);
  if (common !== undefined) return { ok: false, reason: common };
  if (from === null) return to === "pending" ? { ok: true } : { ok: false, reason: "a node is created pending" };
  if (isTerminalNodeState(from)) return { ok: false, reason: `a ${from} node never changes state` };
  if (!isAllowedNodeTransition(from, to)) return { ok: false, reason: `${from} -> ${to} is not an allowed node transition` };
  if (to === "completed" && !evidence.some((item) => item.status === "verified")) {
    return { ok: false, reason: "completed needs verified evidence" };
  }
  if (to === "completed" && completion === undefined) {
    return { ok: false, reason: "completed needs verified completion of the node" };
  }
  return { ok: true };
}

/** An attempt: created `pending` with its session, `running` while the session lives, then one of three ends. */
export const ATTEMPT_TRANSITIONS: Readonly<Record<AttemptState, readonly AttemptState[]>> = {
  pending: ["running", "completed", "failed", "cancelled"],
  running: ["completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

export const isTerminalAttemptState = (state: AttemptState): boolean => ATTEMPT_TRANSITIONS[state].length === 0;

export function checkAttemptTransition(transition: {
  from: AttemptState | null;
  to: AttemptState;
  source: RunStateSource;
  evidence: readonly EvidenceRef[];
}): TransitionVerdict {
  const { from, to, source, evidence } = transition;
  const common = commonChecks(source, evidence);
  if (common !== undefined) return { ok: false, reason: common };
  if (from === null) {
    return to === "pending" && source === "scheduler"
      ? { ok: true }
      : { ok: false, reason: "an attempt is created pending, by the scheduler" };
  }
  if (isTerminalAttemptState(from)) return { ok: false, reason: `a ${from} attempt never changes state` };
  if (!ATTEMPT_TRANSITIONS[from].includes(to)) return { ok: false, reason: `${from} -> ${to} is not an allowed attempt transition` };
  if (to === "completed" && !evidence.some((item) => item.status === "verified")) {
    return { ok: false, reason: "completed needs verified evidence that the session ended" };
  }
  return { ok: true };
}

/**
 * The shortest way from one state to another along a transition table, as the states to enter in order (`[]` when
 * `from` is `to`, `undefined` when there is no way). The tables are the contract: where the target is reachable only
 * through another state (a `waiting` node reaches `completed` only through `running`), the intermediate state is
 * written too, each step with its own evidence.
 */
function pathBetween<S extends string>(table: Readonly<Record<S, readonly S[]>>, from: S, to: S): S[] | undefined {
  if (from === to) return [];
  const previous = new Map<S, S>();
  const queue: S[] = [from];
  const seen = new Set<S>([from]);
  while (queue.length > 0) {
    const current = queue.shift() as S;
    for (const next of table[current]) {
      if (seen.has(next)) continue;
      seen.add(next);
      previous.set(next, current);
      if (next === to) {
        const path: S[] = [];
        for (let cursor: S | undefined = to; cursor !== undefined && cursor !== from; cursor = previous.get(cursor)) path.unshift(cursor);
        return path;
      }
      queue.push(next);
    }
  }
  return undefined;
}

export const nodePath = (from: NodeState, to: NodeState): NodeState[] | undefined => pathBetween(NODE_TRANSITIONS, from, to);

export const runPath = (from: RunState, to: RunState): RunState[] | undefined => pathBetween(RUN_TRANSITIONS, from, to);

/** Controls: `pending` when asked, then exactly one verdict; `unknown` may still become `confirmed` or `rejected`. */
export const CONTROL_OUTCOME_TRANSITIONS: Readonly<Record<RunControlOutcomeState, readonly RunControlOutcomeState[]>> = {
  pending: ["confirmed", "unknown", "rejected"],
  unknown: ["confirmed", "rejected"],
  confirmed: [],
  rejected: [],
};

export const isAllowedControlOutcome = (from: RunControlOutcomeState, to: RunControlOutcomeState): boolean =>
  CONTROL_OUTCOME_TRANSITIONS[from].includes(to);

/** The gate state an operation, once confirmed, has evidenced. */
export const GATE_STATE_OF_OPERATION: Readonly<Record<RunControlOperation, DispatchGateState>> = {
  pause: "closed",
  stop: "closed",
  resume: "open",
};

export type GateObservation = { state: DispatchGateState } | "unknown";

/**
 * The verdict on a pause/resume: `confirmed` ONLY when the dispatch gate was observed in the state the operation asks
 * for; a gate that cannot be read leaves the control `unknown` (never `confirmed`), and a gate observed in the other
 * state `unknown` too (the scheduler is not in the state the user asked for, which is not a refusal either).
 */
export function decideControlOutcome(operation: RunControlOperation, observed: GateObservation): "confirmed" | "unknown" {
  return observed !== "unknown" && observed.state === GATE_STATE_OF_OPERATION[operation] ? "confirmed" : "unknown";
}
