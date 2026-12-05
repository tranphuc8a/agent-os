import os from "node:os";
import path from "node:path";
import {
  buildRuntimeEnv,
  spawnProcess,
  type OutputLine,
  type ProcessHandle,
  type SpawnProcessOptions,
  readProcInfo,
} from "../../src/server/infrastructure/process/index.js";

export const FAKE_CLI = path.resolve(import.meta.dirname, "../fixtures/fake-runtime-cli.mjs");
export const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures");

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Dead for practical purposes: gone, or a zombie waiting for a (sub)reaper that is not ours to reap it. */
export function isDeadOrZombie(pid: number): boolean {
  const info = readProcInfo(pid);
  return info === undefined || info.state === "Z" || info.state === "X";
}

export async function waitFor(
  predicate: () => boolean,
  description: string,
  timeoutMs = 20000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export async function collect(lines: AsyncIterable<OutputLine>): Promise<OutputLine[]> {
  const result: OutputLine[] = [];
  for await (const line of lines) result.push(line);
  return result;
}

export async function nextLine(iterator: AsyncIterator<OutputLine>): Promise<OutputLine> {
  const result = await iterator.next();
  if (result.done === true) throw new Error("output ended unexpectedly");
  return result.value;
}

export function parseJsonLine(line: OutputLine): Record<string, unknown> {
  return JSON.parse(line.text) as Record<string, unknown>;
}

/** Spawns the fake runtime CLI and tracks everything so `cleanup` leaves no process behind. */
export class FakeCliHarness {
  private readonly handles: ProcessHandle[] = [];
  private readonly extraPids = new Set<number>();

  async spawn(
    mode: string,
    extraArgs: readonly string[] = [],
    overrides: Partial<SpawnProcessOptions> = {},
  ): Promise<ProcessHandle> {
    const handle = await spawnProcess({
      file: process.execPath,
      args: [FAKE_CLI, `--mode=${mode}`, ...extraArgs],
      cwd: os.tmpdir(),
      env: buildRuntimeEnv(process.env),
      ...overrides,
    });
    this.handles.push(handle);
    return handle;
  }

  trackPid(pid: number): void {
    this.extraPids.add(pid);
  }

  async cleanup(): Promise<void> {
    for (const handle of this.handles.splice(0)) {
      try {
        await handle.stop("shutdown", { graceMs: 100, verifyTimeoutMs: 5000 });
      } catch {
        // best effort; leftovers are killed by pid below
      }
      handle.stdout.destroy();
      handle.stderr.destroy();
    }
    for (const pid of this.extraPids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    this.extraPids.clear();
  }
}
