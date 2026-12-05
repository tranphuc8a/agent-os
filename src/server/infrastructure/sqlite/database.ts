import Database from "better-sqlite3";

export type Db = Database.Database;

export const BUSY_TIMEOUT_MS = 5000;

/**
 * Opens the single backend-owned SQLite connection (ADR 0002).
 * Pass ":memory:" for tests. Parent directory creation is the caller's job (see ensureDataDir).
 */
export function openDatabase(path: string): Db {
  const db = new Database(path);
  try {
    // journal_mode returns the mode actually in effect ("memory" for :memory:).
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    // REPLACE conflict resolution deletes the old row; without this its DELETE triggers do not fire
    // and INSERT OR REPLACE would rewrite append-only / immutable rows.
    db.pragma("recursive_triggers = ON");
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.pragma("synchronous = NORMAL");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
