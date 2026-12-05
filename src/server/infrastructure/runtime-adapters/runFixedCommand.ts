import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { executableIdentityOf } from "../filesystem/executableInspector.js";
import { createTreeControl, stopProcessTree, type StopOptions } from "../process/processTree.js";

export type SpawnFn = (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/** A command whose file and arguments were both chosen by backend code, never by the browser. */
export type FixedCommand = {
  file: string;
  args: readonly string[];
  timeoutMs: number;
  /** Cap per stream; the excess is dropped and `truncated` is set. */
  maxBytes: number;
  env: Readonly<Record<string, string>>;
  cwd: string;
  /** `dev:ino:size:mtimeNs` the file must still have right before the spawn; a mismatch is a `spawn_error` EIDENTITY. */
  expectedIdentity?: string;
};

export type FixedCommandResult =
  | { status: "exited"; exitCode: number | null; stdout: string; stderr: string; truncated: boolean }
  | { status: "timeout"; stdout: string; stderr: string; truncated: boolean }
  | { status: "spawn_error"; code: string | undefined };

export type RunFixedCommand = (command: FixedCommand) => Promise<FixedCommandResult>;

export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_MAX_BYTES = 64 * 1024;

class Capture {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    const room = this.limit - this.size;
    if (room <= 0) {
      this.truncated = true;
      return;
    }
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (kept.length < chunk.length) this.truncated = true;
    this.chunks.push(kept);
    this.size += kept.length;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

const EXIT_DRAIN_GRACE_MS = 300;
const TREE_STOP: StopOptions = { graceMs: 100, verifyTimeoutMs: 2000 };

/** Process groups of commands that are running right now, so backend shutdown can kill what it started. */
const running = new Set<number>();

/** Kills the process group of every fixed command still running. Synchronous: safe inside `process.on("exit")`. */
export function killRunningFixedCommandsSync(): void {
  for (const pid of running) {
    try {
      process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  running.clear();
}

/**
 * Runs one fixed command: `shell: false`, stdin closed, bounded output, own process group, killed
 * after `timeoutMs`. It settles when the process exits (plus a short drain grace) or on the timeout,
 * never when a pipe closes: a background child that inherited stdout cannot hold it, and whatever is
 * left of the process group is killed on the way out. When `expectedIdentity` is set the file must
 * still be that file immediately before the spawn.
 */
export function runFixedCommand(command: FixedCommand, spawn: SpawnFn = nodeSpawn): Promise<FixedCommandResult> {
  return new Promise((resolve) => {
    if (command.expectedIdentity !== undefined) {
      let actual: string | undefined;
      try {
        actual = executableIdentityOf(command.file);
      } catch {
        actual = undefined;
      }
      if (actual !== command.expectedIdentity) {
        resolve({ status: "spawn_error", code: "EIDENTITY" });
        return;
      }
    }
    let child: ChildProcess;
    try {
      child = spawn(command.file, command.args, {
        cwd: command.cwd,
        env: { ...command.env },
        shell: false,
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
          ? error.code
          : undefined;
      resolve({ status: "spawn_error", code });
      return;
    }
    const pid = child.pid;
    if (pid !== undefined) running.add(pid);
    const out = new Capture(command.maxBytes);
    const err = new Capture(command.maxBytes);
    let settled = false;
    let timedOut = false;
    let drainTimer: NodeJS.Timeout | undefined;
    const settle = (result: FixedCommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (pid !== undefined) {
        running.delete(pid);
        void stopProcessTree(pid, "timeout", createTreeControl(), TREE_STOP).catch(() => undefined);
      }
      resolve(result);
    };
    const finish = (exitCode: number | null): void => {
      if (timedOut) return;
      settle({ status: "exited", exitCode, stdout: out.text(), stderr: err.text(), truncated: out.truncated || err.truncated });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      const result: FixedCommandResult = {
        status: "timeout",
        stdout: out.text(),
        stderr: err.text(),
        truncated: out.truncated || err.truncated,
      };
      if (pid === undefined) {
        settle(result);
        return;
      }
      void stopProcessTree(pid, "timeout", createTreeControl(), TREE_STOP).then(
        () => {
          settle(result);
        },
        () => {
          settle(result);
        },
      );
    }, command.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      out.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      err.push(chunk);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      settle({ status: "spawn_error", code: error.code });
    });
    child.on("exit", (exitCode) => {
      drainTimer = setTimeout(() => {
        finish(exitCode);
      }, EXIT_DRAIN_GRACE_MS);
    });
    child.on("close", (exitCode) => {
      finish(exitCode);
    });
  });
}
