import { spawn } from "node:child_process";
import path from "node:path";

export type StopReason = "user" | "timeout" | "shutdown" | "error";

export type TreeSignal = "SIGTERM" | "SIGKILL";

export type SignalOutcome = "sent" | "no_such_process" | "failed";

export type SignalRecord = {
  readonly signal: TreeSignal | "taskkill";
  readonly sentAt: string;
  readonly outcome: SignalOutcome;
  readonly detail?: string;
};

export type StopEvidence = {
  readonly pid: number;
  readonly platform: "posix" | "win32";
  readonly reason: StopReason;
  readonly requestedAt: string;
  readonly completedAt: string;
  /** The tree was already gone when stop was requested, so nothing was sent. */
  readonly alreadyGone: boolean;
  readonly signals: readonly SignalRecord[];
  /** Result of the real liveness probe made after the last signal; never inferred from signals. */
  readonly verification: {
    readonly method: "process_group_probe" | "pid_probe";
    readonly treeAlive: boolean;
    readonly checkedAt: string;
  };
  /** True only when the post-stop probe found no surviving process of the tree. */
  readonly confirmedDead: boolean;
};

export type KillTreeResult = {
  readonly outcome: SignalOutcome;
  readonly detail?: string;
};

/** Everything platform- and time-dependent, injectable so Windows logic is testable anywhere. */
export interface TreeControl {
  readonly platform: "posix" | "win32";
  readonly probeMethod: "process_group_probe" | "pid_probe";
  isTreeAlive(pid: number): boolean;
  /** POSIX: signal the whole process group. */
  signalTree(pid: number, signal: TreeSignal): SignalOutcome;
  /** Windows: terminate the whole tree forcibly (taskkill /T /F). */
  killTreeForcibly(pid: number): Promise<KillTreeResult>;
  sleep(milliseconds: number): Promise<void>;
  now(): number;
}

export type StopOptions = {
  /** POSIX only: time between SIGTERM and SIGKILL. */
  readonly graceMs?: number;
  /** Time to keep probing after the last signal before giving up on confirmation. */
  readonly verifyTimeoutMs?: number;
  readonly pollIntervalMs?: number;
};

export const DEFAULT_STOP_GRACE_MS = 5000;
export const DEFAULT_VERIFY_TIMEOUT_MS = 5000;
export const DEFAULT_POLL_INTERVAL_MS = 25;

const TASKKILL_TIMEOUT_MS = 15000;
const TASKKILL_EXIT_NOT_FOUND = 128;

function errnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function probe(pidOrGroup: number): boolean {
  try {
    process.kill(pidOrGroup, 0);
    return true;
  } catch (error) {
    return errnoCode(error) !== "ESRCH";
  }
}

const realSleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

export function createPosixTreeControl(): TreeControl {
  return {
    platform: "posix",
    probeMethod: "process_group_probe",
    isTreeAlive: (pid) => probe(-pid),
    signalTree(pid, signal) {
      try {
        process.kill(-pid, signal);
        return "sent";
      } catch (error) {
        return errnoCode(error) === "ESRCH" ? "no_such_process" : "failed";
      }
    },
    killTreeForcibly: () => Promise.resolve({ outcome: "failed", detail: "not supported on posix" }),
    sleep: realSleep,
    now: () => Date.now(),
  };
}

export type RunTaskkill = (file: string, args: readonly string[]) => Promise<number | null>;

export type WindowsTreeControlOptions = {
  /** Directory of Windows, normally `SystemRoot`; taskkill is resolved from here, never from PATH. */
  readonly systemRoot: string;
  readonly runTaskkill?: RunTaskkill;
  readonly isPidAlive?: (pid: number) => boolean;
};

export function resolveTaskkillPath(systemRoot: string): string {
  if (!path.win32.isAbsolute(systemRoot) || systemRoot.includes("\0")) {
    throw new Error("systemRoot must be an absolute Windows path");
  }
  return path.win32.join(systemRoot, "System32", "taskkill.exe");
}

const runTaskkillProcess: RunTaskkill = (file, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { shell: false, windowsHide: true, stdio: "ignore" });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("taskkill timed out"));
    }, TASKKILL_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

export function createWindowsTreeControl(options: WindowsTreeControlOptions): TreeControl {
  const taskkill = resolveTaskkillPath(options.systemRoot);
  const runTaskkill = options.runTaskkill ?? runTaskkillProcess;
  const isPidAlive = options.isPidAlive ?? probe;
  return {
    platform: "win32",
    probeMethod: "pid_probe",
    isTreeAlive: (pid) => isPidAlive(pid),
    signalTree: () => "failed",
    async killTreeForcibly(pid) {
      try {
        const code = await runTaskkill(taskkill, ["/PID", String(pid), "/T", "/F"]);
        if (code === 0) return { outcome: "sent", detail: "exit 0" };
        if (code === TASKKILL_EXIT_NOT_FOUND) {
          return { outcome: "no_such_process", detail: `exit ${code}` };
        }
        return { outcome: "failed", detail: `exit ${String(code)}` };
      } catch (error) {
        return { outcome: "failed", detail: error instanceof Error ? error.message : "unknown" };
      }
    },
    sleep: realSleep,
    now: () => Date.now(),
  };
}

export function createTreeControl(systemRoot?: string): TreeControl {
  if (process.platform !== "win32") return createPosixTreeControl();
  const root = systemRoot ?? process.env["SystemRoot"] ?? process.env["SYSTEMROOT"] ?? "C:\\Windows";
  return createWindowsTreeControl({ systemRoot: root });
}

async function waitUntilDead(
  control: TreeControl,
  pid: number,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<boolean> {
  const deadline = control.now() + timeoutMs;
  for (;;) {
    if (!control.isTreeAlive(pid)) return true;
    const remaining = deadline - control.now();
    if (remaining <= 0) return false;
    await control.sleep(Math.min(pollIntervalMs, remaining));
  }
}

/**
 * Stops the process tree rooted at `pid` and reports what really happened: the verdict comes from
 * probing the tree after signalling, never from the fact that a signal was sent.
 */
export async function stopProcessTree(
  pid: number,
  reason: StopReason,
  control: TreeControl,
  options: StopOptions = {},
): Promise<StopEvidence> {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    throw new RangeError("pid must be an integer greater than 1");
  }
  const graceMs = options.graceMs ?? DEFAULT_STOP_GRACE_MS;
  const verifyTimeoutMs = options.verifyTimeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const iso = (): string => new Date(control.now()).toISOString();
  const requestedAt = iso();
  const signals: SignalRecord[] = [];

  const record = (signal: SignalRecord["signal"], outcome: SignalOutcome, detail?: string): void => {
    signals.push({ signal, sentAt: iso(), outcome, ...(detail === undefined ? {} : { detail }) });
  };

  const finish = (alreadyGone: boolean, treeAlive: boolean): StopEvidence => ({
    pid,
    platform: control.platform,
    reason,
    requestedAt,
    completedAt: iso(),
    alreadyGone,
    signals,
    verification: { method: control.probeMethod, treeAlive, checkedAt: iso() },
    confirmedDead: !treeAlive,
  });

  if (!control.isTreeAlive(pid)) return finish(true, false);

  if (control.platform === "win32") {
    const result = await control.killTreeForcibly(pid);
    record("taskkill", result.outcome, result.detail);
    const dead = await waitUntilDead(control, pid, verifyTimeoutMs, pollIntervalMs);
    return finish(false, !dead);
  }

  record("SIGTERM", control.signalTree(pid, "SIGTERM"));
  if (await waitUntilDead(control, pid, graceMs, pollIntervalMs)) return finish(false, false);

  record("SIGKILL", control.signalTree(pid, "SIGKILL"));
  const dead = await waitUntilDead(control, pid, verifyTimeoutMs, pollIntervalMs);
  return finish(false, !dead);
}
