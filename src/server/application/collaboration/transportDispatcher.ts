import {
  COLLABORATION_DISPATCHER_SOURCE,
  COLLABORATION_EVENT_TYPES,
  COLLABORATION_REASON_CODE_MAX_LENGTH,
} from "../../../shared/contracts/index.js";
import { findMessage } from "../../infrastructure/sqlite/collaborationRepository.js";
import type { StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import type { MessageTransportPort, TransportDispatchRequest, TransportReport } from "./ports.js";
import { recordTransportEvidence, type TransportEvidenceInput } from "./transportEvidence.js";

export type DispatcherOptions = {
  uow: UnitOfWorkDeps;
  transport: MessageTransportPort;
  clock: () => number;
  /** A transport that gave no answer within this time is recorded as `unknown`. */
  timeoutMs: number;
  onError?: (error: unknown) => void;
};

const iso = (clock: () => number): string => new Date(clock()).toISOString();

function queuedAttemptOf(event: StoredEvent): { messageId: string; attempt: number } | undefined {
  if (event.eventType !== COLLABORATION_EVENT_TYPES.messageCreated && event.eventType !== COLLABORATION_EVENT_TYPES.transportRecorded) {
    return undefined;
  }
  const payload = event.payload as { messageId?: unknown; attempt?: unknown; outcome?: unknown };
  if (payload.outcome !== "queued" || typeof payload.messageId !== "string" || typeof payload.attempt !== "number") {
    return undefined;
  }
  return { messageId: payload.messageId, attempt: payload.attempt };
}

/**
 * Hands every committed `queued` attempt addressed to an agent to the transport (after commit, outside any transaction)
 * and stores what the transport REPORTS as evidence. It writes nothing the transport did not say: no answer within the
 * timeout is `timed_out` (state `unknown`), never `failed` or `received`; a late report after a timeout is still stored
 * and, by the evidence order, can only move the state up. Without a transport the dispatcher does not exist.
 */
export class TransportDispatcher {
  private readonly inflight = new Set<Promise<void>>();
  private disposed = false;

  constructor(private readonly options: DispatcherOptions) {}

  attach(): () => void {
    return this.options.uow.bus.subscribe((event) => {
      const queued = queuedAttemptOf(event);
      if (queued !== undefined) this.start(queued.messageId, queued.attempt);
    });
  }

  /** Resolves when every dispatch started so far has finished (tests, shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.inflight]);
  }

  dispose(): void {
    this.disposed = true;
  }

  private start(messageId: string, attempt: number): void {
    if (this.disposed) return;
    const message = findMessage(this.options.uow.db, messageId);
    if (message === undefined || message.recipientKind !== "agent") return;
    const request: TransportDispatchRequest = {
      messageId,
      attempt,
      recipientId: message.recipientId,
      recipientKind: message.recipientKind,
      correlationId: message.correlationId,
    };
    const run = this.dispatch(request).finally(() => this.inflight.delete(run));
    this.inflight.add(run);
  }

  private dispatch(request: TransportDispatchRequest): Promise<void> {
    const { transport, timeoutMs } = this.options;
    return new Promise<void>((resolve) => {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        this.record(request, [this.unknown(request, `timeout:attempt-${request.attempt}`, "timeout")]);
        resolve();
      }, timeoutMs);
      const failed = (): void => {
        clearTimeout(timer);
        if (!timedOut) this.record(request, [this.unknown(request, `error:attempt-${request.attempt}`, "transport_error")]);
        resolve();
      };
      const reported = (reports: readonly TransportReport[]): void => {
        clearTimeout(timer);
        this.record(
          request,
          reports.map((report) => ({
            messageId: request.messageId,
            attempt: request.attempt,
            evidenceId: report.evidenceId,
            outcome: report.outcome,
            source: transport.name,
            observedAt: report.observedAt,
            ...(report.sourceSequence === undefined ? {} : { sourceSequence: report.sourceSequence }),
            ...(report.reasonCode === undefined ? {} : { reasonCode: report.reasonCode.slice(0, COLLABORATION_REASON_CODE_MAX_LENGTH) }),
          })),
        );
        resolve();
      };
      try {
        transport.deliver(request, controller.signal).then(reported, failed);
      } catch {
        failed();
      }
    });
  }

  private unknown(request: TransportDispatchRequest, evidenceId: string, reasonCode: string): TransportEvidenceInput {
    return {
      messageId: request.messageId,
      attempt: request.attempt,
      evidenceId,
      outcome: "timed_out",
      source: COLLABORATION_DISPATCHER_SOURCE,
      observedAt: iso(this.options.clock),
      reasonCode,
    };
  }

  private record(request: TransportDispatchRequest, items: readonly TransportEvidenceInput[]): void {
    if (this.disposed) return;
    for (const item of items) {
      try {
        const outcome = withTransaction(this.options.uow, (tx) =>
          recordTransportEvidence(tx, { now: () => iso(this.options.clock), correlationId: request.correlationId }, item),
        );
        if (!outcome.ok) this.options.onError?.(new Error(`transport evidence refused: ${outcome.error.code}`));
      } catch (error) {
        this.options.onError?.(error);
      }
    }
  }
}
