import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { executableIdentityOf } from "../filesystem/executableInspector.js";
import { newSessionMarker, withSessionMarker } from "./sessionMarker.js";
import { readProcInfo } from "./procScan.js";
import { LineChannel, type LineChannelOptions } from "./lineChannel.js";
import {
  createTreeControl,
  stopProcessTree,
  type StopEvidence,
  type StopOptions,
  type StopReason,
  type TreeControl,
} from "./processTree.js";

export type ProcessSpawnErrorCode =
  | "invalid_file"
  | "invalid_args"
  | "invalid_cwd"
  | "invalid_env"
  | "unsupported_shim"
  | "spawn_failed";

export class ProcessSpawnError extends Error {
  readonly code: ProcessSpawnErrorCode;

  constructor(code: ProcessSpawnErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ProcessSpawnError";
    this.code = code;
  }
}

export type SpawnProcessOptions = LineChannelOptions & {
  /** Absolute path of the executable. It is run directly, never through a shell. */
  readonly file: string;
  readonly args: readonly string[];
  /** `dev:ino:size:mtimeNs` the file must still have right before the spawn; a different file is refused (`invalid_file`). */
  readonly expectedIdentity?: string;
  /** Absolute path of an existing directory. */
  readonly cwd: string;
  /**
   * The complete environment of the child (nothing is inherited); build it with `buildRuntimeEnv`. The spawn adds
   * one variable of its own, the session marker, so a stop can find processes that left the tree.
   */
  readonly env: Readonly<Record<string, string>>;
  /** How long a pipe may stay open after the child exited before it is closed. Default 2000. */
  readonly drainGraceMs?: number;
  readonly stop?: StopOptions;
  readonly treeControl?: TreeControl;
};

export type ProcessExit = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** Set when `stop` was requested before the process exited on its own. */
  readonly stoppedBy: StopReason | null;
  readonly exitedAt: string;
};

export interface ProcessHandle {
  readonly pid: number;
  readonly startedAt: string;
  /** Both output channels must be consumed (iterate or `onLine`); an unread pipe stalls the child once its buffer budget is full. */
  readonly stdout: LineChannel;
  readonly stderr: LineChannel;
  /** Resolves when the data has been flushed to the pipe; rejects if stdin is closed. */
  write(data: string | Uint8Array): Promise<void>;
  closeStdin(): Promise<void>;
  readonly exit: Promise<ProcessExit>;
  /** Resolves when the process exited and both output channels ended. */
  readonly closed: Promise<void>;
  /** Idempotent; the first call decides the reason. Safe after the process exited by itself. */
  stop(reason: StopReason, options?: StopOptions): Promise<StopEvidence>;
  /**
   * Not idempotent and never waits for a polite exit: SIGTERM and then, without a grace period, SIGKILL to the tree.
   * For a stop that is already in progress but must end now (backend shutdown); the in-progress `stop` is untouched.
   */
  forceStop(options?: StopOptions): Promise<StopEvidence>;
}

const DEFAULT_DRAIN_GRACE_MS = 2000;
const EXIT_SETTLE_MS = 2000;
const SHIM_EXTENSIONS = new Set([".cmd", ".bat"]);

function validateSpawnInput(options: SpawnProcessOptions): void {
  const { file, args, cwd, env } = options;
  if (typeof file !== "string" || file.length === 0 || file.includes("\0") || !path.isAbsolute(file)) {
    throw new ProcessSpawnError("invalid_file", "file must be an absolute path");
  }
  if (SHIM_EXTENSIONS.has(path.extname(file).toLowerCase())) {
    throw new ProcessSpawnError("unsupported_shim", "batch/cmd shims cannot be spawned without a shell");
  }
  let fileStat: fs.Stats;
  try {
    fileStat = fs.statSync(file);
  } catch (cause) {
    throw new ProcessSpawnError("invalid_file", "file does not exist", { cause });
  }
  if (!fileStat.isFile()) throw new ProcessSpawnError("invalid_file", "file is not a regular file");
  if (options.expectedIdentity !== undefined) {
    let actual: string | undefined;
    try {
      actual = executableIdentityOf(file);
    } catch {
      actual = undefined;
    }
    if (actual !== options.expectedIdentity) {
      throw new ProcessSpawnError("invalid_file", "file is not the one that was checked");
    }
  }

  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    throw new ProcessSpawnError("invalid_args", "args must be an array of strings without NUL");
  }

  if (typeof cwd !== "string" || cwd.includes("\0") || !path.isAbsolute(cwd)) {
    throw new ProcessSpawnError("invalid_cwd", "cwd must be an absolute path");
  }
  try {
    if (!fs.statSync(cwd).isDirectory()) throw new Error("not a directory");
  } catch (cause) {
    throw new ProcessSpawnError("invalid_cwd", "cwd must be an existing directory", { cause });
  }

  if (typeof env !== "object" || env === null) {
    throw new ProcessSpawnError("invalid_env", "env is required");
  }
  for (const [name, value] of Object.entries(env)) {
    const badName = name.length === 0 || name.includes("\0") || name.slice(1).includes("=");
    if (badName || typeof value !== "string" || value.includes("\0")) {
      throw new ProcessSpawnError("invalid_env", "env contains an invalid entry");
    }
  }
}

export async function spawnProcess(options: SpawnProcessOptions): Promise<ProcessHandle> {
  validateSpawnInput(options);
  const control = options.treeControl ?? createTreeControl();
  const drainGraceMs = options.drainGraceMs ?? DEFAULT_DRAIN_GRACE_MS;
  const marker = newSessionMarker();

  const child = spawn(options.file, [...options.args], {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    cwd: options.cwd,
    env: withSessionMarker(options.env, marker),
    detached: process.platform !== "win32",
    windowsHide: true,
  });

  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (cause: Error) => {
      reject(new ProcessSpawnError("spawn_failed", `failed to start process: ${cause.message}`, { cause }));
    });
  });
  child.on("error", () => undefined);
  const stdin = child.stdin;
  stdin.on("error", () => undefined);

  const pid = child.pid;
  if (pid === undefined) throw new ProcessSpawnError("spawn_failed", "process has no pid");
  const startedAt = new Date().toISOString();
  const rootStartTime = process.platform === "linux" ? readProcInfo(pid)?.startTime : undefined;

  const channelOptions: LineChannelOptions = {
    ...(options.maxLineBytes === undefined ? {} : { maxLineBytes: options.maxLineBytes }),
    ...(options.maxBufferedBytes === undefined ? {} : { maxBufferedBytes: options.maxBufferedBytes }),
  };
  const stdout = new LineChannel(child.stdout, channelOptions);
  const stderr = new LineChannel(child.stderr, channelOptions);

  let exited = false;
  let treeGoneAtExit = false;
  let stoppedBy: StopReason | null = null;

  const exit = new Promise<ProcessExit>((resolve) => {
    child.once("exit", (code, signal) => {
      exited = true;
      treeGoneAtExit = !control.isTreeAlive(pid);
      stdout.producerExited(drainGraceMs);
      stderr.producerExited(drainGraceMs);
      resolve({ code, signal, stoppedBy, exitedAt: new Date().toISOString() });
    });
  });

  const closed = Promise.all([exit, stdout.closed, stderr.closed]).then(() => undefined);

  const stopTree = (reason: StopReason, stopOptions?: StopOptions): Promise<StopEvidence> => {
    const effective: TreeControl = treeGoneAtExit ? { ...control, isTreeAlive: () => false } : control;
    return stopProcessTree(pid, reason, effective, {
      ...options.stop,
      ...stopOptions,
      marker,
      ...(rootStartTime === undefined ? {} : { rootStartTime }),
    });
  };

  let stopPromise: Promise<StopEvidence> | undefined;
  const stop = (reason: StopReason, stopOptions?: StopOptions): Promise<StopEvidence> => {
    stopPromise ??= (async () => {
      if (!exited) stoppedBy = reason;
      const evidence = await stopTree(reason, stopOptions);
      await Promise.race([
        exit,
        new Promise<void>((resolve) => {
          setTimeout(resolve, EXIT_SETTLE_MS).unref();
        }),
      ]);
      return evidence;
    })();
    return stopPromise;
  };

  return {
    pid,
    startedAt,
    stdout,
    stderr,
    write: (data) =>
      new Promise<void>((resolve, reject) => {
        if (stdin.destroyed || !stdin.writable) {
          reject(new Error("stdin is closed"));
          return;
        }
        stdin.write(data, (error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
    closeStdin: () =>
      new Promise<void>((resolve) => {
        if (stdin.destroyed || stdin.writableEnded) {
          resolve();
          return;
        }
        stdin.end(() => resolve());
      }),
    exit,
    closed,
    stop,
    forceStop: (stopOptions) => stopTree("shutdown", { ...stopOptions, graceMs: 0 }),
  };
}
