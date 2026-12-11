import {
  runtimeOutputEventSchema,
  runtimeSessionHandleSchema,
  SESSION_ERROR_CODES,
  SESSION_EVENT_TYPES,
  type RuntimeOutputEvent,
  type RuntimeSessionHandle,
  type RuntimeStopResult,
  type StopSessionInput,
} from "../../../shared/contracts/index.js";
import { isUnsettledLifecycle } from "../../domain/sessions/lifecycle.js";
import { DEFAULT_OUTPUT_LIMITS, type OutputBudgetLimits } from "../../domain/sessions/outputBudget.js";
import { findSession, recordNativeHandle } from "../../infrastructure/sqlite/sessionRepository.js";
import { withTransaction, type Tx, type UnitOfWorkDeps } from "../unitOfWork.js";
import { ingestRuntimeEvents, newIngestMemory, type IngestMemory } from "./outputIngest.js";
import {
  SessionPortError,
  type SessionProcessIdentity,
  type SessionRuntimePort,
  type SessionStartRequest,
} from "./runtimePort.js";
import {
  applySessionTransition,
  ownerEvidence,
  type SessionEventContext,
  type TransitionRequest,
} from "./sessionSupport.js";

export const DEFAULT_BATCH_MAX_EVENTS = 64;
export const DEFAULT_FLUSH_INTERVAL_MS = 25;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;
export const DEFAULT_DRAIN_GRACE_MS = 500;

export type SupervisorOptions = {
  uow: UnitOfWorkDeps;
  port: SessionRuntimePort;
  clock?: () => number;
  limits?: Partial<OutputBudgetLimits>;
  /** Events persisted per transaction at most (a burst is written in batches, never one transaction per line). */
  batchMaxEvents?: number;
  /** A partial batch is written after this much silence so output shows up promptly. */
  flushIntervalMs?: number;
  /** How long `shutdown()` waits for runtimes to confirm their stop. */
  shutdownTimeoutMs?: number;
  /** After the runtime confirmed a stop, how long the loop keeps reading what the runtime had already written. */
  drainGraceMs?: number;
  onError?: (error: unknown) => void;
};

type PendingStart = { request: SessionStartRequest; correlationId: string };

type LiveSession = {
  sessionId: string;
  handle: RuntimeSessionHandle;
  correlationId: string;
  memory: IngestMemory;
  /** A stop request is in flight: a stream that ends meanwhile is the stop path's business. */
  stopRequested: boolean;
  streamEnded: boolean;
  closing: boolean;
  closeSignal: Promise<"closed">;
  close: () => void;
  stopping: Promise<RuntimeStopResult> | undefined;
  iterator: AsyncIterator<RuntimeOutputEvent> | undefined;
};

export type StopOutcome = { kind: "not_live" } | { kind: "result"; result: RuntimeStopResult };

const TIMEOUT = Symbol("timeout");
const FLUSH = Symbol("flush");
const DRAIN_DONE = Symbol("drain-done");

function delay<T extends symbol = typeof TIMEOUT>(
  ms: number,
  token?: T,
): { promise: Promise<T | typeof TIMEOUT>; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<T | typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => {
      resolve(token ?? TIMEOUT);
    }, ms);
  });
  return {
    promise,
    cancel: () => {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

const hasVerified = (evidence: readonly { status: string }[]): boolean =>
  evidence.some((ref) => ref.status === "verified");

/**
 * Owns the in-memory side of live sessions: which handles are alive, the consumption of each runtime
 * output stream, and the commits that follow. Everything durable goes through short unit-of-work
 * transactions (state + events together, published after commit). The command handlers (MOD-05) stay
 * synchronous; this class does the asynchronous work they cannot: `port.start` after the `creating`
 * commit, the output loops, stop and send.
 */
export class SessionSupervisor {
  private readonly pending = new Map<string, PendingStart>();
  private readonly live = new Map<string, LiveSession>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly starting = new Set<Promise<void>>();
  private readonly limits: OutputBudgetLimits;
  private readonly batchMaxEvents: number;
  private readonly flushIntervalMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly drainGraceMs: number;
  private readonly clock: () => number;
  private readonly port: SessionRuntimePort;
  private readonly uow: UnitOfWorkDeps;
  private readonly onError: (error: unknown) => void;
  private shuttingDown = false;
  private disposed = false;

  constructor(options: SupervisorOptions) {
    this.uow = options.uow;
    this.port = options.port;
    this.clock = options.clock ?? Date.now;
    this.limits = { ...DEFAULT_OUTPUT_LIMITS, ...options.limits };
    this.batchMaxEvents = options.batchMaxEvents ?? DEFAULT_BATCH_MAX_EVENTS;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.drainGraceMs = options.drainGraceMs ?? DEFAULT_DRAIN_GRACE_MS;
    this.onError =
      options.onError ??
      ((error) => {
        console.error("agent-os: session supervisor error:", error instanceof Error ? error.message : error);
      });
  }

  /** Subscribes to the bus: a committed SessionCreated event is what makes a pending start run. */
  attach(): () => void {
    return this.uow.bus.subscribe((event) => {
      if (event.eventType === SESSION_EVENT_TYPES.created && event.entityType === "session") this.begin(event.entityId);
    });
  }

  /** Called by `session.start` inside its transaction; nothing runs until that transaction commits. */
  registerPendingStart(sessionId: string, request: SessionStartRequest, correlationId: string): void {
    this.pending.set(sessionId, { request, correlationId });
  }

  hasLive(sessionId: string): boolean {
    return this.live.has(sessionId);
  }

  liveCount(): number {
    return this.live.size;
  }

  /** Resolves when every start that is running right now has reached `running` or failed (output loops may go on). */
  async whenStarted(): Promise<void> {
    while (this.starting.size > 0) await Promise.allSettled([...this.starting]);
  }

  /** Resolves when every start, output loop and stop has finished (a loop ends only with its stream). */
  async idle(): Promise<void> {
    while (this.tasks.size > 0) await Promise.allSettled([...this.tasks]);
  }

  private ctxFor(correlationId: string): SessionEventContext {
    return { now: () => new Date(this.clock()).toISOString(), correlationId };
  }

  private track(task: Promise<void>): void {
    const guarded = task.catch(this.onError).finally(() => {
      this.tasks.delete(guarded);
    });
    this.tasks.add(guarded);
  }

  private begin(sessionId: string): void {
    const entry = this.pending.get(sessionId);
    if (entry === undefined) return;
    this.pending.delete(sessionId);
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    this.starting.add(started);
    void started.then(() => this.starting.delete(started));
    this.track(this.runSession(sessionId, entry, markStarted));
  }

  private transact(correlationId: string, fn: (tx: Tx, ctx: SessionEventContext) => void): void {
    if (this.disposed || !this.uow.db.open) return;
    const ctx = this.ctxFor(correlationId);
    withTransaction(this.uow, (tx) => {
      fn(tx, ctx);
    });
  }

  private failSession(sessionId: string, correlationId: string, request: Omit<TransitionRequest, "to">): void {
    this.transact(correlationId, (tx, ctx) => {
      const session = findSession(tx.db, sessionId);
      if (session === undefined || !isUnsettledLifecycle(session.lifecycle)) return;
      applySessionTransition(tx, ctx, session, { ...request, to: "failed" });
    });
  }

  private async stopQuietly(handle: RuntimeSessionHandle, correlationId: string): Promise<void> {
    try {
      await this.port.stop({ handle, reason: "runtime_error", correlationId });
    } catch (error) {
      this.onError(error);
    }
  }

  private async runSession(sessionId: string, entry: PendingStart, markStarted: () => void): Promise<void> {
    let running: { live: LiveSession; output: AsyncIterable<RuntimeOutputEvent> } | undefined;
    try {
      running = await this.startPhase(sessionId, entry);
    } finally {
      markStarted();
    }
    if (running !== undefined) await this.consume(running.live, running.output);
  }

  private async startPhase(
    sessionId: string,
    entry: PendingStart,
  ): Promise<{ live: LiveSession; output: AsyncIterable<RuntimeOutputEvent> } | undefined> {
    const { request, correlationId } = entry;
    const at = (): string => new Date(this.clock()).toISOString();
    if (this.shuttingDown) {
      this.failSession(sessionId, correlationId, {
        reasonCode: SESSION_ERROR_CODES.startFailed,
        evidence: [ownerEvidence(at())],
      });
      return;
    }

    let started;
    try {
      started = await this.port.start(request);
    } catch (error) {
      const code = error instanceof SessionPortError ? error.code : SESSION_ERROR_CODES.startFailed;
      this.failSession(sessionId, correlationId, { reasonCode: code, evidence: [ownerEvidence(at())] });
      return;
    }

    const parsed = runtimeSessionHandleSchema.safeParse(started.handle);
    const handleOk =
      parsed.success &&
      parsed.data.sessionId === sessionId &&
      parsed.data.runtimeId === request.session.runtimeId &&
      hasVerified(parsed.data.evidence);
    if (!parsed.success || !handleOk) {
      if (parsed.success) await this.stopQuietly(parsed.data, correlationId);
      this.failSession(sessionId, correlationId, {
        reasonCode: SESSION_ERROR_CODES.startFailed,
        evidence: [ownerEvidence(at())],
      });
      return;
    }
    const handle = parsed.data;
    const live = this.makeLive(sessionId, handle, correlationId);

    if (this.shuttingDown) {
      await this.stopAndApply(live, "shutdown");
      return;
    }
    try {
      this.transact(correlationId, (tx, ctx) => {
        const session = findSession(tx.db, sessionId);
        if (session === undefined || session.lifecycle !== "creating") throw new Error("session is no longer creating");
        recordNativeHandle(tx.db, sessionId, {
          nativeHandleId: handle.nativeHandleId,
          ...nativeIdentity(started.process),
        });
        applySessionTransition(tx, ctx, session, { to: "running", evidence: handle.evidence });
      });
    } catch (error) {
      await this.stopQuietly(handle, correlationId);
      this.failSession(sessionId, correlationId, {
        reasonCode: SESSION_ERROR_CODES.startFailed,
        evidence: [ownerEvidence(at())],
      });
      throw error;
    }
    this.live.set(sessionId, live);
    return { live, output: started.output };
  }

  private makeLive(sessionId: string, handle: RuntimeSessionHandle, correlationId: string): LiveSession {
    let close: () => void = () => undefined;
    const closeSignal = new Promise<"closed">((resolve) => {
      close = () => {
        resolve("closed");
      };
    });
    return {
      sessionId,
      handle,
      correlationId,
      memory: newIngestMemory(),
      stopRequested: false,
      streamEnded: false,
      closing: false,
      closeSignal,
      close,
      stopping: undefined,
      iterator: undefined,
    };
  }

  private flush(live: LiveSession, batch: RuntimeOutputEvent[]): void {
    if (batch.length === 0) return;
    const valid: RuntimeOutputEvent[] = [];
    for (const raw of batch) {
      const parsed = runtimeOutputEventSchema.safeParse(raw);
      if (parsed.success && parsed.data.sessionId === live.sessionId) valid.push(parsed.data);
    }
    if (valid.length === 0) return;
    try {
      this.transact(live.correlationId, (tx, ctx) => {
        ingestRuntimeEvents(tx, ctx, live.sessionId, valid, live.memory, this.limits);
      });
    } catch (error) {
      this.onError(error);
    }
  }

  private async consume(live: LiveSession, output: AsyncIterable<RuntimeOutputEvent>): Promise<void> {
    const iterator = output[Symbol.asyncIterator]();
    live.iterator = iterator;
    let batch: RuntimeOutputEvent[] = [];
    let next: Promise<IteratorResult<RuntimeOutputEvent>> | undefined;
    let drain: ReturnType<typeof delay<typeof DRAIN_DONE>> | undefined;
    let failure: unknown;
    try {
      while (!this.disposed) {
        next ??= iterator.next();
        const flushTimer = batch.length === 0 ? undefined : delay(this.flushIntervalMs, FLUSH);
        const racers: Promise<unknown>[] = [next];
        if (drain === undefined) racers.push(live.closeSignal);
        else racers.push(drain.promise);
        if (flushTimer !== undefined) racers.push(flushTimer.promise);
        const winner = (await Promise.race(racers)) as
          | IteratorResult<RuntimeOutputEvent>
          | "closed"
          | typeof FLUSH
          | typeof DRAIN_DONE;
        flushTimer?.cancel();
        if (winner === "closed") {
          // The runtime confirmed its stop: take what it already wrote (a bounded grace), then leave.
          drain = delay(this.drainGraceMs, DRAIN_DONE);
          continue;
        }
        if (winner === FLUSH) {
          this.flush(live, batch);
          batch = [];
          continue;
        }
        if (winner === DRAIN_DONE) break;
        next = undefined;
        if (winner.done === true) {
          live.streamEnded = true;
          break;
        }
        batch.push(winner.value);
        if (batch.length >= this.batchMaxEvents || winner.value.outputType === "state") {
          this.flush(live, batch);
          batch = [];
        }
      }
    } catch (error) {
      failure = error;
      live.streamEnded = true;
    }
    drain?.cancel();
    this.flush(live, batch);
    if (live.closing) {
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
    }
    if (failure !== undefined) this.onError(failure);
    this.finishStream(live);
  }

  private finishStream(live: LiveSession): void {
    if (!live.streamEnded) {
      this.live.delete(live.sessionId);
      return;
    }
    if (live.stopRequested) return;
    this.live.delete(live.sessionId);
    this.failEnded(live);
  }

  private failEnded(live: LiveSession): void {
    this.failSession(live.sessionId, live.correlationId, {
      reasonCode: SESSION_ERROR_CODES.streamEnded,
      evidence: [ownerEvidence(new Date(this.clock()).toISOString())],
    });
  }

  /**
   * Asks the runtime to stop a live session and returns its own result. It changes no stored state: the
   * caller (session.stop's handler, or shutdown) commits the outcome. A stop that is already in flight is
   * shared. A result that is not a verified `stopped` leaves the stream consumer running.
   */
  async stop(sessionId: string, reason: StopSessionInput["reason"], correlationId: string): Promise<StopOutcome> {
    const live = this.live.get(sessionId);
    if (live === undefined || live.closing) return { kind: "not_live" };
    live.stopping ??= this.runStop(live, reason, correlationId);
    return { kind: "result", result: await live.stopping };
  }

  private async runStop(
    live: LiveSession,
    reason: StopSessionInput["reason"],
    correlationId: string,
  ): Promise<RuntimeStopResult> {
    live.stopRequested = true;
    live.memory.stopReason = reason;
    let result: RuntimeStopResult;
    try {
      result = await this.port.stop({ handle: live.handle, reason, correlationId });
    } catch (error) {
      this.onError(error);
      result = { handle: live.handle, lifecycle: "unknown", evidence: [] };
    }
    const verifiedStop = result.lifecycle === "stopped" && hasVerified(result.evidence);
    if (verifiedStop) {
      live.closing = true;
      live.close();
      this.live.delete(live.sessionId);
    } else {
      live.stopRequested = false;
      live.memory.stopReason = undefined;
      live.stopping = undefined;
      if (live.streamEnded) {
        this.live.delete(live.sessionId);
        this.failEnded(live);
      }
    }
    return result;
  }

  /** Delivers one message to the runtime of a live session (the caller checked the lifecycle). */
  async send(sessionId: string, text: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (live === undefined || live.closing) {
      throw new SessionPortError(SESSION_ERROR_CODES.notLive, "Session has no live runtime handle");
    }
    try {
      await this.port.send(live.handle, text);
    } catch (error) {
      if (!(error instanceof SessionPortError)) this.onError(error);
      throw error;
    }
  }

  /**
   * Stops a live session and records it: the same supervisor stop and the same lifecycle transition (`stopped`, with
   * the stop reason) as `session.stop` and the shutdown. `stopped` only when the runtime confirmed with verified
   * evidence and the transition was committed; `unconfirmed` leaves the stored session as it was.
   */
  async stopAndRecord(sessionId: string, reason: StopSessionInput["reason"], correlationId: string): Promise<"stopped" | "unconfirmed" | "not_live"> {
    const outcome = await this.stop(sessionId, reason, correlationId);
    if (outcome.kind !== "result") return "not_live";
    const { result } = outcome;
    if (result.lifecycle !== "stopped" || !hasVerified(result.evidence)) return "unconfirmed";
    this.transact(correlationId, (tx, ctx) => {
      const session = findSession(tx.db, sessionId);
      if (session === undefined) return;
      applySessionTransition(tx, ctx, session, { to: "stopped", evidence: result.evidence, reasonCode: reason });
    });
    return "stopped";
  }

  private async stopAndApply(live: LiveSession, reason: StopSessionInput["reason"]): Promise<void> {
    this.live.set(live.sessionId, live);
    await this.stopAndRecord(live.sessionId, reason, live.correlationId);
  }

  /**
   * Stops every live session with reason `shutdown` and commits the ones the runtime confirms; waits at
   * most `shutdownTimeoutMs`. Whatever is not confirmed stays unsettled in the database and is failed by
   * the next start's restart recovery. After it returns the supervisor writes nothing more.
   */
  async shutdown(): Promise<void> {
    if (this.disposed) return;
    this.shuttingDown = true;
    const live = [...this.live.values()];
    const work = Promise.allSettled([
      ...live.map((entry) => this.stopAndApply(entry, "shutdown")),
      this.idle(),
    ]);
    const timer = delay(this.shutdownTimeoutMs);
    await Promise.race([work, timer.promise]);
    timer.cancel();
    this.dispose();
  }

  /** Stops all further writes (the database is about to close). Does not touch any runtime. */
  dispose(): void {
    this.disposed = true;
    for (const entry of this.live.values()) entry.close();
  }
}

function nativeIdentity(process: SessionProcessIdentity | undefined): { pid?: number; pidStartedAt?: string } {
  return process === undefined ? {} : { pid: process.pid, pidStartedAt: process.startedAt };
}
