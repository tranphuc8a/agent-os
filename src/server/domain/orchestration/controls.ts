import { ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS, ORCHESTRATION_ERROR_CODES as CODES } from "../../../shared/contracts/index.js";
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

/** A control that is asked and has no verdict yet (`pending`, or tried and not verified: `unknown`). */
export const isUnsettled = (control: Pick<OpenControl, "outcome"> | undefined): boolean =>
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
  if (latest !== undefined && isUnsettled(latest)) {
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
  | { kind: "unverified" }
  /**
   * Nothing lives on the run side, but an attempt was lost on a restart: its session was only marked ended because the
   * backend that held it died, so no evidence says its process stopped. The stop stays `unknown` and the run is not ended.
   */
  | { kind: "unverified_process"; lostAttempts: number };

/**
 * A stop is confirmed only with the gate observed closed, every attempt ended AND no attempt whose end is only that the
 * backend restarted; anything else is not a stop yet. The user's way out of the last case is `workflow.run.abandon`.
 */
export function decideStopSettlement(gate: GateObservation, liveAttempts: number, lostAttempts = 0): StopSettlement {
  if (gate === "unknown" || gate.state !== "closed") return { kind: "unverified" };
  if (liveAttempts > 0) return { kind: "wait", liveAttempts };
  return lostAttempts > 0 ? { kind: "unverified_process", lostAttempts } : { kind: "confirm" };
}

export type AbandonFacts = {
  runState: RunState;
  /** The newest control of the run, with when it was asked. */
  latest: (OpenControl & { requestedAtMs: number }) | undefined;
  /** Attempts that are pending or running (no proof of an end). */
  liveAttempts: number;
  /** Attempts lost on a restart that nobody accounted for: the latest of their node, `failed` only because the backend restarted. */
  lostAttempts: number;
  /** When the latest of those was lost (ms), for `abandonableAt` when no stop is waiting. */
  lostSinceMs?: number | undefined;
  nowMs: number;
};

/**
 * Whether the user may close a run without proof that its process stopped. Two situations, nothing else:
 * - a stop (the user's or the time limit's) is the newest control and has had no verdict for the whole wait, while an
 *   attempt is alive or lost on a restart (the stop cannot be proven, and will not be on its own);
 * - no stop is waiting, nothing is alive, and an attempt is lost on a restart: its process may still run and nothing else
 *   will ever settle it (`workflow.run.cancel` refuses, a retry may not be allowed).
 * A live attempt with no stop asked is refused: stop the run first, which is what proves (or fails to prove) that it ended.
 */
export function abandonAvailability(facts: AbandonFacts): ControlVerdict {
  if (isTerminalRunState(facts.runState)) return refuse(CODES.notAbandonable, `a run that is ${facts.runState} cannot be abandoned`);
  const stop = isStopUnsettled(facts.latest) ? facts.latest : undefined;
  if (stop !== undefined) {
    const waited = facts.nowMs - stop.requestedAtMs;
    if (waited < ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS) {
      return refuse(
        CODES.notAbandonable,
        `the stop has waited ${Math.max(0, Math.floor(waited / 1000))} s of the ${ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS / 1000} s that must pass before a run can be abandoned`,
      );
    }
    if (facts.liveAttempts + facts.lostAttempts === 0) {
      return refuse(CODES.notAbandonable, "no attempt of the run is alive or lost: the stop settles without being abandoned");
    }
    return { ok: true };
  }
  if (facts.liveAttempts > 0) return refuse(CODES.notAbandonable, "an attempt of the run is alive: stop the run first, and abandon it only if that stop is never verified");
  if (facts.lostAttempts === 0) return refuse(CODES.notAbandonable, "only a run whose stop has no verdict, or that has an attempt lost on a restart, can be abandoned");
  return { ok: true };
}

/** The moment (ms) from which the run can be abandoned, or `undefined` when it cannot be, whatever the time. */
export function abandonableAtMs(facts: Omit<AbandonFacts, "nowMs">): number | undefined {
  if (isTerminalRunState(facts.runState)) return undefined;
  if (isStopUnsettled(facts.latest) && facts.latest !== undefined) {
    return facts.liveAttempts + facts.lostAttempts === 0 ? undefined : facts.latest.requestedAtMs + ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS;
  }
  return facts.liveAttempts === 0 && facts.lostAttempts > 0 ? (facts.lostSinceMs ?? 0) : undefined;
}

/** `workflow.run.abandon`: the user must confirm AND acknowledge that nothing proves the process stopped. */
export function checkAbandon(facts: AbandonFacts, confirmed: boolean, acknowledgedUnverifiedStop: boolean): ControlVerdict {
  if (!confirmed || !acknowledgedUnverifiedStop) {
    return refuse(CODES.confirmationRequired, "abandoning a run needs the user's confirmation and the acknowledgement that its process is not proven stopped");
  }
  return abandonAvailability(facts);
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
