import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const LOOPBACK_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4317;
export const APP_DIR_NAME = "agent-os";
export const DB_FILE_NAME = "agent-os.db";

export type Config = {
  host: typeof LOOPBACK_HOST;
  port: number;
  /** Absolute directory holding the SQLite file (and later other local state). */
  dataDir: string;
  /** Absolute path of the SQLite database file inside dataDir. */
  dbPath: string;
};

/** Injectable for tests; defaults to the real platform and home directory. */
export type ConfigOptions = { platform?: NodeJS.Platform; homedir?: string };

/**
 * Data directory: AGENT_OS_DATA_DIR (must be absolute) else the platform default —
 * Windows: %APPDATA%\agent-os; others: $XDG_DATA_HOME/agent-os or ~/.local/share/agent-os.
 * Pure: touches neither the filesystem nor process globals.
 */
export function resolveDataDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  homedir: string = os.homedir(),
): string {
  const p = platform === "win32" ? path.win32 : path.posix;
  const explicit = env["AGENT_OS_DATA_DIR"];
  if (explicit !== undefined && explicit !== "") {
    if (!p.isAbsolute(explicit)) {
      throw new Error(`AGENT_OS_DATA_DIR must be an absolute path, got "${explicit}"`);
    }
    return p.normalize(explicit);
  }
  if (platform === "win32") {
    const appData = env["APPDATA"];
    const base = appData !== undefined && p.isAbsolute(appData) ? appData : p.join(homedir, "AppData", "Roaming");
    return p.join(base, APP_DIR_NAME);
  }
  const xdg = env["XDG_DATA_HOME"];
  const base = xdg !== undefined && p.isAbsolute(xdg) ? xdg : p.join(homedir, ".local", "share");
  return p.join(base, APP_DIR_NAME);
}

export function loadConfig(env: NodeJS.ProcessEnv, options: ConfigOptions = {}): Config {
  const platform = options.platform ?? process.platform;
  const p = platform === "win32" ? path.win32 : path.posix;
  const dataDir = resolveDataDir(env, platform, options.homedir);
  const dbPath = p.join(dataDir, DB_FILE_NAME);
  const raw = env["AGENT_OS_PORT"];
  if (raw === undefined || raw === "") return { host: LOOPBACK_HOST, port: DEFAULT_PORT, dataDir, dbPath };
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`AGENT_OS_PORT must be an integer between 1 and 65535, got "${raw}"`);
  }
  return { host: LOOPBACK_HOST, port, dataDir, dbPath };
}

/** Creates the data directory (owner-only 0o700 where the platform supports modes). */
export function ensureDataDir(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
}
