import { z } from "zod";
import {
  COLLABORATION_DISPATCHER_SOURCE,
  COLLABORATION_EVENT_TYPES,
  COLLABORATION_OUTBOX_SOURCE,
  COLLABORATION_QUEUED_STALE_MS,
  COLLABORATION_REASON_CODE_MAX_LENGTH,
  COLLABORATION_RESERVED_EVIDENCE_PREFIXES,
  COLLABORATION_SWEEP_INTERVAL_MS,
  hasDisallowedControlCharacters,
  transportReportOutcomeSchema,
} from "../../../shared/contracts/index.js";
import { findMessage } from "../../infrastructure/sqlite/collaborationRepository.js";
import type { StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import { sweepUnansweredAttempts } from "./deliverySweep.js";
import type { MessageTransportPort, TransportDispatchRequest } from "./ports.js";
import { dispatchEvidenceId, recordTransportEvidence, type TransportEvidenceInput } from "./transportEvidence.js";

export type DispatcherOptions = {
  uow: UnitOfWorkDeps;
  transport: MessageTransportPort;
  clock: () => number;
  /** A transport that gave no answer within this time is recorded as `unknown`. */
  timeoutMs: number;
  /** An attempt handed over and unanswered for this long is closed by the sweep (`timed_out`). */
  staleMs?: number;
  sweepIntervalMs?: number;
  onError?: (error: unknown) => void;
};

const iso = (clock: () => number): string => new Date(clock()).toISOString();

const SOURCE_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
const OWNER_NAME = /^collaboration(\.|$)/;

/** The id a transport picks is capped so that `<name>:<id>` always fits the 200 characters of an evidence id. */
const TRANSPORT_EVIDENCE_ID_MAX = 135;

/** What a transport may say. Strict: an unknown field, a wrong type or an outcome it may not report is refused. */
const transportReportSchema = z.strictObject({
  evidenceId: z.string().min(1).max(TRANSPORT_EVIDENCE_ID_MAX),
  outcome: transportReportOutcomeSchema,
  observedAt: z.iso.datetime(),
  sourceSequence: z.number().int().nonnegative().optional(),
  reasonCode: z
    .string()
    .min(1)
    .refine((value) => !hasDisallowedControlCharacters(value))
    .optional(),
});

/** Only a freshly STORED attempt asks for a hand-over; the evidence the dispatcher or a transport writes never does. */
function storedAttemptOf(event: StoredEvent): { messageId: string; attempt: number } | undefined {
  if (event.eventType !== COLLABORATION_EVENT_TYPES.messageCreated && event.eventType !== COLLABORATION_EVENT_TYPES.transportRecorded) {
    return undefined;
  }
  const payload = event.payload as { messageId?: unknown; attempt?: unknown; outcome?: unknown; source?: unknown };
  if (payload.outcome !== "stored" || typeof payload.messageId !== "string" || typeof payload.attempt !== "number") {
    return undefined;
  }
  if (event.eventType === COLLABORATION_EVENT_TYPES.transportRecorded && payload.source !== COLLABORATION_OUTBOX_SOURCE) {
    return undefined;
  }
  return { messageId: payload.messageId, attempt: payload.attempt };
}

/**
 * Hands every committed attempt addressed to an agent to the transport and stores what the transport REPORTS as
 * evidence. Everything runs after commit, outside the publish call stack (a listener only schedules): the dispatcher
 * first records the hand-over (`queued`, the only row that proves that state) and only then calls the transport, so
 * a duplicate trigger cannot deliver twice. It writes nothing the transport did not say: no answer within the
 * timeout is `timed_out` (state `unknown`), never `failed` or `received`; a late report after a timeout is still
 * stored and, by the evidence order, can only move the state up. The transport cannot choose the source, the
 * outcome set or an evidence id outside its own prefix. Without a transport the dispatcher does not exist.
 */
export class TransportDispatcher {
  private readonly inflight = new Set<Promise<void>>();
  private readonly cancels = new Set<() => void>();
  private readonly scheduled = new Set<NodeJS.Immediate>();
  private readonly source: string;
  private sweepTimer: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(private readonly options: DispatcherOptions) {
    const name = options.transport.name;
    if (
      typeof name !== "string" ||
      !SOURCE_PATTERN.test(name) ||
      OWNER_NAME.test(name) ||
      (COLLABORATION_RESERVED_EVIDENCE_PREFIXES as readonly string[]).includes(name)
    ) {
      throw new Error("The transport name must be a lowercase identifier that is not reserved by the collaboration owner");
    }
    this.source = name;
  }

  attach(): () => void {
    const unsubscribe = this.options.uow.bus.subscribe((event) => {
      const target = storedAttemptOf(event);
      if (target === undefined || this.disposed) return;
      const handle = setImmediate(() => {
        this.scheduled.delete(handle);
        this.safely(() => this.start(target.messageId, target.attempt));
      });
      this.scheduled.add(handle);
    });
    this.sweepTimer = setInterval(() => this.sweep(), this.options.sweepIntervalMs ?? COLLABORATION_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
    return unsubscribe;
  }

  /** Resolves when every dispatch scheduled or started so far has finished (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.scheduled.size > 0 || this.inflight.size > 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await Promise.allSettled([...this.inflight]);
    }
  }

  /** Closes the attempts that were handed over and stayed unanswered for the stale period. */
  sweep(): number {
    if (this.disposed) return 0;
    const { clock, onError } = this.options;
    try {
      return sweepUnansweredAttempts(this.options.uow, {
        now: clock,
        cutoffMs: clock() - (this.options.staleMs ?? COLLABORATION_QUEUED_STALE_MS),
        reasonCode: "stale_queued",
        ...(onError === undefined ? {} : { onError }),
      });
    } catch (error) {
      onError?.(error);
      return 0;
    }
  }

  /** Stops everything this dispatcher scheduled: timers, pending hand-overs and calls in flight (their `idle()` resolves). */
  dispose(): void {
    this.disposed = true;
    if (this.sweepTimer !== undefined) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    for (const handle of this.scheduled) clearImmediate(handle);
    this.scheduled.clear();
    for (const cancel of [...this.cancels]) cancel();
  }

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  private start(messageId: string, attempt: number): void {
    if (this.disposed) return;
    const message = findMessage(this.options.uow.db, messageId);
    if (message === undefined || message.recipientKind !== "agent") return;
    const request: TransportDispatchRequest = {
      idempotencyKey: `${messageId}:${attempt}`,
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
    const handedOver = this.record(request, [
      {
        messageId: request.messageId,
        attempt: request.attempt,
        evidenceId: dispatchEvidenceId(request.attempt),
        outcome: "queued",
        source: COLLABORATION_DISPATCHER_SOURCE,
        observedAt: iso(this.options.clock),
      },
    ]);
    if (handedOver !== 1) return Promise.resolve();
    const { transport, timeoutMs } = this.options;
    return new Promise<void>((resolve) => {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        this.safely(() => this.recordUnknown(request, `timeout:attempt-${request.attempt}`, "timeout"));
        settle();
      }, timeoutMs);
      timer.unref();
      const settle = (): void => {
        clearTimeout(timer);
        this.cancels.delete(cancel);
        resolve();
      };
      const cancel = (): void => {
        controller.abort();
        settle();
      };
      this.cancels.add(cancel);
      const onReports = (value: unknown): void => {
        clearTimeout(timer);
        this.safely(() => this.recordReports(request, value, timedOut));
        settle();
      };
      const onFailure = (): void => {
        clearTimeout(timer);
        if (!timedOut) this.safely(() => this.recordUnknown(request, `error:attempt-${request.attempt}`, "transport_error"));
        settle();
      };
      let call: Promise<unknown>;
      try {
        call = Promise.resolve(transport.deliver(request, controller.signal));
      } catch {
        onFailure();
        return;
      }
      call.then(onReports).catch(onFailure);
    });
  }

  private recordReports(request: TransportDispatchRequest, value: unknown, afterTimeout: boolean): void {
    const accepted: TransportEvidenceInput[] = [];
    const items: unknown[] = Array.isArray(value) ? value : [];
    for (const item of items) {
      const report = transportReportSchema.safeParse(item);
      if (!report.success) {
        this.options.onError?.(new Error("invalid transport report"));
        continue;
      }
      const { evidenceId, outcome, observedAt, sourceSequence, reasonCode } = report.data;
      accepted.push({
        messageId: request.messageId,
        attempt: request.attempt,
        evidenceId: `${this.source}:${evidenceId}`,
        outcome,
        source: this.source,
        observedAt,
        ...(sourceSequence === undefined ? {} : { sourceSequence }),
        ...(reasonCode === undefined ? {} : { reasonCode: reasonCode.slice(0, COLLABORATION_REASON_CODE_MAX_LENGTH) }),
      });
    }
    if (accepted.length === 0) {
      if (!Array.isArray(value)) this.options.onError?.(new Error("transport answered with something that is not a list"));
      if (!afterTimeout) {
        const reason = Array.isArray(value) && value.length === 0 ? "empty_report" : "invalid_report";
        this.recordUnknown(request, `error:attempt-${request.attempt}`, reason);
      }
      return;
    }
    this.record(request, accepted);
  }

  private recordUnknown(request: TransportDispatchRequest, evidenceId: string, reasonCode: string): void {
    this.record(request, [
      {
        messageId: request.messageId,
        attempt: request.attempt,
        evidenceId,
        outcome: "timed_out",
        source: COLLABORATION_DISPATCHER_SOURCE,
        observedAt: iso(this.options.clock),
        reasonCode,
      },
    ]);
  }

  /** Stores each item in its own unit of work; returns how many were newly recorded (duplicates and refusals do not count). */
  private record(request: TransportDispatchRequest, items: readonly TransportEvidenceInput[]): number {
    if (this.disposed) return 0;
    let recorded = 0;
    for (const item of items) {
      try {
        const outcome = withTransaction(this.options.uow, (tx) =>
          recordTransportEvidence(tx, { now: () => iso(this.options.clock), correlationId: request.correlationId }, item),
        );
        if (!outcome.ok) this.options.onError?.(new Error(`transport evidence refused: ${outcome.error.code}`));
        else if (outcome.data.recorded) recorded += 1;
      } catch (error) {
        this.options.onError?.(error);
      }
    }
    return recorded;
  }
}
