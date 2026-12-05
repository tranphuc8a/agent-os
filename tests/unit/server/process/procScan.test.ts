import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  descendantsOf,
  listProcInfo,
  parseProcStat,
  readProcInfo,
  type ProcInfo,
} from "../../../../src/server/infrastructure/process/procScan.js";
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
      const below = descendantsOf(process.pid, listProcInfo() ?? []);
      expect(below.map((entry) => entry.pid)).toContain(child.pid);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("reads nothing for a pid that does not exist", () => {
    expect(readProcInfo(2 ** 22 + 12345)).toBeUndefined();
  });
});
