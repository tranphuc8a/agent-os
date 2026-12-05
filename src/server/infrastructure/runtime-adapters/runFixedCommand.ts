import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";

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

/**
 * Runs one fixed command: `shell: false`, stdin closed, bounded output, killed after `timeoutMs`.
 * Small and self-contained on purpose so the shared process runner can replace it later.
 */
export function runFixedCommand(command: FixedCommand, spawn: SpawnFn = nodeSpawn): Promise<FixedCommandResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command.file, command.args, {
        cwd: command.cwd,
        env: { ...command.env },
        shell: false,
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
    const out = new Capture(command.maxBytes);
    const err = new Capture(command.maxBytes);
    let timedOut = false;
    let settled = false;
    const settle = (result: FixedCommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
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
    child.on("close", (exitCode) => {
      const truncated = out.truncated || err.truncated;
      if (timedOut) settle({ status: "timeout", stdout: out.text(), stderr: err.text(), truncated });
      else settle({ status: "exited", exitCode, stdout: out.text(), stderr: err.text(), truncated });
    });
  });
}
