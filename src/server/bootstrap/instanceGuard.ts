import net from "node:net";
import { acquireInstanceLock, InstanceLockedError, type InstanceLock } from "../infrastructure/sqlite/instanceLock.js";
import { ensureDataDir, type Config } from "./config.js";

/** The backend must not start (a message the user can act on; never an id, a path or a stack). */
export class StartupRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StartupRefusedError";
  }
}

/** Whether something is already listening on host:port; the probe binds and releases it at once. */
export function probePort(host: string, port: number): Promise<"free" | "in_use"> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => {
      probe.close();
      if (error.code === "EADDRINUSE") resolve("in_use");
      else reject(error);
    });
    probe.listen({ host, port, exclusive: true }, () => {
      probe.close(() => {
        resolve("free");
      });
    });
  });
}

/**
 * What a backend does before it touches the database. Recovery is not idempotent against a LIVE backend (it settles the
 * attempts of runs another process still drives), so a second backend must never reach it: first the data directory is
 * taken for this process (see `acquireInstanceLock`), then the port is checked free, and only then the container (opening
 * the database, the startup sweeps, `recoverOnStart`) is built. A refusal releases what was taken.
 */
export async function acquireInstance(config: Pick<Config, "dataDir" | "host" | "port">): Promise<InstanceLock> {
  ensureDataDir(config.dataDir);
  let lock: InstanceLock;
  try {
    lock = acquireInstanceLock(config.dataDir);
  } catch (error) {
    if (error instanceof InstanceLockedError) {
      throw new StartupRefusedError("another agent-os process already uses this data directory; stop it first (nothing was changed)");
    }
    throw error;
  }
  try {
    if ((await probePort(config.host, config.port)) === "in_use") {
      throw new StartupRefusedError(`port ${config.port} is already in use (nothing was changed)`);
    }
  } catch (error) {
    lock.release();
    throw error;
  }
  return lock;
}
