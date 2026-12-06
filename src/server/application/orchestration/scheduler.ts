import {
  APPROVAL_EVENT_TYPES,
  ORCHESTRATION_EVENT_TYPES,
  ORCHESTRATION_SCHEDULER_SWEEP_INTERVAL_MS,
  SESSION_EVENT_TYPES,
  TASK_EVENT_TYPES,
} from "../../../shared/contracts/index.js";
import type { StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";
import { listActiveRunIds, listUnsettledControls } from "../../infrastructure/sqlite/orchestrationRepository.js";
import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { reconcileControls, type GateObserver } from "./runControlCommands.js";
import { runSchedulerStep } from "./schedulerSteps.js";
import type { SchedulerPorts } from "./schedulerPorts.js";

/** A pass stops after this many steps for one run: a bound against a plan that never settles (the next wake continues). */
export const MAX_STEPS_PER_RUN_PASS = 200;

/** Events that can change what the scheduler should do; everything else (output lines, the scheduler's own events) is ignored. */
const WAKING_EVENTS: ReadonlySet<string> = new Set([
  ORCHESTRATION_EVENT_TYPES.runStarted,
  ORCHESTRATION_EVENT_TYPES.runControlRecorded,
  SESSION_EVENT_TYPES.lifecycleChanged,
  APPROVAL_EVENT_TYPES.approved,
  APPROVAL_EVENT_TYPES.denied,
  APPROVAL_EVENT_TYPES.expired,
  APPROVAL_EVENT_TYPES.cancelled,
  TASK_EVENT_TYPES.criterionVerified,
  TASK_EVENT_TYPES.statusChanged,
]);

export type SchedulerOptions = {
  uow: UnitOfWorkDeps;
  ports: SchedulerPorts;
  clock: () => number;
  observeGate: GateObserver;
  sweepIntervalMs?: number;
  onError?: (error: unknown) => void;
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

  constructor(private readonly options: SchedulerOptions) {}

  attach(): () => void {
    if (this.unsubscribe !== undefined) throw new Error("the scheduler is already attached");
    this.unsubscribe = this.options.uow.bus.subscribe((event: StoredEvent) => {
      if (WAKING_EVENTS.has(event.eventType)) this.wake();
    });
    this.sweepTimer = setInterval(() => this.wake(), this.options.sweepIntervalMs ?? ORCHESTRATION_SCHEDULER_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
    return () => this.dispose();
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
    while (this.scheduled !== undefined || this.passing) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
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
        this.settleControls();
        for (const runId of listActiveRunIds(this.options.uow.db)) {
          if (this.disposed) return;
          this.drive(runId);
        }
      } while (this.rerun && !this.disposed);
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.passing = false;
    }
  }

  /** Pauses and resumes whose gate could not be verified when they were asked are tried again. */
  private settleControls(): void {
    try {
      const unsettled = listUnsettledControls(this.options.uow.db).map((control) => control.controlId);
      if (unsettled.length > 0) reconcileControls(this.options.uow, this.options.observeGate, this.options.clock, unsettled);
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  private drive(runId: string): void {
    const skip = new Set<string>();
    try {
      for (let step = 0; step < MAX_STEPS_PER_RUN_PASS; step += 1) {
        const result = runSchedulerStep(this.options.uow, this.options.ports, runId, skip, this.options.clock);
        if (result.kind === "idle") return;
        if (result.kind === "stalled") skip.add(result.nodeKey);
      }
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.sweepTimer !== undefined) clearInterval(this.sweepTimer);
    if (this.scheduled !== undefined) clearImmediate(this.scheduled);
    this.sweepTimer = undefined;
    this.scheduled = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
}
