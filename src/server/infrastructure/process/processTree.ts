import { spawn } from "node:child_process";
import path from "node:path";
import { descendantsOf, findMarkedProcesses, listProcInfo, readProcInfo } from "./procScan.js";

export type StopReason = "user" | "timeout" | "shutdown" | "error";

export type TreeSignal = "SIGTERM" | "SIGKILL";

export type SignalOutcome = "sent" | "no_such_process" | "failed";

export type SignalRecord = {
  readonly signal: TreeSignal | "taskkill";
  readonly sentAt: string;
  readonly outcome: SignalOutcome;
  /** Default `process_group`; `descendants` = processes found below the root that are outside its group. */
  readonly scope?: "process_group" | "descendants";
  readonly detail?: string;
};

/**
 * What the verdict looks at; a "dead" verdict holds for that coverage only.
 * - `pid`: only the root pid (Windows; `taskkill /T` walks the tree but nothing verifies it afterwards).
 * - `process_group`: the process group of the root (a descendant that left the group, for example with `setsid`,
 *   is not seen).
 * - `process_group_and_process_table`: the group plus every descendant found by walking the process table
 *   (children, session members); a process that cut itself loose from the parent AND the session is not seen,
 *   because the scan for the session marker did not run to the end or could not read anything.
 * - `process_group_and_descendants`: the group plus the process-table walk plus every process that carries the
 *   session marker (`SESSION_MARKER_ENV`), whatever its parent, group or session. Only a process that cleared its
 *   own environment, or that this user cannot read, can still be missed.
 */
export type StopCoverage = "pid" | "process_group" | "process_group_and_process_table" | "process_group_and_descendants";

/** A process found below the root, identified by pid AND start time so a recycled pid is never mistaken for it. */
export type DescendantRef = {
  readonly pid: number;
  readonly startTime: string;
  /** It shares the root's process group, so the group signal already reaches it. */
  readonly inGroup: boolean;
};

export type DescendantQuery = {
  readonly rootPid: number;
  /** The session marker; without it only the process-table walk can run. */
  readonly marker?: string | undefined;
  /**
   * Start time (as `readProcInfo` reports it) of the root when it was spawned. A root row with another start
   * time is a recycled pid: its children and session are somebody else's and are not walked.
   */
  readonly rootStartTime?: string | undefined;
};

export type DescendantSnapshot = {
  readonly refs: readonly DescendantRef[];
  /**
   * `complete`: the process-table walk AND the marker scan ran to the end. `process_table`: only the walk can be
   * trusted (the scan was not asked for, read nothing, or was cut by a limit).
   */
  readonly reach: "complete" | "process_table";
  readonly unreadable: number;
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
    /** What the probe covers; see `StopCoverage`. A "dead" verdict holds for that coverage only. */
    readonly coverage: StopCoverage;
    /** The platform can read the process table (Linux); false = the group or pid is all there is to probe. */
    readonly scanSupported: boolean;
    readonly treeAlive: boolean;
    /**
     * Descendants found and how many of them were still alive at the end; `unreadable` = processes of this user
     * whose environment could not be read by the marker scan (all three are counts only).
     */
    readonly descendants?: { readonly tracked: number; readonly survivors: number; readonly unreadable: number };
    readonly checkedAt: string;
  };
  /** True only when the post-stop probe found no surviving process within `verification.coverage`. */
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
  /**
   * POSIX where the process table can be read: the processes below the root (and those carrying the marker) right
   * now. Undefined = not supported or not readable, and the stop then covers the process group only. Asynchronous
   * so a scan of a large table never blocks the event loop.
   */
  snapshotDescendants?(query: DescendantQuery): Promise<DescendantSnapshot | undefined>;
  isDescendantAlive?(ref: DescendantRef): boolean;
  signalDescendant?(ref: DescendantRef, signal: TreeSignal): SignalOutcome;
  sleep(milliseconds: number): Promise<void>;
  now(): number;
}

export type StopOptions = {
  /** Session marker of the process (see `SESSION_MARKER_ENV`); lets the stop find descendants that left the tree. */
  readonly marker?: string;
  /** Start time of the root at spawn (Linux), so a recycled pid is never mistaken for it. */
  readonly rootStartTime?: string;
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

function linuxDescendantControl(): Pick<TreeControl, "snapshotDescendants" | "isDescendantAlive" | "signalDescendant"> {
  const alive = (ref: DescendantRef): boolean => {
    const info = readProcInfo(ref.pid);
    return info !== undefined && info.startTime === ref.startTime && info.state !== "Z" && info.state !== "X";
  };
  return {
    async snapshotDescendants({ rootPid, marker, rootStartTime }) {
      const table = await listProcInfo();
      if (table === undefined) return undefined;
      const root = table.procs.find((info) => info.pid === rootPid);
      const recycled = rootStartTime !== undefined && root !== undefined && root.startTime !== rootStartTime;
      const walked = recycled ? [] : descendantsOf(rootPid, table.procs);
      const found = new Map(walked.map((info) => [info.pid, info]));
      let reach: DescendantSnapshot["reach"] = table.complete && marker !== undefined ? "complete" : "process_table";
      let unreadable = 0;
      if (marker !== undefined) {
        const candidates = table.procs.filter((info) => info.pid !== rootPid && info.pid !== process.pid && !found.has(info.pid));
        const scan = await findMarkedProcesses(candidates, marker);
        unreadable = scan.unreadable;
        if (!scan.complete || (candidates.length > 0 && scan.read === 0)) reach = "process_table";
        for (const pid of scan.marked) {
          const info = readProcInfo(pid);
          if (info !== undefined) found.set(pid, info);
        }
      }
      const refs = [...found.values()]
        .filter((info) => info.state !== "Z" && info.state !== "X")
        .map((info) => ({ pid: info.pid, startTime: info.startTime, inGroup: info.pgrp === rootPid }));
      return { refs, reach, unreadable };
    },
    isDescendantAlive: alive,
    signalDescendant(ref, signal) {
      if (!alive(ref)) return "no_such_process";
      try {
        process.kill(ref.pid, signal);
        return "sent";
      } catch (error) {
        return errnoCode(error) === "ESRCH" ? "no_such_process" : "failed";
      }
    },
  };
}

export function createPosixTreeControl(): TreeControl {
  return {
    ...(process.platform === "linux" ? linuxDescendantControl() : {}),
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

async function waitUntil(
  control: TreeControl,
  isGone: () => boolean | Promise<boolean>,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<boolean> {
  const deadline = control.now() + timeoutMs;
  for (;;) {
    if (await isGone()) return true;
    const remaining = deadline - control.now();
    if (remaining <= 0) return false;
    await control.sleep(Math.min(pollIntervalMs, remaining));
  }
}

/**
 * Stops the process tree rooted at `pid` and reports what really happened: the verdict comes from
 * probing after signalling, never from the fact that a signal was sent. The probe covers the process
 * group and, where the process table can be read, every descendant found by walking it and by looking for the
 * session marker (`verification.coverage` says which). The scan runs even when the root and its group are
 * already gone (an orphan outlives them), and once more at the end to catch what started while stopping. The
 * descendants are signalled too: a session that is stopped must not leave behind a process of its own that
 * merely changed its group (setsid) or lost its parent.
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

  const record = (
    signal: SignalRecord["signal"],
    outcome: SignalOutcome,
    extra: { scope?: SignalRecord["scope"]; detail?: string } = {},
  ): void => {
    signals.push({
      signal,
      sentAt: iso(),
      outcome,
      ...(extra.scope === undefined ? {} : { scope: extra.scope }),
      ...(extra.detail === undefined ? {} : { detail: extra.detail }),
    });
  };

  const tracked = new Map<number, DescendantRef>();
  let scanned = false;
  let reach: DescendantSnapshot["reach"] = "complete";
  let unreadable = 0;
  const scan = async (): Promise<void> => {
    const snapshot = await control.snapshotDescendants?.({ rootPid: pid, marker: options.marker, rootStartTime: options.rootStartTime });
    if (snapshot === undefined) {
      if (control.snapshotDescendants !== undefined) reach = "process_table";
      return;
    }
    scanned = true;
    if (snapshot.reach === "process_table") reach = "process_table";
    unreadable = Math.max(unreadable, snapshot.unreadable);
    for (const ref of snapshot.refs) {
      const known = tracked.get(ref.pid);
      if (known === undefined || known.startTime !== ref.startTime) tracked.set(ref.pid, ref);
    }
  };
  const aliveDescendants = (): DescendantRef[] =>
    control.isDescendantAlive === undefined ? [] : [...tracked.values()].filter((ref) => control.isDescendantAlive?.(ref) === true);
  const signalDescendants = (signal: TreeSignal): void => {
    const outside = aliveDescendants().filter((ref) => !ref.inGroup);
    if (outside.length === 0 || control.signalDescendant === undefined) return;
    const outcomes = outside.map((ref) => control.signalDescendant?.(ref, signal) ?? "failed");
    const failed = outcomes.filter((outcome) => outcome === "failed").length;
    record(signal, failed > 0 ? "failed" : "sent", {
      scope: "descendants",
      detail: `${String(outside.length)} outside the group${failed > 0 ? `, ${String(failed)} could not be signalled` : ""}`,
    });
  };
  let phase: TreeSignal = "SIGTERM";
  /** Everything gone, confirmed by one more scan: a process started or found while stopping is signalled and awaited too. */
  const everythingGone = async (): Promise<boolean> => {
    if (control.isTreeAlive(pid) || aliveDescendants().length > 0) return false;
    await scan();
    if (aliveDescendants().length === 0) return true;
    signalDescendants(phase);
    return false;
  };

  const coverageOf = (): StopCoverage => {
    if (!scanned) return control.probeMethod === "pid_probe" ? "pid" : "process_group";
    return reach === "complete" ? "process_group_and_descendants" : "process_group_and_process_table";
  };

  const finish = (alreadyGone: boolean, treeAlive: boolean): StopEvidence => ({
    pid,
    platform: control.platform,
    reason,
    requestedAt,
    completedAt: iso(),
    alreadyGone,
    signals,
    verification: {
      method: control.probeMethod,
      coverage: coverageOf(),
      scanSupported: control.snapshotDescendants !== undefined,
      treeAlive,
      ...(scanned ? { descendants: { tracked: tracked.size, survivors: aliveDescendants().length, unreadable } } : {}),
      checkedAt: iso(),
    },
    confirmedDead: !treeAlive,
  });

  if (control.platform === "win32") {
    if (!control.isTreeAlive(pid)) return finish(true, false);
    const result = await control.killTreeForcibly(pid);
    record("taskkill", result.outcome, result.detail === undefined ? {} : { detail: result.detail });
    const dead = await waitUntil(control, () => !control.isTreeAlive(pid), verifyTimeoutMs, pollIntervalMs);
    return finish(false, !dead);
  }

  const groupAlive = control.isTreeAlive(pid);
  await scan();
  if (!groupAlive && aliveDescendants().length === 0) return finish(true, false);

  if (groupAlive) record("SIGTERM", control.signalTree(pid, "SIGTERM"));
  signalDescendants("SIGTERM");
  if (await waitUntil(control, everythingGone, graceMs, pollIntervalMs)) return finish(false, false);

  phase = "SIGKILL";
  await scan();
  if (control.isTreeAlive(pid)) record("SIGKILL", control.signalTree(pid, "SIGKILL"));
  signalDescendants("SIGKILL");
  const dead = await waitUntil(control, everythingGone, verifyTimeoutMs, pollIntervalMs);
  return finish(false, !dead);
}
