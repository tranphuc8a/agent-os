import type {
  HandoffState,
  MessageTransportState,
  TransportOutcome,
} from "../../../shared/contracts/index.js";

/**
 * State an observation proves. `timed_out` is "no answer arrived", so the outcome is unknown, not failed:
 * a missing answer is never read as a failure or as a receipt (CE-004).
 */
export function stateOfOutcome(outcome: TransportOutcome): MessageTransportState {
  return outcome === "timed_out" ? "unknown" : outcome;
}

/**
 * Evidence order inside one attempt: queued < sent < unknown < failed < received.
 * The state of an attempt is the HIGHEST state any of its evidence rows proves, so it does not depend on the order
 * in which the rows arrived: a late `sent` cannot lift an attempt out of `unknown`, a late `timed_out` cannot undo
 * `failed`, nothing ever moves an attempt down (CE-006). `unknown` sits above `sent` because an attempt that was
 * sent but never answered is not "sent" any more in any useful sense; a verified `failed` resolves that doubt, and a
 * recipient's `received` is positive evidence that wins over an earlier failure report (the failure row stays in the history).
 */
const RANK: Readonly<Record<MessageTransportState, number>> = {
  queued: 1,
  sent: 2,
  unknown: 3,
  failed: 4,
  received: 5,
};

export const rankOfState = (state: MessageTransportState): number => RANK[state];

export const maxState = (a: MessageTransportState, b: MessageTransportState): MessageTransportState =>
  RANK[a] >= RANK[b] ? a : b;

/** `unknown` when there is no evidence at all: nothing was verified. */
export function stateOfAttempt(outcomes: readonly TransportOutcome[]): MessageTransportState {
  let state: MessageTransportState | undefined;
  for (const outcome of outcomes) {
    const next = stateOfOutcome(outcome);
    state = state === undefined ? next : maxState(state, next);
  }
  return state ?? "unknown";
}

export type AttemptEvidence = { attempt: number; outcomes: readonly TransportOutcome[] };

/**
 * Message state: `received` as soon as any attempt was received (a receipt of an older attempt still proves the
 * recipient has the message); otherwise the state of the LATEST attempt. A retry is a new attempt, so a message
 * whose first attempt was `failed` shows `queued` again while the linked retry waits: the earlier attempts stay
 * visible in the attempt history, nothing is overwritten.
 */
export function stateOfMessage(attempts: readonly AttemptEvidence[]): MessageTransportState {
  if (attempts.length === 0) return "unknown";
  const states = attempts.map((entry) => ({ attempt: entry.attempt, state: stateOfAttempt(entry.outcomes) }));
  if (states.some((entry) => entry.state === "received")) return "received";
  const latest = states.reduce((best, entry) => (entry.attempt > best.attempt ? entry : best));
  return latest.state;
}

/** A linked retry is allowed only when the latest attempt ended without a receipt: failed or unknown. */
export function canRetry(messageState: MessageTransportState): boolean {
  return messageState === "failed" || messageState === "unknown";
}

/**
 * Handoff state is derived: delivered (the message was received) > superseded (a newer handoff replaced it) >
 * failed (the latest attempt failed) > pending. `delivered` and `superseded` are terminal (contracts.md).
 */
export function stateOfHandoff(messageState: MessageTransportState, supersededByHandoffId: string | undefined): HandoffState {
  if (messageState === "received") return "delivered";
  if (supersededByHandoffId !== undefined) return "superseded";
  if (messageState === "failed") return "failed";
  return "pending";
}
