import os from "node:os";
import { createCollaborationModule, type CollaborationModule, type CollaborationModuleOptions } from "../application/collaboration/index.js";
import { EventBus } from "../application/eventBus.js";
import {
  createOrchestrationModule,
  createRunLookupPort,
  createRunPolicyPort,
  type OrchestrationModule,
  type OrchestrationModuleOptions,
} from "../application/orchestration/index.js";
import { createApprovalState } from "../application/permissions/approvalState.js";
import { createApprovalModule, type ApprovalModule, type ApprovalModuleOptions } from "../application/permissions/index.js";
import { createDefaultProjectDeps } from "../application/projects/defaults.js";
import type { ProjectModuleDeps } from "../application/projects/ports.js";
import { createDefaultRuntimeDeps, type RuntimeModuleDeps } from "../application/runtime/ports.js";
import { demoteReadyRuntimesAfterRestart } from "../application/runtime/restartRecovery.js";
import { createSessionModule, type SessionModule, type SessionModuleOptions } from "../application/sessions/index.js";
import { createRunDispatch } from "../application/sessions/runDispatch.js";
import { createRunSessionObservation } from "../application/sessions/runObservation.js";
import { createRunSessionInstruction } from "../application/sessions/runInstruction.js";
import { createRunSessionStop } from "../application/sessions/runStop.js";
import { externalPrerequisites, readAcceptanceEvidence } from "../application/tasks/runFacts.js";
import { createDefaultSessionPort } from "../infrastructure/runtime-adapters/defaultSessionPort.js";
import { killRunningFixedCommandsSync } from "../infrastructure/runtime-adapters/runFixedCommand.js";
import { revalidateProjects, type RevalidationSummary } from "../application/projects/revalidate.js";
import type { DomainEventBus, UnitOfWorkDeps } from "../application/unitOfWork.js";
import { openDatabase, type Db } from "../infrastructure/sqlite/database.js";
import { EventJournal, type StoredEvent } from "../infrastructure/sqlite/eventJournal.js";
import { runMigrations } from "../infrastructure/sqlite/migrationRunner.js";
import { ensureDataDir, type Config } from "./config.js";

export type Container = UnitOfWorkDeps & {
  config: Config;
  db: Db;
  bus: DomainEventBus;
  schemaVersion: number;
  /** MOD-03 collaborators (real filesystem, host platform rules, data dir and home as protected locations). */
  projectDeps: ProjectModuleDeps;
  /** Outcome of the startup workspace revalidation of every non-archived project (MOD-03). */
  projectRevalidation: RevalidationSummary;
  /** MOD-01 collaborators (real CLI adapters, host platform, real filesystem). Nothing runs at startup. */
  runtimeDeps: RuntimeModuleDeps;
  /** Runtimes that were `ready` before the restart and now need a new probe (state rewrite only, no CLI run). */
  runtimesNeedingReprobe: number;
  /** MOD-05: supervisor of live sessions, its runtime port and the session command dependencies. */
  sessions: SessionModule;
  /** MOD-09: the approval gate wired into `projectDeps`, the authorization service and the approval commands. */
  approvals: ApprovalModule;
  /** MOD-06: the message/handoff service the collaboration commands use (and the dispatcher, only with a transport). */
  collaboration: CollaborationModule;
  /** MOD-07: the scheduler that runs the runs through MOD-05 (internal dispatch only; nothing is reachable from the browser). */
  orchestration: OrchestrationModule;
  /**
   * Stops every process the backend started (live sessions with reason `shutdown`, sessions still starting, a
   * running verification, running version/auth probes), concurrently, with bounded waits. The database stays open
   * so requests that are still in flight can finish; call it in parallel with `app.close()`, then `close()`.
   */
  stopProcesses(): Promise<void>;
  /** Last resort for `process.on("exit")`: SIGKILL the process group of everything still running. Synchronous; never throws. */
  killAllSync(): void;
  /** `stopProcesses()` then closes the database. Prefer it to a bare close() when nothing else is in flight. */
  shutdown(): Promise<void>;
  /** Closes the database. Call only after in-flight work has finished (after app.close()). */
  close(): void;
};

export type ContainerOptions = {
  onListenerError?: (error: unknown) => void;
  /** MOD-03 collaborators for the startup revalidation; defaults to the real filesystem. Tests only. */
  projects?: ProjectModuleDeps;
  /** MOD-01 collaborators; defaults to the real CLI adapters. Tests only. */
  runtime?: RuntimeModuleDeps;
  /** MOD-05 runtime port and supervisor tuning; defaults to the real per-kind port (Claude Code driver). Tests inject a fake. */
  sessions?: SessionModuleOptions;
  /** MOD-09 clock and run-policy port (default: the stored runs of MOD-07). Tests only; there is no option that disables or weakens approval. */
  approvals?: ApprovalModuleOptions;
  /** MOD-06 run lookup (default: the stored runs of MOD-07), transport and timeout. By default there is no transport. Tests only. */
  collaboration?: CollaborationModuleOptions;
  /** MOD-07 scheduler: clock, sweep interval, whether it runs at all, and where its failures go (main wires the logger). */
  orchestration?: OrchestrationModuleOptions;
};

/**
 * Persistence startup: ensure data dir -> open DB -> run migrations. Recovery (MOD-16) will run
 * after this and before the server accepts work. Pass ":memory:" as config.dbPath for tests
 * (the data directory is then not created).
 */
export function createContainer(config: Config, options: ContainerOptions = {}): Container {
  if (config.dbPath !== ":memory:") ensureDataDir(config.dataDir);
  const db = openDatabase(config.dbPath);
  try {
    const { currentVersion } = runMigrations(db);
    const journal = new EventJournal(db);
    const bus: DomainEventBus = new EventBus<StoredEvent>(options.onListenerError);
    const baseProjectDeps =
      options.projects ??
      createDefaultProjectDeps(process.platform, { dataDir: config.dataDir, homedir: os.homedir() });
    // MOD-09 first: every guard built from here on (projects, sessions) consults the real persisted gate.
    // The gate is always the real one: a gate supplied through `options.projects` is replaced, never kept.
    // The run policy and the run lookup come from MOD-07's stored runs unless a test injects its own.
    const approvals = createApprovalModule({ db, journal, bus }, baseProjectDeps, {
      ...options.approvals,
      runPolicy: options.approvals?.runPolicy ?? createRunPolicyPort(db),
    });
    const projectDeps: ProjectModuleDeps = { ...baseProjectDeps, approvalGate: approvals.gate };
    // Before the server accepts work: a failing project is counted, never fatal.
    const projectRevalidation = revalidateProjects({ db, journal, bus }, projectDeps);
    const runtimesNeedingReprobe = demoteReadyRuntimesAfterRestart({ db, journal, bus });
    // State rewrite only: sessions that had a live process before the restart cannot be verified any more.
    const runtimeDeps = options.runtime ?? createDefaultRuntimeDeps();
    const sessions = createSessionModule({ db, journal, bus }, approvals.service, {
      ...options.sessions,
      port: options.sessions?.port ?? createDefaultSessionPort({ db, runtime: runtimeDeps }),
    });
    const collaboration = createCollaborationModule(
      { db, journal, bus },
      { ...options.collaboration, runLookup: options.collaboration?.runLookup ?? createRunLookupPort(db) },
    );
    const dispatch = createRunDispatch(sessions.commandDeps);
    const orchestration = createOrchestrationModule(
      { db, journal, bus },
      {
        dispatch: { startForRun: (tx, ctx, request) => dispatch.startForRun(tx, ctx, request) },
        acceptance: { read: (taskId) => readAcceptanceEvidence(db, taskId) },
        prerequisites: { externalsOf: (taskId, inside) => externalPrerequisites(db, taskId, inside) },
        observation: createRunSessionObservation(db),
        approvals: createApprovalState(db),
        sessionStop: createRunSessionStop({ db, supervisor: sessions.supervisor }),
      },
      {
        ...(options.sessions?.clock === undefined ? {} : { clock: options.sessions.clock }),
        instruction: createRunSessionInstruction({ db, supervisor: sessions.supervisor }),
        ...options.orchestration,
      },
    );
    // The port and the verifier are stopped at the same time as the supervisor (not after it): a session that is still
    // waiting for its init must be cancelled too, and the supervisor waits for such a start to finish.
    const stopProcesses = async (): Promise<void> => {
      orchestration.detach();
      killRunningFixedCommandsSync();
      await Promise.allSettled([
        sessions.supervisor.shutdown(),
        sessions.port.shutdown?.(),
        runtimeDeps.verifier?.shutdown?.(),
      ]);
    };
    const killAllSync = (): void => {
      for (const kill of [
        () => sessions.port.killAllSync?.(),
        () => runtimeDeps.verifier?.killAllSync?.(),
        killRunningFixedCommandsSync,
      ]) {
        try {
          kill();
        } catch {
          // best effort inside an exit handler
        }
      }
    };
    const closeDatabase = (): void => {
      orchestration.detach();
      collaboration.detach();
      sessions.detach();
      if (db.open) db.close();
    };
    return {
      config,
      db,
      journal,
      bus,
      schemaVersion: currentVersion,
      projectDeps,
      projectRevalidation,
      runtimeDeps,
      runtimesNeedingReprobe,
      sessions,
      approvals,
      collaboration,
      orchestration,
      stopProcesses,
      killAllSync,
      shutdown: async () => {
        await stopProcesses();
        closeDatabase();
      },
      close: closeDatabase,
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
