import path from "node:path";
import Database from "better-sqlite3";

export const INSTANCE_LOCK_FILE_NAME = "instance.lock";

/** Another process already holds the data directory: it is (or may be) running a backend on the same database. */
export class InstanceLockedError extends Error {
  readonly code = "INSTANCE_LOCKED";
  constructor() {
    super("another agent-os process already uses this data directory");
    this.name = "InstanceLockedError";
  }
}

export type InstanceLock = {
  /** Gives the directory back. Idempotent. A process that dies (even SIGKILL) gives it back by itself. */
  release(): void;
};

const isBusy = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" || /database is locked/i.test(String((error as Error | null)?.message));
};

/**
 * Takes the data directory for this process for as long as it lives: an exclusive SQLite lock on a file of its own
 * (`BEGIN EXCLUSIVE` on a rollback-journal database, held on a connection that does nothing else). SQLite takes it
 * through the operating system's byte-range locks (fcntl on POSIX, LockFileEx on Windows), so the kernel drops it when the
 * process ends however it ends, there is no pid or heartbeat to judge, and a stale file never blocks the next start.
 * The data database is not used: it is in WAL mode and the connection of this very process must keep writing to it.
 * A second holder (another process, or another call in this one) gets `InstanceLockedError` at once, without waiting.
 */
export function acquireInstanceLock(dataDir: string): InstanceLock {
  const db = new Database(path.join(dataDir, INSTANCE_LOCK_FILE_NAME), { timeout: 0 });
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if (isBusy(error)) throw new InstanceLockedError();
    throw error;
  }
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      try {
        db.exec("ROLLBACK");
      } finally {
        db.close();
      }
    },
  };
}
