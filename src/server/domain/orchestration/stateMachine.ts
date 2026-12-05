import {
  NODE_TERMINAL_STATES,
  RUN_STATE_SOURCES,
  RUN_TERMINAL_STATES,
  type EvidenceRef,
  type NodeState,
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

export function checkNodeTransition(
  transition: { from: NodeState | null; to: NodeState; source: RunStateSource; evidence: readonly EvidenceRef[] },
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
  return { ok: true };
}
