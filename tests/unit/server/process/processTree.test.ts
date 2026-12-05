import { describe, expect, it } from "vitest";
import {
  type DescendantRef,
  createWindowsTreeControl,
  resolveTaskkillPath,
  stopProcessTree,
  type SignalOutcome,
  type TreeControl,
  type TreeSignal,
} from "../../../../src/server/infrastructure/process/processTree.js";

type FakeOptions = {
  readonly diesOn?: TreeSignal | "never";
  readonly deathDelayMs?: number;
  readonly aliveAtStart?: boolean;
  readonly signalOutcome?: SignalOutcome;
};

function fakePosix(options: FakeOptions = {}): TreeControl & {
  readonly sent: { signal: TreeSignal; at: number }[];
  clock(): number;
} {
  let time = 1_000_000;
  let deathTime: number | undefined;
  const sent: { signal: TreeSignal; at: number }[] = [];
  const diesOn = options.diesOn ?? "SIGTERM";
  return {
    platform: "posix",
    probeMethod: "process_group_probe",
    sent,
    clock: () => time,
    isTreeAlive: () =>
      (options.aliveAtStart ?? true) && !(deathTime !== undefined && time >= deathTime),
    signalTree(_pid, signal) {
      sent.push({ signal, at: time });
      if (signal === diesOn && deathTime === undefined) deathTime = time + (options.deathDelayMs ?? 0);
      return options.signalOutcome ?? "sent";
    },
    killTreeForcibly: () => Promise.reject(new Error("posix does not use taskkill")),
    sleep: (ms) => {
      time += ms;
      return Promise.resolve();
    },
    now: () => time,
  };
}

describe("stopProcessTree (POSIX)", () => {
  it("does nothing and reports alreadyGone when the tree is already dead", async () => {
    const control = fakePosix({ aliveAtStart: false });
    const evidence = await stopProcessTree(4242, "user", control);
    expect(control.sent).toEqual([]);
    expect(evidence).toMatchObject({ alreadyGone: true, confirmedDead: true, signals: [] });
  });

  it("sends SIGTERM to the group and confirms death by probing", async () => {
    const control = fakePosix({ diesOn: "SIGTERM", deathDelayMs: 100 });
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 5000 });
    expect(control.sent.map((entry) => entry.signal)).toEqual(["SIGTERM"]);
    expect(evidence.signals.map((signal) => signal.signal)).toEqual(["SIGTERM"]);
    expect(evidence).toMatchObject({
      pid: 4242,
      platform: "posix",
      reason: "user",
      alreadyGone: false,
      confirmedDead: true,
      verification: { method: "process_group_probe", treeAlive: false },
    });
  });

  it("escalates to SIGKILL only after the grace period", async () => {
    const control = fakePosix({ diesOn: "SIGKILL" });
    const evidence = await stopProcessTree(4242, "timeout", control, { graceMs: 3000 });
    const [term, kill] = control.sent;
    expect(term?.signal).toBe("SIGTERM");
    expect(kill?.signal).toBe("SIGKILL");
    expect((kill?.at ?? 0) - (term?.at ?? 0)).toBeGreaterThanOrEqual(3000);
    expect(evidence.confirmedDead).toBe(true);
  });

  it("never claims the tree is dead just because signals were sent", async () => {
    const control = fakePosix({ diesOn: "never" });
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 100, verifyTimeoutMs: 200 });
    expect(evidence.signals.map((signal) => signal.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(evidence.signals.every((signal) => signal.outcome === "sent")).toBe(true);
    expect(evidence.confirmedDead).toBe(false);
    expect(evidence.verification.treeAlive).toBe(true);
  });

  it("records failed signals and still relies on the probe", async () => {
    const control = fakePosix({ diesOn: "never", signalOutcome: "failed" });
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 50, verifyTimeoutMs: 50 });
    expect(evidence.signals.map((signal) => signal.outcome)).toEqual(["failed", "failed"]);
    expect(evidence.confirmedDead).toBe(false);
  });

  it("refuses pids that would signal every process or the caller's group", async () => {
    const control = fakePosix();
    for (const pid of [0, 1, -1, -42, Number.NaN, 1.5]) {
      await expect(stopProcessTree(pid, "user", control)).rejects.toThrow(RangeError);
    }
    expect(control.sent).toEqual([]);
  });
});

function fakeWindows(options: {
  readonly taskkill: () => Promise<number | null>;
  readonly diesAfterTaskkill: boolean;
}): { control: TreeControl; calls: { file: string; args: readonly string[] }[] } {
  const calls: { file: string; args: readonly string[] }[] = [];
  let killed = false;
  const control = createWindowsTreeControl({
    systemRoot: "C:\\Windows",
    runTaskkill: async (file, args) => {
      calls.push({ file, args });
      const code = await options.taskkill();
      if (options.diesAfterTaskkill) killed = true;
      return code;
    },
    isPidAlive: () => !killed,
  });
  return { control, calls };
}

describe("stopProcessTree (Windows, faked)", () => {
  const quick = { verifyTimeoutMs: 100, pollIntervalMs: 5 };

  it("runs taskkill /PID <pid> /T /F from System32 without a shell and verifies the pid is gone", async () => {
    const { control, calls } = fakeWindows({ taskkill: () => Promise.resolve(0), diesAfterTaskkill: true });
    const evidence = await stopProcessTree(777, "user", control, quick);
    expect(calls).toEqual([
      { file: "C:\\Windows\\System32\\taskkill.exe", args: ["/PID", "777", "/T", "/F"] },
    ]);
    expect(evidence).toMatchObject({
      platform: "win32",
      confirmedDead: true,
      verification: { method: "pid_probe", treeAlive: false },
    });
    expect(evidence.signals).toMatchObject([{ signal: "taskkill", outcome: "sent" }]);
  });

  it("treats taskkill exit 128 as no such process", async () => {
    const { control } = fakeWindows({ taskkill: () => Promise.resolve(128), diesAfterTaskkill: true });
    const evidence = await stopProcessTree(777, "user", control, quick);
    expect(evidence.signals).toMatchObject([{ signal: "taskkill", outcome: "no_such_process" }]);
    expect(evidence.confirmedDead).toBe(true);
  });

  it("does not report stopped when taskkill succeeded but the pid is still alive", async () => {
    const { control } = fakeWindows({ taskkill: () => Promise.resolve(0), diesAfterTaskkill: false });
    const evidence = await stopProcessTree(777, "user", control, quick);
    expect(evidence.signals).toMatchObject([{ outcome: "sent" }]);
    expect(evidence.confirmedDead).toBe(false);
  });

  it("records a failing taskkill and an unexpected exit code", async () => {
    const failing = fakeWindows({
      taskkill: () => Promise.reject(new Error("spawn EPERM")),
      diesAfterTaskkill: false,
    });
    const first = await stopProcessTree(777, "user", failing.control, quick);
    expect(first.signals).toMatchObject([{ outcome: "failed", detail: "spawn EPERM" }]);
    expect(first.confirmedDead).toBe(false);

    const odd = fakeWindows({ taskkill: () => Promise.resolve(5), diesAfterTaskkill: false });
    const second = await stopProcessTree(777, "user", odd.control, quick);
    expect(second.signals).toMatchObject([{ outcome: "failed", detail: "exit 5" }]);
  });

  it("does nothing when the pid is already gone", async () => {
    const calls: unknown[] = [];
    const control = createWindowsTreeControl({
      systemRoot: "C:\\Windows",
      runTaskkill: () => {
        calls.push(1);
        return Promise.resolve(0);
      },
      isPidAlive: () => false,
    });
    const evidence = await stopProcessTree(777, "user", control, quick);
    expect(calls).toEqual([]);
    expect(evidence).toMatchObject({ alreadyGone: true, confirmedDead: true });
  });
});

describe("resolveTaskkillPath", () => {
  it("resolves from SystemRoot and rejects relative roots", () => {
    expect(resolveTaskkillPath("C:\\Windows")).toBe("C:\\Windows\\System32\\taskkill.exe");
    expect(resolveTaskkillPath("D:\\WINNT\\")).toBe("D:\\WINNT\\System32\\taskkill.exe");
    expect(() => resolveTaskkillPath("taskkill")).toThrow();
    expect(() => resolveTaskkillPath("System32")).toThrow();
    expect(() => createWindowsTreeControl({ systemRoot: "relative\\dir" })).toThrow();
  });
});

type FakeDescendant = { ref: DescendantRef; diesOn: TreeSignal | "never"; dead: boolean };

/** A POSIX control whose group dies on SIGTERM and that can see descendants outside the group. */
function fakeWithDescendants(descendants: FakeDescendant[], options: { signalDescendantOutcome?: SignalOutcome; scanFails?: boolean } = {}) {
  const base = fakePosix({ diesOn: "SIGTERM" });
  const signalled: { pid: number; signal: TreeSignal }[] = [];
  const control: TreeControl = {
    ...base,
    ...(options.scanFails === true ? {} : { snapshotDescendants: () => descendants.map((entry) => entry.ref) }),
    isDescendantAlive: (ref) => descendants.some((entry) => entry.ref.pid === ref.pid && !entry.dead),
    signalDescendant: (ref, signal) => {
      signalled.push({ pid: ref.pid, signal });
      const entry = descendants.find((candidate) => candidate.ref.pid === ref.pid);
      if (entry !== undefined && entry.diesOn === signal && options.signalDescendantOutcome !== "failed") entry.dead = true;
      return options.signalDescendantOutcome ?? "sent";
    },
  };
  return { control, signalled };
}

const escaped = (pid: number, diesOn: TreeSignal | "never" = "SIGTERM"): FakeDescendant => ({
  ref: { pid, startTime: "1000", inGroup: false },
  diesOn,
  dead: false,
});

describe("stopProcessTree and descendants outside the process group", () => {
  it("signals a descendant that left the group, and is dead only once that one is dead too", async () => {
    const child = escaped(9001);
    const { control, signalled } = fakeWithDescendants([child]);
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 1000 });
    expect(signalled).toEqual([{ pid: 9001, signal: "SIGTERM" }]);
    expect(evidence.confirmedDead).toBe(true);
    expect(evidence.verification).toMatchObject({
      coverage: "process_group_and_descendants",
      treeAlive: false,
      descendants: { tracked: 1, survivors: 0 },
    });
    expect(evidence.signals.map((signal) => [signal.signal, signal.scope ?? "process_group"])).toEqual([
      ["SIGTERM", "process_group"],
      ["SIGTERM", "descendants"],
    ]);
  });

  it("escalates to SIGKILL for a descendant that ignores SIGTERM", async () => {
    const child = escaped(9001, "SIGKILL");
    const { control, signalled } = fakeWithDescendants([child]);
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 500 });
    expect(signalled.map((entry) => entry.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(evidence.confirmedDead).toBe(true);
  });

  it("never reports the tree dead while a descendant survives; the survivors are only counted, never described", async () => {
    const stubborn = escaped(9001, "never");
    const { control } = fakeWithDescendants([stubborn, escaped(9002)], { signalDescendantOutcome: "sent" });
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 200, verifyTimeoutMs: 300 });
    expect(evidence.confirmedDead).toBe(false);
    expect(evidence.verification).toMatchObject({
      treeAlive: true,
      descendants: { tracked: 2, survivors: 1 },
    });
    expect(JSON.stringify(evidence)).not.toMatch(/9001|argv|cmdline|\/(usr|home|tmp)/);
  });

  it("is not dead either when a descendant cannot be signalled at all", async () => {
    const { control } = fakeWithDescendants([escaped(9001)], { signalDescendantOutcome: "failed" });
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 100, verifyTimeoutMs: 200 });
    expect(evidence.confirmedDead).toBe(false);
    expect(evidence.signals.some((signal) => signal.scope === "descendants" && signal.outcome === "failed")).toBe(true);
  });

  it("says the coverage is the process group when the process table cannot be read", async () => {
    const { control } = fakeWithDescendants([escaped(9001)], { scanFails: true });
    const evidence = await stopProcessTree(4242, "user", control, { graceMs: 100 });
    expect(evidence.confirmedDead).toBe(true);
    expect(evidence.verification.coverage).toBe("process_group");
    expect(evidence.verification.descendants).toBeUndefined();
  });

  it("a control with no descendant support (macOS) reports process_group coverage", async () => {
    const evidence = await stopProcessTree(4242, "user", fakePosix({ diesOn: "SIGTERM" }), { graceMs: 100 });
    expect(evidence.verification.coverage).toBe("process_group");
  });

  it("Windows evidence also says process_group coverage (taskkill /T misses orphans)", async () => {
    const control = createWindowsTreeControl({
      systemRoot: "C:\\Windows",
      runTaskkill: () => Promise.resolve(0),
      isPidAlive: () => false,
    });
    const evidence = await stopProcessTree(4242, "user", control);
    expect(evidence.verification.coverage).toBe("process_group");
  });
});

