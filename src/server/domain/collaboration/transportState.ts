import type {
  EvidenceConflict,
  HandoffState,
  MessageTransportState,
  TransportOutcome,
} from "../../../shared/contracts/index.js";

/**
 * State an observation proves. `stored` (the outbox row) and `timed_out` ("no answer arrived") both prove only that
 * the outcome is unknown: a missing answer is never read as a failure or as a receipt (CE-004), and being stored
 * says nothing about any transport.
 */
export function stateOfOutcome(outcome: TransportOutcome): MessageTransportState {
  return outcome === "timed_out" || outcome === "stored" ? "unknown" : outcome;
}

/**
 * Evidence order inside one attempt: stored < queued < timed_out < sent < failed < received, i.e. by state
 * `queued < unknown < sent < failed < received` (`stored` is the floor and also reads as `unknown`).
 * The state of an attempt is the state of the HIGHEST evidence row, so it does not depend on the order in which the
 * rows arrived and nothing ever moves it down (CE-006): positive evidence that arrives late is never lost. A verified
 * `sent` that follows a `timed_out` makes the attempt `sent`; a `failed` report is beaten by a recipient's `received`.
 * Rows that contradict each other stay in the history and raise `evidenceConflict` (see conflictsOfAttempt).
 */
const OUTCOME_RANK: Readonly<Record<TransportOutcome, number>> = {
  stored: 0,
  queued: 1,
  timed_out: 2,
  sent: 3,
  failed: 4,
  received: 5,
};

export const rankOfOutcome = (outcome: TransportOutcome): number => OUTCOME_RANK[outcome];

const STATE_RANK: Readonly<Record<MessageTransportState, number>> = {
  queued: 1,
  unknown: 2,
  sent: 3,
  failed: 4,
  received: 5,
};

export const rankOfState = (state: MessageTransportState): number => STATE_RANK[state];

export const maxOutcome = (a: TransportOutcome, b: TransportOutcome): TransportOutcome =>
  OUTCOME_RANK[a] >= OUTCOME_RANK[b] ? a : b;

/** `unknown` when there is no evidence at all: nothing was verified. */
export function stateOfAttempt(outcomes: readonly TransportOutcome[]): MessageTransportState {
  let best: TransportOutcome | undefined;
  for (const outcome of outcomes) best = best === undefined ? outcome : maxOutcome(best, outcome);
  return best === undefined ? "unknown" : stateOfOutcome(best);
}

/** Contradictions inside one attempt. They never change the state (the order decides it); they are flagged. */
export function conflictsOfAttempt(outcomes: readonly TransportOutcome[]): EvidenceConflict[] {
  const has = (outcome: TransportOutcome): boolean => outcomes.includes(outcome);
  const found: EvidenceConflict[] = [];
  if (has("failed") && has("received")) found.push("failed_and_received");
  if (has("sent") && has("timed_out")) found.push("sent_and_timed_out");
  return found;
}

export type AttemptEvidence = { attempt: number; outcomes: readonly TransportOutcome[] };

/**
 * Message state: `received` as soon as any attempt was received (a receipt of an older attempt still proves the
 * recipient has the message); otherwise the state of the LATEST attempt. A retry is a new attempt, so a message
 * whose first attempt was `failed` shows `unknown` (stored) again while the linked retry waits: the earlier attempts
 * stay visible in the attempt history, nothing is overwritten.
 */
export function stateOfMessage(attempts: readonly AttemptEvidence[]): MessageTransportState {
  if (attempts.length === 0) return "unknown";
  const states = attempts.map((entry) => ({ attempt: entry.attempt, state: stateOfAttempt(entry.outcomes) }));
  if (states.some((entry) => entry.state === "received")) return "received";
  const latest = states.reduce((best, entry) => (entry.attempt > best.attempt ? entry : best));
  return latest.state;
}

/** Every contradiction the evidence of a message shows, each kind once: per attempt, and a receipt after the handoff was superseded. */
export function conflictsOfMessage(attempts: readonly AttemptEvidence[], handoffSuperseded: boolean): EvidenceConflict[] {
  const found = new Set<EvidenceConflict>(attempts.flatMap((entry) => conflictsOfAttempt(entry.outcomes)));
  if (handoffSuperseded && attempts.some((entry) => entry.outcomes.includes("received"))) {
    found.add("received_after_superseded");
  }
  return [...found];
}

/**
 * A linked retry is allowed only when the latest attempt ENDED without a receipt or a verified send: `failed`, or
 * `unknown` because a timeout was recorded. An attempt that is only stored, queued, sent or received is still in
 * flight or done; a retry would duplicate it.
 */
export function canRetry(latestAttemptOutcomes: readonly TransportOutcome[]): boolean {
  const state = stateOfAttempt(latestAttemptOutcomes);
  return state === "failed" || (state === "unknown" && latestAttemptOutcomes.includes("timed_out"));
}

/**
 * Handoff state is derived: superseded (a newer handoff replaced it) > delivered (the message was received) >
 * failed (the latest attempt failed) > pending. A handoff can only be superseded while it is `pending` or `failed`,
 * so `superseded` is terminal: a receipt that arrives afterwards stays in the evidence (state of the MESSAGE is
 * `received`, with `evidenceConflict`) but does not turn the handoff into `delivered`.
 */
export function stateOfHandoff(messageState: MessageTransportState, supersededByHandoffId: string | undefined): HandoffState {
  if (supersededByHandoffId !== undefined) return "superseded";
  if (messageState === "received") return "delivered";
  if (messageState === "failed") return "failed";
  return "pending";
}
