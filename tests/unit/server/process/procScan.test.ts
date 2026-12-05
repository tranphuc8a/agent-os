import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  descendantsOf,
  findMarkedProcesses,
  listProcInfo,
  parseProcStat,
  readProcInfo,
  type ProcInfo,
} from "../../../../src/server/infrastructure/process/procScan.js";
import { SESSION_MARKER_ENV } from "../../../../src/server/infrastructure/process/sessionMarker.js";
import { isWindows } from "../../../helpers/fsKit.js";

const info = (pid: number, ppid: number, pgrp = pid, sid = pid): ProcInfo => ({ pid, ppid, pgrp, sid, state: "S", startTime: "1" });

describe("parseProcStat", () => {
  const tail = "S 100 200 300 0 -1 4194560 1 0 0 0 1 2 0 0 20 0 1 0 987654 1000 100 18446744073709551615";

  it("reads state, parent, group, session and start time", () => {
    expect(parseProcStat(`4242 (node) ${tail}`)).toEqual({
      pid: 4242,
      ppid: 100,
      pgrp: 200,
      sid: 300,
      state: "S",
      startTime: "987654",
    });
  });

  it("finds the fields after the LAST parenthesis, however odd the command name is", () => {
    for (const comm of ["a b", "x) S 1 1 1 (y", "))((", "(", ""]) {
      expect(parseProcStat(`77 (${comm}) ${tail}`), comm).toMatchObject({ pid: 77, ppid: 100, startTime: "987654" });
    }
  });

  it("returns nothing for text that is not a stat line", () => {
    expect(parseProcStat("")).toBeUndefined();
    expect(parseProcStat("garbage")).toBeUndefined();
    expect(parseProcStat("1 (x) S 1")).toBeUndefined();
  });
});

describe("descendantsOf", () => {
  it("follows children, grandchildren and a child that made its own session, but never the root or others", () => {
    const all = [
      info(10, 1),
      info(11, 10, 10),
      info(12, 11, 12, 12),
      info(13, 12, 12, 12),
      info(20, 1),
      info(21, 20),
    ];
    expect(descendantsOf(10, all).map((entry) => entry.pid).sort()).toEqual([11, 12, 13]);
  });

  it("also finds a member of the root's session whose parent died (reparented)", () => {
    const all = [info(10, 1, 10, 10), info(30, 1, 31, 10), info(40, 1, 40, 40)];
    expect(descendantsOf(10, all).map((entry) => entry.pid)).toEqual([30]);
  });

  it("finds an orphan of the root's session even when the root row is gone (the root already exited)", () => {
    const orphan: ProcInfo[] = [info(500, 1, 500, 400)];
    expect(descendantsOf(400, orphan).map((entry) => entry.pid)).toEqual([500]);
    expect(descendantsOf(400, [info(400, 1, 400, 400), ...orphan]).map((entry) => entry.pid)).toEqual([500]);
  });

  it("does not take another session's members, and not a process that merely has the root's pid as its group", () => {
    const all = [info(500, 1, 400, 999), info(501, 1, 501, 501)];
    expect(descendantsOf(400, all)).toEqual([]);
  });

  it("returns nothing when the root has no descendants", () => {
    expect(descendantsOf(10, [info(10, 1), info(20, 1)])).toEqual([]);
  });
});

describe.skipIf(isWindows)("the real process table", () => {
  it("describes this process and lists a child it spawned", async () => {
    const own = readProcInfo(process.pid);
    expect(own?.pid).toBe(process.pid);
    expect(own?.ppid).toBe(process.ppid);
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      await new Promise((resolve) => child.once("spawn", resolve));
      const below = descendantsOf(process.pid, (await listProcInfo())?.procs ?? []);
      expect(below.map((entry) => entry.pid)).toContain(child.pid);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("reads nothing for a pid that does not exist", () => {
    expect(readProcInfo(2 ** 22 + 12345)).toBeUndefined();
  });
});

describe.skipIf(isWindows)("findMarkedProcesses", () => {
  const children: ReturnType<typeof spawn>[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
  });

  async function start(env: Record<string, string>): Promise<number> {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: { PATH: process.env["PATH"] ?? "", ...env } });
    children.push(child);
    await new Promise((resolve) => child.once("spawn", resolve));
    return child.pid as number;
  }

  it("finds the process that carries the marker, and only that one, whatever its parent or group", async () => {
    const marker = randomUUID();
    const marked = await start({ [SESSION_MARKER_ENV]: marker });
    const other = await start({ [SESSION_MARKER_ENV]: randomUUID() });
    const bare = await start({});
    const table = (await listProcInfo())?.procs ?? [];
    const scan = await findMarkedProcesses(table, marker);
    expect(scan.marked).toContain(marked);
    expect(scan.marked).not.toContain(other);
    expect(scan.marked).not.toContain(bare);
    expect(scan.read).toBeGreaterThan(0);
    expect(scan.complete).toBe(true);
  });

  it("is cut and says so when the process limit or the time budget is too small", async () => {
    const marker = randomUUID();
    await start({ [SESSION_MARKER_ENV]: marker });
    const table = (await listProcInfo())?.procs ?? [];
    expect(table.length).toBeGreaterThan(2);
    const capped = await findMarkedProcesses(table, marker, { maxProcesses: 1 });
    expect(capped.complete).toBe(false);
    const late = await findMarkedProcesses(table, marker, { budgetMs: -1 });
    expect(late.complete).toBe(false);
    expect(late.read).toBe(0);
    expect((await listProcInfo({ maxProcesses: 1 }))?.complete).toBe(false);
    expect((await listProcInfo())?.complete).toBe(true);
  });

  it("skips a process that vanished while it was being read, without failing", async () => {
    const marker = randomUUID();
    const ghost: ProcInfo = { pid: 2 ** 22 - 7, ppid: 1, pgrp: 1, sid: 1, state: "S", startTime: "1" };
    const scan = await findMarkedProcesses([ghost], marker);
    expect(scan).toMatchObject({ marked: [], read: 0, unreadable: 0 });
  });
});
