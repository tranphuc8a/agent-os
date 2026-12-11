import {
  AGENT_EVENT_TYPES,
  APPROVAL_EVENT_TYPES,
  ORCHESTRATION_EVENT_TYPES,
  ORCHESTRATION_RETRY_BACKOFF_BASE_MS,
  ORCHESTRATION_RETRY_BACKOFF_MAX_MS,
  ORCHESTRATION_SCHEDULER_SWEEP_INTERVAL_MS,
  PROJECT_EVENT_TYPES,
  RUNTIME_EVENT_TYPES,
  SESSION_EVENT_TYPES,
  TASK_EVENT_TYPES,
} from "../../../shared/contracts/index.js";
import type { StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";
import { listActiveRunIds, listUnsettledControls } from "../../infrastructure/sqlite/orchestrationRepository.js";
import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { reconcileControls, type GateObserver } from "./runControlCommands.js";
import { expireRunIfDue } from "./runStop.js";
import { RunStopper } from "./runStopper.js";
import { runSchedulerStep } from "./schedulerSteps.js";
import type { SchedulerPorts } from "./schedulerPorts.js";

/** A pass stops after this many steps for one run: a bound against a plan that never settles (the next wake continues). */
export const MAX_STEPS_PER_RUN_PASS = 200;

/**
 * Changes that can alter the answer to a dispatch the scheduler could not make (MOD-09's approvals and permissions,
 * the task, the agent, its runtime, the workspace). Such an event ends every backoff: the nodes are asked again.
 */
const RETRY_SIGNALS: ReadonlySet<string> = new Set([
  APPROVAL_EVENT_TYPES.approved,
  APPROVAL_EVENT_TYPES.denied,
  APPROVAL_EVENT_TYPES.expired,
  APPROVAL_EVENT_TYPES.cancelled,
  APPROVAL_EVENT_TYPES.consumed,
  TASK_EVENT_TYPES.statusChanged,
  TASK_EVENT_TYPES.updated,
  AGENT_EVENT_TYPES.updated,
  AGENT_EVENT_TYPES.enabled,
  AGENT_EVENT_TYPES.disabled,
  AGENT_EVENT_TYPES.deleted,
  RUNTIME_EVENT_TYPES.lifecycleChanged,
  RUNTIME_EVENT_TYPES.probed,
  RUNTIME_EVENT_TYPES.executableChanged,
  PROJECT_EVENT_TYPES.updated,
  PROJECT_EVENT_TYPES.archived,
  PROJECT_EVENT_TYPES.grantChanged,
  PROJECT_EVENT_TYPES.accessibilityChanged,
]);

/** Events that can change what the scheduler should do; everything else (output lines, the scheduler's own events) is ignored. */
const WAKING_EVENTS: ReadonlySet<string> = new Set([
  ORCHESTRATION_EVENT_TYPES.runStarted,
  ORCHESTRATION_EVENT_TYPES.runControlRecorded,
  ORCHESTRATION_EVENT_TYPES.nodeRetryAuthorized,
  SESSION_EVENT_TYPES.lifecycleChanged,
  TASK_EVENT_TYPES.criterionVerified,
  ...RETRY_SIGNALS,
]);

/** How long a node that could not be dispatched is left alone after its `failures`-th refusal in a row. */
export function retryBackoffMs(failures: number): number {
  return Math.min(ORCHESTRATION_RETRY_BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1), ORCHESTRATION_RETRY_BACKOFF_MAX_MS);
}

export type SchedulerOptions = {
  uow: UnitOfWorkDeps;
  ports: SchedulerPorts;
  clock: () => number;
  observeGate: GateObserver;
  sweepIntervalMs?: number;
  /** What went wrong, and for which run when one run's step failed (the other runs go on). */
  onError?: (error: unknown, context?: { runId?: string }) => void;
};

/**
 * Runs the runs. It wakes on the events above and on a periodic sweep that only catches what no event announced; a
 * bus listener does nothing but schedule (`setImmediate`), so no database work and no adapter code runs inside a
 * publish. A pass walks the runs that have not ended and performs one transactional step at a time until nothing is
 * left to do. Wake-ups coalesce: two events before the pass runs are one pass, and because every step decides and
 * writes in one transaction against the stored facts, even overlapping passes could not exceed a run's limits.
 */
export class RunScheduler {
  private scheduled: NodeJS.Immediate | undefined;
  private sweepTimer: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;
  private passing = false;
  private rerun = false;
  private disposed = false;
  /** A run whose step threw is left alone for a while (same backoff), so one broken run neither floods the log nor starves the others. */
  private readonly faults = new Map<string, { failures: number; notBefore: number }>();
  /** Per run and node: refusals in a row and the time before which the node is not asked again (memory only: a restart asks once). */
  private readonly refusals = new Map<string, { failures: number; notBefore: number }>();

  private readonly stopper: RunStopper;

  constructor(private readonly options: SchedulerOptions) {
    this.stopper = new RunStopper({
      uow: options.uow,
      port: options.ports.sessionStop,
      clock: options.clock,
      onProgress: () => this.wake(),
      onError: (error) => options.onError?.(error),
    });
  }

  attach(): () => void {
    if (this.unsubscribe !== undefined) throw new Error("the scheduler is already attached");
    this.unsubscribe = this.options.uow.bus.subscribe((event: StoredEvent) => {
      this.noteRedrive(event);
      if (this.noteEvent(event.eventType)) this.wake();
    });
    this.sweepTimer = setInterval(() => this.wake(), this.options.sweepIntervalMs ?? ORCHESTRATION_SCHEDULER_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
    return () => this.dispose();
  }

  /**
   * What an event means for the scheduler: a change that can alter a refusal ends every backoff (the nodes are asked
   * again on the next pass). Returns whether the event is one that should wake a pass.
   */
  noteEvent(eventType: string): boolean {
    if (RETRY_SIGNALS.has(eventType)) this.refusals.clear();
    if (eventType === SESSION_EVENT_TYPES.lifecycleChanged) this.stopper.sessionChanged();
    return WAKING_EVENTS.has(eventType);
  }

  /** A user's repeated stop request names the control whose sessions are to be tried again. */
  noteRedrive(event: StoredEvent): void {
    if (event.eventType !== ORCHESTRATION_EVENT_TYPES.runControlRecorded) return;
    const payload = event.payload as { redrive?: unknown; controlId?: unknown } | null;
    if (payload?.redrive === true && typeof payload.controlId === "string") this.stopper.redrive(payload.controlId);
  }

  /** Asks for a pass soon; calls before it runs collapse into one. */
  wake(): void {
    if (this.disposed || this.scheduled !== undefined) return;
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      this.pass();
    });
  }

  /** Resolves when no pass is scheduled or running (tests, shutdown). */
  async idle(): Promise<void> {
    do {
      while (this.scheduled !== undefined || this.passing) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await this.stopper.idle();
    } while (this.scheduled !== undefined || this.passing);
  }

  /** One synchronous pass over every run that has not ended. */
  pass(): void {
    if (this.disposed) return;
    if (this.passing) {
      this.rerun = true;
      return;
    }
    this.passing = true;
    try {
      do {
        this.rerun = false;
        this.enforceTimeLimits();
        this.settleControls();
        this.stopper.kick();
        const runIds = listActiveRunIds(this.options.uow.db);
        for (const runId of runIds) {
          if (this.disposed) return;
          this.drive(runId);
        }
        this.settleControls();
        this.forgetEndedRuns(runIds);
      } while (this.rerun && !this.disposed);
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.passing = false;
    }
  }

  /** A run whose confirmed time limit has passed gets a stop of its own (the same path as the user's stop). */
  private enforceTimeLimits(): void {
    for (const runId of listActiveRunIds(this.options.uow.db)) {
      try {
        expireRunIfDue(this.options.uow, this.options.clock, runId, this.options.observeGate);
      } catch (error) {
        this.options.onError?.(error, { runId });
      }
    }
  }

  /** Pauses, resumes and stops whose gate or sessions could not be verified when they were asked are tried again. */
  private settleControls(): void {
    try {
      const unsettled = listUnsettledControls(this.options.uow.db).map((control) => control.controlId);
      if (unsettled.length > 0) reconcileControls(this.options.uow, this.options.observeGate, this.options.clock, unsettled);
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  private drive(runId: string): void {
    const now = this.options.clock();
    if ((this.faults.get(runId)?.notBefore ?? 0) > now) return;
    const skip = new Set<string>();
    for (const [key, refusal] of this.refusals) {
      if (key.startsWith(`${runId}/`) && refusal.notBefore > now) skip.add(key.slice(runId.length + 1));
    }
    try {
      for (let step = 0; step < MAX_STEPS_PER_RUN_PASS; step += 1) {
        const result = runSchedulerStep(this.options.uow, this.options.ports, runId, skip, this.options.clock);
        this.faults.delete(runId);
        if (result.kind === "idle") return;
        if (result.kind === "stalled") {
          skip.add(result.nodeKey);
          this.recordRefusal(runId, result.nodeKey);
        } else if (result.dispatchedNodeKey !== undefined) {
          this.refusals.delete(`${runId}/${result.dispatchedNodeKey}`);
        }
      }
    } catch (error) {
      const failures = (this.faults.get(runId)?.failures ?? 0) + 1;
      this.faults.set(runId, { failures, notBefore: this.options.clock() + retryBackoffMs(failures) });
      this.options.onError?.(error, { runId });
    }
  }

  private recordRefusal(runId: string, nodeKey: string): void {
    const key = `${runId}/${nodeKey}`;
    const failures = (this.refusals.get(key)?.failures ?? 0) + 1;
    this.refusals.set(key, { failures, notBefore: this.options.clock() + retryBackoffMs(failures) });
  }

  private forgetEndedRuns(activeRunIds: readonly string[]): void {
    const active = new Set(activeRunIds);
    for (const key of this.refusals.keys()) {
      if (!active.has(key.slice(0, key.indexOf("/")))) this.refusals.delete(key);
    }
    for (const runId of this.faults.keys()) {
      if (!active.has(runId)) this.faults.delete(runId);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopper.dispose();
    if (this.sweepTimer !== undefined) clearInterval(this.sweepTimer);
    if (this.scheduled !== undefined) clearImmediate(this.scheduled);
    this.sweepTimer = undefined;
    this.scheduled = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
}
