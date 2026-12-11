import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { readGateObservation, type GateObserver } from "./runControlCommands.js";
import { RunScheduler } from "./scheduler.js";
import type { SchedulerPorts } from "./schedulerPorts.js";

export type OrchestrationModuleOptions = {
  /** false: nothing is scheduled (a test that wants to drive the state by hand). Default: the scheduler runs. */
  scheduler?: boolean;
  clock?: () => number;
  sweepIntervalMs?: number;
  /** How the dispatch gate is read to confirm a pause or resume. */
  observeGate?: GateObserver;
  onError?: (error: unknown, context?: { runId?: string }) => void;
};

export type OrchestrationModule = {
  scheduler: RunScheduler;
  observeGate: GateObserver;
  /** Stops the scheduler (timer, pending wake, bus subscription); call before the database closes. */
  detach(): void;
};

/**
 * Builds the MOD-07 runtime side: the scheduler, subscribed to the bus, with the ports its collaborators implement.
 * Nothing is dispatched by the browser: the only callers of the dispatch port are the scheduler's own steps.
 */
export function createOrchestrationModule(
  uow: UnitOfWorkDeps,
  ports: SchedulerPorts,
  options: OrchestrationModuleOptions = {},
): OrchestrationModule {
  const clock = options.clock ?? Date.now;
  const observeGate = options.observeGate ?? readGateObservation;
  const scheduler = new RunScheduler({
    uow,
    ports,
    clock,
    observeGate,
    ...(options.sweepIntervalMs === undefined ? {} : { sweepIntervalMs: options.sweepIntervalMs }),
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  if (options.scheduler !== false) {
    scheduler.attach();
    scheduler.wake();
  }
  return { scheduler, observeGate, detach: () => scheduler.dispose() };
}
