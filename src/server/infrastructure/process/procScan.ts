import fs from "node:fs";
import { SESSION_MARKER_ENV } from "./sessionMarker.js";

/** What `/proc/<pid>/stat` tells about one process (Linux). `startTime` is in clock ticks since boot and tells a recycled pid apart. */
export type ProcInfo = {
  readonly pid: number;
  readonly ppid: number;
  readonly pgrp: number;
  readonly sid: number;
  readonly state: string;
  readonly startTime: string;
};

/**
 * Parses one `/proc/<pid>/stat` line. The command name sits in parentheses and may contain spaces and
 * parentheses itself, so the fields are read after the LAST closing parenthesis. Nothing of the command line,
 * arguments or paths is ever read.
 */
export function parseProcStat(text: string): ProcInfo | undefined {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 1 || close < open) return undefined;
  const pid = Number(text.slice(0, open).trim());
  const fields = text.slice(close + 2).trim().split(" ");
  const [state, ppid, pgrp, sid] = [fields[0], Number(fields[1]), Number(fields[2]), Number(fields[3])];
  const startTime = fields[19];
  if (state === undefined || startTime === undefined || ![pid, ppid, pgrp, sid].every(Number.isInteger)) {
    return undefined;
  }
  return { pid, ppid, pgrp, sid, state, startTime };
}

export function readProcInfo(pid: number): ProcInfo | undefined {
  try {
    return parseProcStat(fs.readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
  } catch {
    return undefined;
  }
}

export type ScanLimits = {
  /** Most processes read per scan; a longer table is cut and reported incomplete. */
  readonly maxProcesses?: number;
  /** Wall-clock budget of one scan; when it runs out the scan stops and is reported incomplete. */
  readonly budgetMs?: number;
  /** Reads in flight at once; the scan awaits file reads, so it never blocks the event loop for long. */
  readonly concurrency?: number;
};

export const DEFAULT_SCAN_MAX_PROCESSES = 20_000;
export const DEFAULT_SCAN_BUDGET_MS = 2000;
const DEFAULT_SCAN_CONCURRENCY = 32;
const MAX_ENVIRON_BYTES = 256 * 1024;

type EffectiveLimits = { maxProcesses: number; deadline: number; concurrency: number };

function effective(limits: ScanLimits): EffectiveLimits {
  return {
    maxProcesses: limits.maxProcesses ?? DEFAULT_SCAN_MAX_PROCESSES,
    deadline: performance.now() + (limits.budgetMs ?? DEFAULT_SCAN_BUDGET_MS),
    concurrency: Math.max(1, limits.concurrency ?? DEFAULT_SCAN_CONCURRENCY),
  };
}

/** Runs `work` over `items` with a bounded number in flight; stops taking new items once `deadline` has passed. Returns false when it stopped early. */
async function forEachLimited<T>(
  items: readonly T[],
  concurrency: number,
  deadline: number,
  work: (item: T) => Promise<void>,
): Promise<boolean> {
  let next = 0;
  let finished = true;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (performance.now() > deadline) {
        finished = false;
        return;
      }
      const index = next;
      next += 1;
      const item = items[index];
      if (index >= items.length || item === undefined) return;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return finished;
}

async function readProcInfoAsync(pid: number): Promise<ProcInfo | undefined> {
  try {
    return parseProcStat(await fs.promises.readFile(`/proc/${String(pid)}/stat`, "utf8"));
  } catch {
    return undefined;
  }
}

export type ProcTable = {
  readonly procs: ProcInfo[];
  /** False when the table was cut by a limit: a process may be missing from it. */
  readonly complete: boolean;
};

/** All processes visible in `/proc`, or undefined when it cannot be listed (not Linux, or hidden). Reads asynchronously, within `limits`. */
export async function listProcInfo(limits: ScanLimits = {}): Promise<ProcTable | undefined> {
  const { maxProcesses, deadline, concurrency } = effective(limits);
  let names: string[];
  try {
    names = await fs.promises.readdir("/proc");
  } catch {
    return undefined;
  }
  const pids = names.filter((name) => /^\d+$/.test(name)).map(Number);
  const cut = pids.length > maxProcesses;
  const found: ProcInfo[] = [];
  const finished = await forEachLimited(cut ? pids.slice(0, maxProcesses) : pids, concurrency, deadline, async (pid) => {
    const info = await readProcInfoAsync(pid);
    if (info !== undefined) found.push(info);
  });
  return found.length === 0 ? undefined : { procs: found, complete: finished && !cut };
}

export type MarkerScan = {
  /** Processes whose environment carries the marker. */
  readonly marked: readonly number[];
  /** Environments read to the end (a process of another user, which cannot be read, is not counted anywhere). */
  readonly read: number;
  /** Processes of THIS user whose environment could not be read (not dumpable, for example): skipped, only counted. */
  readonly unreadable: number;
  /** False when a limit cut the scan or an environment was longer than the read cap. */
  readonly complete: boolean;
};

const ownUid = (): number | undefined => (typeof process.getuid === "function" ? process.getuid() : undefined);

type EnvironReading = "marked" | "clean" | "unreadable" | "foreign" | "gone" | "oversize";

async function readEnviron(pid: number, needle: Buffer, uid: number | undefined): Promise<EnvironReading> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(`/proc/${String(pid)}/environ`, "r");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ESRCH") return "gone";
    if (code !== "EACCES" && code !== "EPERM") return "unreadable";
    try {
      const owner = (await fs.promises.stat(`/proc/${String(pid)}`)).uid;
      return uid !== undefined && owner !== uid ? "foreign" : "unreadable";
    } catch {
      return "gone";
    }
  }
  try {
    const buffer = Buffer.allocUnsafe(MAX_ENVIRON_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_ENVIRON_BYTES, 0);
    if (buffer.subarray(0, bytesRead).includes(needle)) return "marked";
    return bytesRead >= MAX_ENVIRON_BYTES ? "oversize" : "clean";
  } catch {
    return "unreadable";
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Finds the processes among `candidates` whose environment holds `marker` (see `SESSION_MARKER_ENV`), whatever
 * their parent, group or session. Only the candidate's own `/proc/<pid>/environ` is read and only to look for the
 * marker; nothing of it is kept. Reads are awaited, bounded in number and time (`limits`).
 */
export async function findMarkedProcesses(
  candidates: readonly ProcInfo[],
  marker: string,
  limits: ScanLimits = {},
): Promise<MarkerScan> {
  const { maxProcesses, deadline, concurrency } = effective(limits);
  const needle = Buffer.from(`${SESSION_MARKER_ENV}=${marker}`, "utf8");
  const uid = ownUid();
  const cut = candidates.length > maxProcesses;
  const marked: number[] = [];
  let read = 0;
  let unreadable = 0;
  let oversize = false;
  const finished = await forEachLimited(
    cut ? candidates.slice(0, maxProcesses) : candidates,
    concurrency,
    deadline,
    async (candidate) => {
      const reading = await readEnviron(candidate.pid, needle, uid);
      if (reading === "marked") marked.push(candidate.pid);
      if (reading === "marked" || reading === "clean") read += 1;
      if (reading === "unreadable") unreadable += 1;
      if (reading === "oversize") oversize = true;
    },
  );
  return { marked, read, unreadable, complete: finished && !cut && !oversize };
}

/**
 * The processes below `rootPid`: its children, their children and so on (through `ppid`), plus any process
 * of the root's session (`sid === rootPid`) that is not a child any more. The root itself is not included.
 * The session part does not need the root to be alive: a session id is never reused while a member lives.
 */
export function descendantsOf(rootPid: number, all: readonly ProcInfo[]): ProcInfo[] {
  const childrenOf = new Map<number, ProcInfo[]>();
  for (const info of all) {
    const siblings = childrenOf.get(info.ppid);
    if (siblings === undefined) childrenOf.set(info.ppid, [info]);
    else siblings.push(info);
  }
  const seen = new Map<number, ProcInfo>();
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.pop();
    if (parent === undefined) break;
    for (const child of childrenOf.get(parent) ?? []) {
      if (child.pid === rootPid || seen.has(child.pid)) continue;
      seen.set(child.pid, child);
      queue.push(child.pid);
    }
  }
  for (const info of all) if (info.sid === rootPid && info.pid !== rootPid) seen.set(info.pid, info);
  return [...seen.values()];
}
