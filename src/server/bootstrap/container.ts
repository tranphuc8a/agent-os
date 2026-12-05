import { EventBus } from "../application/eventBus.js";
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
  /** Closes the database. Call only after in-flight work has finished (after app.close()). */
  close(): void;
};

export type ContainerOptions = { onListenerError?: (error: unknown) => void };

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
    return {
      config,
      db,
      journal,
      bus,
      schemaVersion: currentVersion,
      close: () => {
        if (db.open) db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
