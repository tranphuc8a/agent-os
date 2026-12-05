import { randomUUID } from "node:crypto";
import { executeCommand, type CommandRegistry } from "../../src/server/application/commands.js";
import { createDefaultProjectDeps } from "../../src/server/application/projects/defaults.js";
import type { ProjectModuleDeps } from "../../src/server/application/projects/ports.js";
import { createWorkspaceGuard, type WorkspaceGuard } from "../../src/server/application/projects/workspaceGuard.js";
import { createDefaultCommandRegistry } from "../../src/server/application/systemCommands.js";
import { EventBus } from "../../src/server/application/eventBus.js";
import type { DomainEventBus, UnitOfWorkDeps } from "../../src/server/application/unitOfWork.js";
import { openDatabase, type Db } from "../../src/server/infrastructure/sqlite/database.js";
import { EventJournal, type StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import {
  apiResultSchema,
  type ApiResult,
  createProjectDataSchema,
  type CreateProjectData,
} from "../../src/shared/contracts/index.js";

export type ProjectModule = {
  db: Db;
  uow: UnitOfWorkDeps;
  deps: ProjectModuleDeps;
  registry: CommandRegistry;
  guard: WorkspaceGuard;
  published: StoredEvent[];
  run(operation: string, payload: unknown, commandId?: string): ApiResult<unknown>;
  create(workspacePath: string, extra?: { name?: string; metadata?: Record<string, unknown> }): CreateProjectData;
  close(): void;
};

/** In-memory SQLite + the real MOD-03 commands, driven without HTTP. `deps` may be overridden (fakes). */
export function setupProjectModule(deps: ProjectModuleDeps = createDefaultProjectDeps()): ProjectModule {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const bus: DomainEventBus = new EventBus<StoredEvent>();
  const published: StoredEvent[] = [];
  bus.subscribe((event) => {
    published.push(event);
  });
  const uow: UnitOfWorkDeps = { db, journal: new EventJournal(db), bus };
  const registry = createDefaultCommandRegistry({ projects: deps });
  const run = (operation: string, payload: unknown, commandId: string = randomUUID()): ApiResult<unknown> => {
    const command = registry.get(operation);
    if (command === undefined) throw new Error(`unknown operation ${operation}`);
    const parsed = command.payloadSchema.parse(payload);
    return executeCommand(uow, command, { commandId, correlationId: randomUUID(), payload: parsed }).result;
  };
  return {
    db,
    uow,
    deps,
    registry,
    guard: createWorkspaceGuard({ ...deps, db }),
    published,
    run,
    create: (workspacePath, extra = {}) => {
      const result = apiResultSchema(createProjectDataSchema).parse(
        run("project.create", { name: extra.name ?? "Demo", workspacePath, ...(extra.metadata ? { metadata: extra.metadata } : {}) }),
      );
      if (!result.ok) throw new Error(`create failed: ${result.error.code}`);
      return result.data;
    },
    close: () => {
      db.close();
    },
  };
}
