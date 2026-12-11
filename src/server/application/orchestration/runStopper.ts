import { randomUUID } from "node:crypto";
import { ORCHESTRATION_STOP_RETRY_BACKOFF_BASE_MS, ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS } from "../../../shared/contracts/index.js";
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

/** How long a stop is left alone after its `attempts`-th try that did not settle it. */
export function stopRetryBackoffMs(attempts: number): number {
  return Math.min(ORCHESTRATION_STOP_RETRY_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS);
}

type Tried = { attempts: number; notBefore: number };

/**
 * The asynchronous half of a run stop. A stop control that is `pending` has closed the gate; this asks the sessions
 * module, through `SessionStopPort`, to stop the session of every live attempt of the run. It never writes a state of
 * the run, a node or an attempt: the sessions are recorded as stopped by their owner, the scheduler follows that
 * evidence and settles the control. When any session cannot be proven stopped the control becomes `unknown`; the run
 * is not ended. A stop that has no verdict is asked again by itself, with a backoff that doubles up to a maximum; a
 * session event (a start that concluded, a session that ended) or the user's next stop request ends the wait at
 * once. A session whose start has not concluded is not "unconfirmed": nothing is claimed and it is asked again when
 * it moves. It owns no timer: it starts when the scheduler's pass asks.
 */
export class RunStopper {
  private readonly inflight = new Set<string>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly redrives = new Set<string>();
  /** Stops already carried out by this process and when they may be tried again (no busy loop). */
  private readonly attempted = new Map<string, Tried>();
  private disposed = false;

  constructor(private readonly options: RunStopperOptions) {}

  /** The user asked for an unsettled stop again: its sessions are tried once more on the next kick. */
  redrive(controlId: string): void {
    this.redrives.add(controlId);
  }

  /** A session moved (its start concluded, it ended): every stop that was waiting is asked again on the next kick. */
  sessionChanged(): void {
    this.attempted.clear();
  }

  /** Starts the stop of every run with a stop that has not been tried (or is to be tried again). */
  kick(): void {
    if (this.disposed) return;
    const unsettled = listUnsettledControls(this.options.uow.db).filter((control) => control.operation === "stop");
    const open = new Set(unsettled.map((control) => control.controlId));
    for (const id of this.attempted.keys()) if (!open.has(id)) this.attempted.delete(id);
    const now = this.options.clock();
    for (const control of unsettled) {
      if (this.inflight.has(control.controlId)) continue;
      const again = this.redrives.delete(control.controlId);
      const tried = this.attempted.get(control.controlId);
      if (!again && tried !== undefined && tried.notBefore > now) continue;
      this.attempted.set(control.controlId, { attempts: (tried?.attempts ?? 0) + 1, notBefore: now + stopRetryBackoffMs((tried?.attempts ?? 0) + 1) });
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
