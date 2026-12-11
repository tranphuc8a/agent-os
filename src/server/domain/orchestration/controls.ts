import { ORCHESTRATION_ERROR_CODES as CODES } from "../../../shared/contracts/index.js";
import type {
  AttemptState,
  DispatchGateState,
  NodeState,
  RunCause,
  RunControlOperation,
  RunControlOrigin,
  RunControlOutcomeState,
  RunState,
} from "../../../shared/contracts/index.js";
import { isTerminalRunState, type GateObservation } from "./stateMachine.js";

export type Refusal = { ok: false; code: string; reason: string };
export type ControlVerdict = { ok: true } | Refusal;

const refuse = (code: string, reason: string): Refusal => ({ ok: false, code, reason });

/** What the newest control of a run says; only a control that did not reach a verdict can still be acting. */
export type OpenControl = { operation: RunControlOperation; origin: RunControlOrigin; outcome: RunControlOutcomeState };

const isUnsettled = (control: OpenControl | undefined): control is OpenControl =>
  control !== undefined && (control.outcome === "pending" || control.outcome === "unknown");

/** A stop of the run (the user's or the time limit's) is acting: asked, with no verdict yet. */
export const isStopUnsettled = (control: Pick<OpenControl, "operation" | "outcome"> | undefined): boolean =>
  control !== undefined && control.operation === "stop" && (control.outcome === "pending" || control.outcome === "unknown");

/**
 * Whether the user's stop may be asked now. `redrive` means a stop of this run is already unsettled: the request does
 * not make a second control, it asks the one that exists to be tried again. Another unsettled control (a pause or
 * resume that has not reached a verdict) refuses the stop: two controls never act on one gate at once.
 */
export type StopVerdict = { ok: true; redrive: boolean } | Refusal;

export function checkRunStop(state: RunState, confirmed: boolean, latest: OpenControl | undefined): StopVerdict {
  if (!confirmed) return refuse(CODES.confirmationRequired, "stopping a run needs the user's explicit confirmation");
  if (isTerminalRunState(state)) return refuse(CODES.notStoppable, `a run that is ${state} cannot be stopped`);
  if (isUnsettled(latest)) {
    if (latest.operation === "stop") return { ok: true, redrive: true };
    return refuse(CODES.notStoppable, `an earlier ${latest.operation} of this run is still waiting for confirmation`);
  }
  return { ok: true, redrive: false };
}

/** The end state a confirmed stop gives the run, and why: the user's stop cancels it, the time limit fails it. */
export function stopEnd(origin: RunControlOrigin): { to: "cancelled" | "failed"; cause: RunCause } {
  return origin === "time_limit"
    ? { to: "failed", cause: { kind: "time_limit" } }
    : { to: "cancelled", cause: { kind: "stopped_by_user" } };
}

/**
 * Whether the time limit the user confirmed for the run has passed. The limit counts from the confirmed start and
 * keeps counting while the run is paused or waiting: an absent limit never expires.
 */
export function timeLimitDue(confirmedAtMs: number, timeLimitMs: number | null, nowMs: number): boolean {
  return timeLimitMs !== null && nowMs - confirmedAtMs >= timeLimitMs;
}

export type StopSettlement =
  /** The gate is closed and no attempt lives: the stop may be confirmed and the run ended. */
  | { kind: "confirm" }
  /** The gate is closed; attempts live on, the sessions are being stopped. */
  | { kind: "wait"; liveAttempts: number }
  /** The gate could not be read as closed: nothing is claimed. */
  | { kind: "unverified" };

/** A stop is confirmed only with the gate observed closed AND every attempt ended; anything else is not a stop yet. */
export function decideStopSettlement(gate: GateObservation, liveAttempts: number): StopSettlement {
  if (gate === "unknown" || gate.state !== "closed") return { kind: "unverified" };
  return liveAttempts === 0 ? { kind: "confirm" } : { kind: "wait", liveAttempts };
}

export type RetryFacts = {
  runState: RunState;
  nodeState: NodeState;
  maxRetriesPerNode: number;
  /** States of the node's attempts, oldest first. */
  attempts: readonly AttemptState[];
  /** The user already confirmed a retry of the latest attempt. */
  alreadyAuthorized: boolean;
  /** A stop of the run is acting (its gate is closed for good). */
  stopping: boolean;
};

/**
 * A retry is one more attempt of a node whose latest attempt failed or was cancelled, confirmed by the user, within
 * the run's retry policy (WO-010). The first attempt is not a retry, so the retries used are the attempts after it;
 * a policy of 0 allows none. Nothing here retries by itself.
 */
export function checkRetry(facts: RetryFacts, confirmed: boolean): ControlVerdict {
  if (!confirmed) return refuse(CODES.confirmationRequired, "a retry needs the user's explicit confirmation");
  if (isTerminalRunState(facts.runState)) return refuse(CODES.retryNotAvailable, `a run that is ${facts.runState} cannot retry a node`);
  if (facts.stopping) return refuse(CODES.retryNotAvailable, "the run is being stopped");
  if (facts.nodeState !== "waiting" && facts.nodeState !== "blocked") {
    return refuse(CODES.retryNotAvailable, `a node that is ${facts.nodeState} cannot be retried; only a waiting or blocked node can`);
  }
  const latest = facts.attempts.at(-1);
  if (latest === undefined) return refuse(CODES.retryNotAvailable, "the node has no attempt to retry");
  if (latest !== "failed" && latest !== "cancelled") {
    return refuse(CODES.retryNotAvailable, `the latest attempt is ${latest}; only a failed or cancelled attempt can be retried`);
  }
  if (facts.alreadyAuthorized) return refuse(CODES.retryNotAvailable, "a retry of this attempt was already confirmed");
  const used = facts.attempts.length - 1;
  if (used >= facts.maxRetriesPerNode) {
    return refuse(CODES.retryLimitReached, `the node used ${used} of the ${facts.maxRetriesPerNode} retries the run allows`);
  }
  return { ok: true };
}

export type InstructionFacts = {
  runState: RunState;
  nodeState: NodeState;
  /** The latest attempt is pending or running. */
  attemptLive: boolean;
  gate: DispatchGateState;
  /** A stop of the run has no verdict yet. */
  stopping: boolean;
};

/**
 * An instruction goes only to the running or waiting node of a live run that is going on: not paused, with the dispatch
 * gate open and no stop asked, because a run the user paused or is stopping must not be given more work. The session
 * is then asked, never assumed.
 */
export function checkInstruction(facts: InstructionFacts): ControlVerdict {
  if (isTerminalRunState(facts.runState)) return refuse(CODES.instructionNotAccepted, `a run that is ${facts.runState} accepts no instruction`);
  if (facts.stopping) return refuse(CODES.instructionNotAccepted, "the run is being stopped");
  if (facts.runState === "paused" || facts.gate === "closed") return refuse(CODES.instructionNotAccepted, "the run is paused: its dispatch gate is closed");
  if (facts.nodeState !== "running" && facts.nodeState !== "waiting") {
    return refuse(CODES.instructionNotAccepted, `a node that is ${facts.nodeState} takes no instruction; only a running or waiting node does`);
  }
  if (!facts.attemptLive) return refuse(CODES.instructionNotAccepted, "the node has no live attempt to instruct");
  return { ok: true };
}

/** What the runtime side says about one instruction's delivery capability for a session's runtime. */
export type InstructionCapability = "verified" | "unsupported" | "unknown";
