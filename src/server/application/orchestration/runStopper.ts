import { randomUUID } from "node:crypto";
import { listLiveAttempts, listUnsettledControls } from "../../infrastructure/sqlite/orchestrationRepository.js";
import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { noteStopUnconfirmed } from "./runStop.js";
import type { SessionStopPort, SessionStopResult } from "./schedulerPorts.js";

export type RunStopperOptions = {
  uow: UnitOfWorkDeps;
  port: SessionStopPort;
  clock: () => number;
  /** Called when a stop attempt finished, so the scheduler follows what the sessions recorded. */
  onProgress: () => void;
  onError: (error: unknown) => void;
};

const unconfirmed = (code: string): SessionStopResult => ({ kind: "unconfirmed", code });

/**
 * The asynchronous half of a run stop. A stop control that is `pending` has closed the gate; this asks the sessions
 * module, through `SessionStopPort`, to stop the session of every live attempt of the run. It never writes a state of
 * the run, a node or an attempt: the sessions are recorded as stopped by their owner, the scheduler follows that
 * evidence and settles the control. When any session cannot be proven stopped the control becomes `unknown`; the run
 * is not ended and nothing is retried on its own (the user's next stop request, or the session ending by itself,
 * moves it on). It owns no timer: it starts when the scheduler's pass asks.
 */
export class RunStopper {
  private readonly inflight = new Set<string>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly redrives = new Set<string>();
  /** Stops already carried out once by this process: a pending stop is not asked again until the user asks again (no busy loop). */
  private readonly attempted = new Set<string>();
  private disposed = false;

  constructor(private readonly options: RunStopperOptions) {}

  /** The user asked for an unsettled stop again: its sessions are tried once more on the next kick. */
  redrive(controlId: string): void {
    this.redrives.add(controlId);
  }

  /** Starts the stop of every run with a stop that has not been tried (or is to be tried again). */
  kick(): void {
    if (this.disposed) return;
    const unsettled = listUnsettledControls(this.options.uow.db).filter((control) => control.operation === "stop");
    const open = new Set(unsettled.map((control) => control.controlId));
    for (const id of this.attempted) if (!open.has(id)) this.attempted.delete(id);
    for (const control of unsettled) {
      if (this.inflight.has(control.controlId)) continue;
      const again = this.redrives.delete(control.controlId);
      if (!again && (control.outcome !== "pending" || this.attempted.has(control.controlId))) continue;
      this.attempted.add(control.controlId);
      this.inflight.add(control.controlId);
      const task = this.stopSessionsOf(control.controlId, control.runId).finally(() => {
        this.inflight.delete(control.controlId);
        this.tasks.delete(task);
      });
      this.tasks.add(task);
    }
  }

  /** Resolves when no stop is being carried out (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.tasks.size > 0) await Promise.allSettled([...this.tasks]);
  }

  dispose(): void {
    this.disposed = true;
  }

  private async stopSessionsOf(controlId: string, runId: string): Promise<void> {
    try {
      const correlationId = randomUUID();
      const attempts = listLiveAttempts(this.options.uow.db, runId);
      const results = await Promise.all(
        attempts.map((attempt) => this.options.port.stop(attempt.sessionId, correlationId).catch((): SessionStopResult => unconfirmed("SESSION_STOP_ERRORED"))),
      );
      const failure = results.find((result) => result.kind === "unconfirmed");
      if (failure !== undefined && !this.disposed) noteStopUnconfirmed(this.options.uow, this.options.clock, controlId, failure.code);
    } catch (error) {
      this.options.onError(error);
    } finally {
      if (!this.disposed) this.options.onProgress();
    }
  }
}
