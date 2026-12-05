import fs from "node:fs";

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

/** All processes visible in `/proc`, or undefined when it cannot be listed (not Linux, or hidden). */
export function listProcInfo(): ProcInfo[] | undefined {
  let names: string[];
  try {
    names = fs.readdirSync("/proc");
  } catch {
    return undefined;
  }
  const found: ProcInfo[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const info = readProcInfo(Number(name));
    if (info !== undefined) found.push(info);
  }
  return found.length === 0 ? undefined : found;
}

/**
 * The processes below `rootPid`: its children, their children and so on (through `ppid`), plus any process
 * of the root's session (`sid`) that is not a child any more. The root itself is not included.
 */
export function descendantsOf(rootPid: number, all: readonly ProcInfo[]): ProcInfo[] {
  const root = all.find((info) => info.pid === rootPid);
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
  if (root !== undefined && root.sid === rootPid) {
    for (const info of all) if (info.sid === rootPid && info.pid !== rootPid) seen.set(info.pid, info);
  }
  return [...seen.values()];
}
