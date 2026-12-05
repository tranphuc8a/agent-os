import type { ProjectModuleDeps } from "../projects/ports.js";
import { createWorkspaceGuard } from "../projects/workspaceGuard.js";
import type { UnitOfWorkDeps } from "../unitOfWork.js";
import { failUnsettledSessionsAfterRestart } from "./restartRecovery.js";
import { unavailableSessionRuntime, type SessionRuntimePort } from "./runtimePort.js";
import type { SessionCommandDeps } from "./sessionCommands.js";
import { SessionSupervisor, type SupervisorOptions } from "./sessionSupervisor.js";

/** Tunables the container accepts; tests inject a fake port and shorter timings. */
export type SessionModuleOptions = {
  port?: SessionRuntimePort;
  clock?: () => number;
  supervisor?: Pick<SupervisorOptions, "limits" | "batchMaxEvents" | "flushIntervalMs" | "shutdownTimeoutMs" | "drainGraceMs" | "onError">;
};

export type SessionModule = {
  port: SessionRuntimePort;
  supervisor: SessionSupervisor;
  commandDeps: SessionCommandDeps;
  /** Sessions that were creating/running/waiting before this start and are now `failed`. */
  recoveredSessions: number;
  /** Detaches from the bus; call (or shutdown()) before the database closes. */
  detach(): void;
};

/**
 * Builds the MOD-05 runtime side: the supervisor (subscribed to the bus), the restart recovery (state
 * rewrite only: nothing is spawned or signalled) and the dependencies of the session commands.
 */
export function createSessionModule(
  uow: UnitOfWorkDeps,
  projectDeps: ProjectModuleDeps,
  options: SessionModuleOptions = {},
): SessionModule {
  const port = options.port ?? unavailableSessionRuntime;
  const clock = options.clock ?? Date.now;
  const supervisor = new SessionSupervisor({ uow, port, clock, ...options.supervisor });
  const recoveredSessions = failUnsettledSessionsAfterRestart(uow, clock);
  const detachBus = supervisor.attach();
  const guard = createWorkspaceGuard({ ...projectDeps, db: uow.db, now: () => new Date(clock()).toISOString() });
  return {
    port,
    supervisor,
    commandDeps: { port, supervisor, guard },
    recoveredSessions,
    detach: () => {
      detachBus();
      supervisor.dispose();
    },
  };
}
