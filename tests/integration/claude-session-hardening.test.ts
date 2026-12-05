import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionPortError } from "../../src/server/application/sessions/runtimePort.js";
import { executableIdentityOf } from "../../src/server/infrastructure/filesystem/executableInspector.js";
import { createPosixTreeControl } from "../../src/server/infrastructure/process/index.js";
import {
  createClaudeCapabilityVerifier,
  stopShowsLiveStop,
} from "../../src/server/infrastructure/runtime-adapters/claudeCapabilityVerifier.js";
import {
  ClaudeSessionRuntime,
  type ClaudeSessionRuntimeOptions,
} from "../../src/server/infrastructure/runtime-adapters/claudeSessionRuntime.js";
import {
  eventually,
  isGone,
  isState,
  makeFakeClaude,
  readUntil,
  startRequest,
  type FakeClaude,
} from "../helpers/claudeKit.js";
import { isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { isAlive, isDeadOrZombie } from "../helpers/processKit.js";

const FAST_STOP = { graceMs: 300, verifyTimeoutMs: 5000 };

let dir: TempDir;
let workspace: string;
let runtimes: ClaudeSessionRuntime[];
let strayPids: number[];

function makeRuntime(
  resolve:
    FakeClaude | (() => { executablePath: string; identity?: string | null }),
  overrides: Partial<ClaudeSessionRuntimeOptions> = {},
): ClaudeSessionRuntime {
  const runtime = new ClaudeSessionRuntime({
    resolveRuntime:
      typeof resolve === "function"
        ? resolve
        : () => ({ executablePath: resolve.file }),
    stop: FAST_STOP,
    shutdownStop: FAST_STOP,
    initTimeoutMs: 10_000,
    ...overrides,
  });
  runtimes.push(runtime);
  return runtime;
}

beforeEach(() => {
  dir = makeTempDir("agent-os-claude-hard-");
  workspace = path.join(fs.realpathSync(dir.root), "ws");
  fs.mkdirSync(workspace);
  runtimes = [];
  strayPids = [];
});

afterEach(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.shutdown()));
  for (const pid of strayPids) {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
  dir.cleanup();
});

/** True once the fake process has written a complete record (the file existing is not enough while it is being written). */
const recordExists = (fake: FakeClaude): boolean => {
  try {
    return typeof fake.record().pid === "number";
  } catch {
    return false;
  }
};

describe.skipIf(isWindows)(
  "the executable a session runs (pin and links)",
  () => {
    it("starts the file whose identity matches the pin", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(() => ({
        executablePath: fake.file,
        identity: executableIdentityOf(fake.file),
      }));
      const started = await runtime.start(
        startRequest(workspace, { initialPrompt: "hi" }),
      );
      expect(started.process?.pid).toBe(fake.pid());
    });

    it("refuses, and spawns nothing, when the file is not the pinned one", async () => {
      const fake = makeFakeClaude(dir.root);
      const stale = executableIdentityOf(fake.file);
      fs.appendFileSync(fake.file, "# changed after the pin\n");
      const runtime = makeRuntime(() => ({
        executablePath: fake.file,
        identity: stale,
      }));
      const failure = await runtime
        .start(startRequest(workspace, { initialPrompt: "hi" }))
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(SessionPortError);
      expect(failure).toMatchObject({ code: "SESSION_RUNTIME_NOT_READY" });
      expect((failure as Error).message).toMatch(/probe/);
      expect(recordExists(fake)).toBe(false);
      expect(runtime.liveCount).toBe(0);
    });

    it("refuses a runtime that was never pinned (identity null)", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(() => ({
        executablePath: fake.file,
        identity: null,
      }));
      await expect(
        runtime.start(startRequest(workspace, { initialPrompt: "hi" })),
      ).rejects.toMatchObject({
        code: "SESSION_RUNTIME_NOT_READY",
      });
      expect(recordExists(fake)).toBe(false);
    });

    it("refuses a path that has become a link to a shell, even when nothing is pinned", async () => {
      const fake = makeFakeClaude(dir.root);
      const linkDir = path.join(dir.root, "linked");
      fs.mkdirSync(linkDir);
      fs.symlinkSync("/bin/sh", path.join(linkDir, "claude"));
      const runtime = makeRuntime(() => ({
        executablePath: path.join(linkDir, "claude"),
      }));
      await expect(
        runtime.start(startRequest(workspace, { initialPrompt: "hi" })),
      ).rejects.toMatchObject({
        code: "SESSION_RUNTIME_NOT_READY",
      });
      expect(recordExists(fake)).toBe(false);
    });

    it("runs the file a link resolves to (native installer layout)", async () => {
      const fake = makeFakeClaude(dir.root);
      const target = path.join(
        dir.root,
        "share",
        "claude",
        "versions",
        "2.1.332",
      );
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(fake.file, target);
      fs.chmodSync(target, 0o755);
      const link = path.join(dir.root, "bin", "claude");
      fs.mkdirSync(path.dirname(link));
      fs.symlinkSync(target, link);
      const runtime = makeRuntime(() => ({
        executablePath: link,
        identity: executableIdentityOf(link),
      }));
      const started = await runtime.start(
        startRequest(workspace, { initialPrompt: "hi" }),
      );
      expect(started.process?.pid).toBe(fake.pid());
    });
  },
);

describe.skipIf(isWindows)(
  "the working directory is confirmed after the spawn",
  () => {
    it("kills a process whose real cwd is not the directory that was verified (swap between check and spawn)", async () => {
      const elsewhere = path.join(fs.realpathSync(dir.root), "elsewhere");
      fs.mkdirSync(elsewhere);
      const fake = makeFakeClaude(dir.root);
      let swapped = false;
      // The environment is read after the directory check and before the spawn: the one place a swap can be made deterministic.
      const env = {
        get PATH(): string {
          if (!swapped) {
            swapped = true;
            fs.renameSync(workspace, `${workspace}-moved`);
            fs.symlinkSync(elsewhere, workspace);
          }
          return process.env["PATH"] ?? "";
        },
      } as NodeJS.ProcessEnv;
      const runtime = makeRuntime(fake, { env });
      await expect(
        runtime.start(startRequest(workspace, { initialPrompt: "hi" })),
      ).rejects.toMatchObject({
        code: "SESSION_WORKSPACE_BLOCKED",
      });
      expect(swapped).toBe(true);
      // The start only fails after the stop finished, so the process is gone (or never got far enough to write its record).
      if (fs.existsSync(fake.recordPath)) {
        await eventually(
          () => isGone(fake.pid()),
          "the wrongly placed process to be killed",
        );
      }
      expect(runtime.liveCount).toBe(0);
    });

    it("accepts a process that is where it was verified to be", async () => {
      const fake = makeFakeClaude(dir.root);
      const started = await makeRuntime(fake).start(
        startRequest(workspace, { initialPrompt: "hi" }),
      );
      expect(fake.record().cwd).toBe(workspace);
      expect(started.handle.evidence.length).toBeGreaterThan(0);
    });
  },
);

describe.skipIf(isWindows)("shutdown while a session is still starting", () => {
  it("cancels a start that waits for init and leaves no process", async () => {
    const fake = makeFakeClaude(dir.root, { initDelayMs: 15_000 });
    const runtime = makeRuntime(fake, { initTimeoutMs: 60_000 });
    const starting = runtime
      .start(startRequest(workspace, { initialPrompt: "hi" }))
      .catch((error: unknown) => error);
    await eventually(() => recordExists(fake), "the process to start");
    const pid = fake.pid();
    strayPids.push(pid);
    expect(runtime.liveCount).toBe(1);

    const began = Date.now();
    await runtime.shutdown();
    const failure = await starting;
    expect(failure).toBeInstanceOf(SessionPortError);
    expect(failure).toMatchObject({ code: "SESSION_START_FAILED" });
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(isDeadOrZombie(pid)).toBe(true);
    await eventually(() => isGone(pid), "the killed process to be reaped", 5_000);
    expect(runtime.liveCount).toBe(0);
  });

  it("does not leave a process when shutdown comes while the process is being spawned", async () => {
    const fake = makeFakeClaude(dir.root);
    const runtime = makeRuntime(fake);
    const starting = runtime
      .start(startRequest(workspace, { initialPrompt: "hi" }))
      .catch((error: unknown) => error);
    await runtime.shutdown();
    expect(await starting).toBeInstanceOf(SessionPortError);
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (recordExists(fake)) {
      const pid = fake.pid();
      strayPids.push(pid);
      expect(isDeadOrZombie(pid)).toBe(true);
      await eventually(() => isGone(pid), "the killed process to be reaped", 5_000);
    }
    expect(runtime.liveCount).toBe(0);
  });

  it("counts a starting session once toward the concurrency limit", async () => {
    const fake = makeFakeClaude(dir.root, { initDelayMs: 15_000 });
    const runtime = makeRuntime(fake, {
      maxConcurrent: 1,
      initTimeoutMs: 60_000,
    });
    const starting = runtime
      .start(startRequest(workspace, { initialPrompt: "hi" }))
      .catch((error: unknown) => error);
    await eventually(() => recordExists(fake), "the process to start");
    strayPids.push(fake.pid());
    expect(runtime.liveCount).toBe(1);
    await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({
      code: "SESSION_START_FAILED",
    });
    await runtime.shutdown();
    await starting;
  });

  it("killAllSync (the exit-handler safety net) kills the process group of every live session", async () => {
    const fake = makeFakeClaude(dir.root);
    const runtime = makeRuntime(fake);
    const started = await runtime.start(
      startRequest(workspace, { initialPrompt: "hi" }),
    );
    await readUntil(started, isState("waiting"));
    const pid = fake.pid();
    strayPids.push(pid);
    expect(isAlive(pid)).toBe(true);
    runtime.killAllSync();
    await eventually(() => isGone(pid), "the process group to be killed");
  });
});

describe.skipIf(isWindows)(
  "a session that spawned a process outside its process group (setsid)",
  () => {
    it("stops that process too and reports the coverage it looked at", async () => {
      const fake = makeFakeClaude(dir.root, {
        scenario: "escaped-child",
        recordChild: true,
      });
      const stops: {
        confirmedDead: boolean;
        coverage: string;
        survivors: number;
      }[] = [];
      const runtime = makeRuntime(fake, {
        observer: { onStop: (_id, info) => stops.push(info) },
      });
      const started = await runtime.start(
        startRequest(workspace, { initialPrompt: "hi" }),
      );
      await readUntil(started, isState("waiting"));
      const child = fake.childPid();
      strayPids.push(child);
      expect(isDeadOrZombie(child)).toBe(false);

      const stopped = await runtime.stop({
        handle: started.handle,
        reason: "user_stop",
        correlationId: crypto.randomUUID(),
      });
      expect(stopped.lifecycle).toBe("stopped");
      expect(isDeadOrZombie(child)).toBe(true);
      expect(isGone(fake.pid())).toBe(true);
      expect(stops.at(-1)).toEqual({
        alreadyGone: false,
        confirmedDead: true,
        coverage: "process_group_and_descendants",
        survivors: 0,
      });
    });

    it("does not call the session stopped while such a process is still alive", async () => {
      const fake = makeFakeClaude(dir.root, {
        scenario: "escaped-child",
        recordChild: true,
      });
      const refusingControl = {
        ...createPosixTreeControl(),
        signalDescendant: () => "failed" as const,
      };
      const stops: { confirmedDead: boolean; survivors: number }[] = [];
      const runtime = makeRuntime(fake, {
        treeControl: refusingControl,
        stop: { graceMs: 100, verifyTimeoutMs: 400 },
        shutdownStop: { graceMs: 100, verifyTimeoutMs: 400 },
        observer: { onStop: (_id, info) => stops.push(info) },
      });
      const started = await runtime.start(
        startRequest(workspace, { initialPrompt: "hi" }),
      );
      await readUntil(started, isState("waiting"));
      const child = fake.childPid();
      strayPids.push(child);

      const stopped = await runtime.stop({
        handle: started.handle,
        reason: "user_stop",
        correlationId: crypto.randomUUID(),
      });
      expect(isDeadOrZombie(child)).toBe(false);
      expect(stopped.lifecycle).not.toBe("stopped");
      expect(stopped.evidence.every((ref) => ref.status !== "verified")).toBe(
        true,
      );
      expect(stops.at(-1)).toMatchObject({
        confirmedDead: false,
        survivors: 1,
      });
      process.kill(child, "SIGKILL");
    });
  },
);

describe.skipIf(isWindows)(
  "capability verification and a surviving descendant",
  () => {
    async function verifyWith(
      fake: FakeClaude,
      treeControl?: ReturnType<typeof createPosixTreeControl>,
    ) {
      const tempRoot = path.join(dir.root, "tmp");
      fs.mkdirSync(tempRoot, { recursive: true });
      const verifier = createClaudeCapabilityVerifier({
        tempRoot,
        stop: { graceMs: 100, verifyTimeoutMs: 600 },
        ...(treeControl === undefined ? {} : { treeControl }),
      });
      return verifier.verify({
        executablePath: fake.file,
        expectedIdentity: executableIdentityOf(fake.file),
      });
    }

    it("records stop as observed when the group and its escaped descendant are really gone", async () => {
      const fake = makeFakeClaude(dir.root, {
        scenario: "escaped-child",
        recordChild: true,
      });
      const observation = await verifyWith(fake);
      strayPids.push(fake.childPid());
      expect(observation.capabilities.start.observed).toBe(true);
      expect(observation.capabilities.output.observed).toBe(true);
      expect(observation.capabilities.stop).toMatchObject({ observed: true });
      expect(isDeadOrZombie(fake.childPid())).toBe(true);
    });

    it("does not record stop as observed while a descendant that could not be stopped is still alive", async () => {
      const fake = makeFakeClaude(dir.root, {
        scenario: "escaped-child",
        recordChild: true,
      });
      const observation = await verifyWith(fake, {
        ...createPosixTreeControl(),
        signalDescendant: () => "failed" as const,
      });
      const child = fake.childPid();
      strayPids.push(child);
      expect(isDeadOrZombie(child)).toBe(false);
      expect(observation.capabilities.start.observed).toBe(true);
      expect(observation.capabilities.stop.observed).toBe(false);
      process.kill(child, "SIGKILL");
    });
  },
);

describe.skipIf(isWindows)("a flood of deeply nested lines", () => {
  it("keeps the event loop responsive (no line costs more than its small CPU slice)", async () => {
    const baseline = await measureLag(500);
    const fake = makeFakeClaude(dir.root, { scenario: "flood-deep" });
    const runtime = makeRuntime(fake);
    const stopMeasuring = startLagMeter();
    const started = await runtime.start(
      startRequest(workspace, { initialPrompt: "hi" }),
    );
    const events = await readUntil(started, isState("waiting"));
    const flooded = stopMeasuring();
    expect(events.some((event) => event.outputType === "stdout")).toBe(true);
    expect(flooded).toBeLessThan(Math.max(baseline * 3, 50) + 100);
  });

  it("survives the flood and still delivers the turn (the deep lines are dropped as invalid)", async () => {
    const fake = makeFakeClaude(dir.root, {
      scenario: "flood-deep",
      reply: "after the flood",
    });
    const runtime = makeRuntime(fake);
    const started = await runtime.start(
      startRequest(workspace, { initialPrompt: "hi" }),
    );
    const events = await readUntil(started, isState("waiting"));
    expect(
      events
        .filter((event) => event.outputType === "stdout")
        .map((event) => event.payload.text),
    ).toEqual(["after the flood #1: hi"]);
  });
});

function startLagMeter(): () => number {
  let max = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    max = Math.max(max, now - last - 10);
    last = now;
  }, 10);
  return () => {
    clearInterval(timer);
    return max;
  };
}

async function measureLag(milliseconds: number): Promise<number> {
  const stop = startLagMeter();
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
  return stop();
}

describe("what counts as a stop shown on a live process", () => {
  it("only a stop that found the tree alive and confirmed it dead", () => {
    expect(stopShowsLiveStop({ alreadyGone: false, confirmedDead: true })).toBe(
      true,
    );
    expect(stopShowsLiveStop({ alreadyGone: true, confirmedDead: true })).toBe(
      false,
    );
    expect(
      stopShowsLiveStop({ alreadyGone: false, confirmedDead: false }),
    ).toBe(false);
    expect(stopShowsLiveStop({ alreadyGone: true, confirmedDead: false })).toBe(
      false,
    );
  });
});
