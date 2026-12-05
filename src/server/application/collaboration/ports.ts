import type { ParticipantKind, TransportOutcome } from "../../../shared/contracts/index.js";

/**
 * MOD-07 owns the Run. Until it exists nothing can be verified, so a message cannot be tied to a run: the
 * default port answers `unavailable` and a `runId` is refused (RUN_CONTEXT_UNAVAILABLE). An unverified `runId` is never stored.
 */
export type RunLookupResult =
  | { status: "verified"; taskId?: string }
  | { status: "not_found" }
  | { status: "unavailable" };

export type RunLookupPort = {
  lookup(runId: string): RunLookupResult;
};

export const runLookupUnavailable: RunLookupPort = { lookup: () => ({ status: "unavailable" }) };

export type TransportDispatchRequest = {
  messageId: string;
  attempt: number;
  recipientId: string;
  recipientKind: ParticipantKind;
  correlationId: string;
};

/** What a transport observed about one attempt. `evidenceId` is its own stable id: reporting it twice is harmless. */
export type TransportReport = {
  evidenceId: string;
  outcome: Exclude<TransportOutcome, "queued" | "timed_out">;
  observedAt: string;
  sourceSequence?: number;
  reasonCode?: string;
};

/**
 * The way a message actually reaches a recipient (MOD-07/MOD-05 later). There is none by default: a message then
 * stays `queued`. A transport reports only what it observed; `received` only when the recipient acknowledged.
 */
export type MessageTransportPort = {
  /** Becomes the `source` of the evidence it reports (a short lowercase identifier such as `transport.session`). */
  readonly name: string;
  deliver(request: TransportDispatchRequest, signal: AbortSignal): Promise<readonly TransportReport[]>;
};
