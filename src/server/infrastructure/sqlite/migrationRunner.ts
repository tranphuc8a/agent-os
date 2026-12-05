import { createHash } from "node:crypto";
import type { Db } from "./database.js";
import { MIGRATIONS, type Migration } from "./migrations.js";

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationError";
  }
}

export type MigrationResult = {
  /** Versions applied by this call, ascending. */
  applied: number[];
  /** Schema version after the call. */
  currentVersion: number;
};

type AppliedRow = { version: number; name: string; checksum: string };

export function checksumOf(migration: Migration): string {
  return createHash("sha256").update(migration.sql).digest("hex");
}

function validateDefinitions(migrations: readonly Migration[]): Migration[] {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  sorted.forEach((m, index) => {
    if (!Number.isInteger(m.version) || m.version < 1) {
      throw new MigrationError(`migration "${m.name}" has invalid version ${m.version}`);
    }
    const previous = sorted[index - 1];
    if (previous !== undefined && previous.version === m.version) {
      throw new MigrationError(`duplicate migration version ${m.version}`);
    }
    const expected = index + 1;
    if (m.version !== expected) {
      throw new MigrationError(
        `migration versions must be contiguous from 1: expected ${expected}, found ${m.version} ("${m.name}")`,
      );
    }
  });
  return sorted;
}

/** Highest applied schema version, or 0 for a database with no migrations applied. */
export function currentSchemaVersion(db: Db): number {
  const exists = db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (exists === undefined) return 0;
  const row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
    version: number | null;
  };
  return row.version ?? 0;
}

/**
 * Applies pending migrations, each in its own IMMEDIATE transaction.
 * Refuses (throws MigrationError, applying nothing) when:
 *  - definitions have duplicate/non-contiguous versions;
 *  - the database is newer than this build knows;
 *  - an applied migration's checksum or name differs from its definition;
 *  - applied versions have gaps.
 */
export function runMigrations(db: Db, migrations: readonly Migration[] = MIGRATIONS): MigrationResult {
  const known = validateDefinitions(migrations);
  const latestKnown = known.length;

  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  checksum   TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`);

  const applied = db
    .prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version")
    .all() as AppliedRow[];

  const latestApplied = applied.at(-1)?.version ?? 0;
  if (latestApplied > latestKnown) {
    throw new MigrationError(
      `database schema version ${latestApplied} is newer than this build supports (${latestKnown}); ` +
        "upgrade Agent OS or use a different data directory",
    );
  }
  applied.forEach((row, index) => {
    if (row.version !== index + 1) {
      throw new MigrationError(
        `applied migrations have a gap: expected version ${index + 1}, found ${row.version}`,
      );
    }
    const definition = known[index];
    if (definition === undefined) throw new MigrationError(`unknown applied migration ${row.version}`);
    if (row.name !== definition.name) {
      throw new MigrationError(
        `applied migration ${row.version} is named "${row.name}" but the build defines "${definition.name}"`,
      );
    }
    if (row.checksum !== checksumOf(definition)) {
      throw new MigrationError(
        `checksum mismatch for applied migration ${row.version} ("${row.name}"): ` +
          "a shipped migration was modified; add a new migration instead",
      );
    }
  });

  const insert = db.prepare(
    "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
  );
  const alreadyApplied = db.prepare("SELECT 1 AS present FROM schema_migrations WHERE version = ?");
  const justApplied: number[] = [];
  for (const migration of known.slice(applied.length)) {
    const apply = db.transaction(() => {
      // Re-check under the write lock: another process may have applied it meanwhile.
      if (alreadyApplied.get(migration.version) !== undefined) return false;
      db.exec(migration.sql);
      insert.run(migration.version, migration.name, checksumOf(migration), new Date().toISOString());
      return true;
    });
    if (apply.immediate()) justApplied.push(migration.version);
  }

  return { applied: justApplied, currentVersion: latestKnown };
}
