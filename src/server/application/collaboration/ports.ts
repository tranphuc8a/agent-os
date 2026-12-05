import type { ParticipantKind, TransportReportOutcome } from "../../../shared/contracts/index.js";

/**
 * MOD-07 owns the Run; MOD-06 stores a `runId` only after this port verified it. `verified` may carry what the run
 * is about (its project, the tasks of its steps and the agents it captured) so the message can be checked against it; `closed` is a run that
 * already ended (a message is not tied to it any more); `unavailable` is for a source that cannot answer at all
 * (the runId is then refused, RUN_CONTEXT_UNAVAILABLE). An unverified `runId` is never stored.
 */
export type RunLookupResult =
  | { status: "verified"; taskId?: string; taskIds?: readonly string[]; projectId?: string; agentIds?: readonly string[] }
  | { status: "closed" }
  | { status: "not_found" }
  | { status: "unavailable" };

export type RunLookupPort = {
  lookup(runId: string): RunLookupResult;
};

export const runLookupUnavailable: RunLookupPort = { lookup: () => ({ status: "unavailable" }) };

/** Why a message to this kind of recipient can never reach a transport (`reasonCode` of the outbox evidence); undefined when it can. */
export type DeliveryRouting = (recipientKind: ParticipantKind) => string | undefined;

export type TransportDispatchRequest = {
  /**
   * Stable per attempt (`<messageId>:<attempt>`): a transport that receives the same key twice (a retry while the
   * first call is still outstanding) must treat it as one delivery.
   */
  idempotencyKey: string;
  messageId: string;
  attempt: number;
  recipientId: string;
  recipientKind: ParticipantKind;
  correlationId: string;
};

/**
 * What a transport observed about one attempt. `evidenceId` is its own stable id: reporting it twice is harmless (the
 * dispatcher prefixes it with the transport name, so it can never collide with an owner's id).
 */
export type TransportReport = {
  evidenceId: string;
  outcome: TransportReportOutcome;
  observedAt: string;
  sourceSequence?: number;
  reasonCode?: string;
};

/**
 * The way a message actually reaches a recipient (MOD-07/MOD-05 later). There is none by default: a message then
 * stays `unknown` with the reason `no_transport`. A transport reports only what it observed; `received` only when the recipient acknowledged.
 */
export type MessageTransportPort = {
  /** Becomes the `source` of the evidence it reports (a short lowercase identifier such as `transport.session`). */
  readonly name: string;
  deliver(request: TransportDispatchRequest, signal: AbortSignal): Promise<readonly TransportReport[]>;
};
