import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { readGateObservation, type GateObserver } from "./runControlCommands.js";
import { recoverOnStart, type RecoverySummary } from "./recovery.js";
import { RunScheduler } from "./scheduler.js";
import type { SchedulerPorts, SessionInstructionPort } from "./schedulerPorts.js";

export type OrchestrationModuleOptions = {
  /** false: nothing is scheduled (a test that wants to drive the state by hand). Default: the scheduler runs. */
  scheduler?: boolean;
  clock?: () => number;
  sweepIntervalMs?: number;
  /** How the dispatch gate is read to confirm a pause or resume. */
  observeGate?: GateObserver;
  /** How an instruction reaches a live session (sessions implement it); absent = every instruction is refused as unverified. */
  instruction?: SessionInstructionPort;
  onError?: (error: unknown, context?: { runId?: string }) => void;
};

export type OrchestrationModule = {
  scheduler: RunScheduler;
  /** What the startup recovery did before the scheduler was attached; absent when the scheduler is not run (`scheduler: false`). */
  recovery: RecoverySummary | undefined;
  observeGate: GateObserver;
  /** What the browser-facing commands of this module need from it (the gate reader and the instruction path). */
  commandOptions: { observeGate: GateObserver; instruction?: SessionInstructionPort };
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
  let recovery: RecoverySummary | undefined;
  if (options.scheduler !== false) {
    // Before the scheduler can dispatch anything: follow what the restart left (never dispatch, never retry).
    recovery = recoverOnStart({ uow, ports, clock, observeGate, ...(options.onError === undefined ? {} : { onError: options.onError }) });
    // An incomplete pass (a list that belongs to no run could not be read) leaves the scheduler off: nothing is
    // dispatched until the next start, and the backend still starts so the user can read and decide.
    if (recovery.complete) {
      scheduler.attach();
      scheduler.wake();
    }
  }
  return {
    scheduler,
    recovery,
    observeGate,
    commandOptions: { observeGate, ...(options.instruction === undefined ? {} : { instruction: options.instruction }) },
    detach: () => scheduler.dispose(),
  };
}
