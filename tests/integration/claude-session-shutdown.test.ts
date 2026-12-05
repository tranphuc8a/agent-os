import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeSessionRuntime } from "../../src/server/infrastructure/runtime-adapters/claudeSessionRuntime.js";
import { eventually, readAll, startRequest } from "../helpers/claudeKit.js";
import { makeTempDir, type TempDir } from "../helpers/fsKit.js";

const linuxOnly = process.platform !== "linux";

let dir: TempDir;
let workspace: string;
let runtimes: ClaudeSessionRuntime[];

/** Pids of live processes whose command line contains `needle` (Linux `/proc`; a zombie has no command line). */
function runningWith(needle: string): number[] {
  const found: number[] = [];
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      if (fs.readFileSync(`/proc/${name}/cmdline`, "utf8").includes(needle)) found.push(Number(name));
    } catch {
      // gone
    }
  }
  return found;
}

/** A `claude` that ignores SIGTERM: only SIGKILL ends it, so a polite stop has to wait out its grace. */
function stubbornClaude(name: string, body: string): { file: string; needle: string } {
  const folder = path.join(dir.root, name);
  fs.mkdirSync(folder);
  const file = path.join(folder, "claude");
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { file, needle: folder };
}

function makeRuntime(file: string, overrides: ConstructorParameters<typeof ClaudeSessionRuntime>[0] extends infer O ? Partial<O> : never): ClaudeSessionRuntime {
  const runtime = new ClaudeSessionRuntime({
    resolveRuntime: () => ({ executablePath: file }),
    initTimeoutMs: 10_000,
    ...overrides,
  });
  runtimes.push(runtime);
  return runtime;
}

beforeEach(() => {
  dir = makeTempDir("agent-os-claude-shutdown-");
  workspace = path.join(fs.realpathSync(dir.root), "ws");
  fs.mkdirSync(workspace);
  runtimes = [];
});

afterEach(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.shutdown()));
  for (const pid of runningWith(dir.root)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  dir.cleanup();
});

const SLOW_STOP = { graceMs: 20_000, verifyTimeoutMs: 5000 };
const FAST_SHUTDOWN = { graceMs: 200, verifyTimeoutMs: 3000 };

describe.skipIf(linuxOnly)("a stop that began when the output ended is still a process the port answers for", () => {
  /** Exits at once and leaves a SIGTERM-ignoring child of the same group: the stop begun by `release()` sits in its grace. */
  const leavesStubbornChild = (name: string) =>
    stubbornClaude(name, "( trap '' TERM; while :; do sleep 1; done ) >/dev/null 2>&1 </dev/null &\nexit 0");

  async function startAndLetItRelease(runtime: ClaudeSessionRuntime, file: string, needle: string): Promise<void> {
    const started = await runtime.start(startRequest(workspace));
    void readAll(started);
    await eventually(() => runtime.liveCount === 0, "the output to end and the entry to be released");
    expect(runningWith(needle).length).toBeGreaterThan(0);
    expect(file).toBeTruthy();
  }

  it("shutdown waits for it and does not leave the child behind", async () => {
    const { file, needle } = leavesStubbornChild("release-shutdown");
    const runtime = makeRuntime(file, { stop: SLOW_STOP, shutdownStop: FAST_SHUTDOWN });
    await startAndLetItRelease(runtime, file, needle);

    const began = performance.now();
    await runtime.shutdown();

    expect(performance.now() - began).toBeLessThan(10_000);
    expect(runningWith(needle)).toEqual([]);
  });

  it("killAllSync kills its group too", async () => {
    const { file, needle } = leavesStubbornChild("release-killall");
    const runtime = makeRuntime(file, { stop: SLOW_STOP, shutdownStop: FAST_SHUTDOWN });
    await startAndLetItRelease(runtime, file, needle);

    runtime.killAllSync();

    await eventually(() => runningWith(needle).length === 0, "the group to be killed", 3000);
  });
});

describe.skipIf(linuxOnly)("a start that is aborted keeps its process known until the stop is done", () => {
  const ignoresTermAndNeverInits = (name: string) =>
    stubbornClaude(name, "trap '' TERM\nwhile :; do sleep 1; done");

  it("killAllSync reaches the process of a start that gave up waiting for init", async () => {
    const { file, needle } = ignoresTermAndNeverInits("abort-killall");
    const runtime = makeRuntime(file, { stop: SLOW_STOP, shutdownStop: FAST_SHUTDOWN, initTimeoutMs: 200 });
    const failed = runtime.start(startRequest(workspace, { initialPrompt: "hi" })).catch((error: unknown) => error);
    await eventually(() => runningWith(needle).length > 0, "the process to exist");
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(runtime.liveCount).toBe(0);
    expect(runningWith(needle).length).toBeGreaterThan(0);

    runtime.killAllSync();

    await eventually(() => runningWith(needle).length === 0, "the aborted start's group to be killed", 3000);
    await failed;
  });

  it("shutdown during the spawn waits for the start to abort its process", async () => {
    const { file, needle } = ignoresTermAndNeverInits("abort-shutdown");
    const runtime = makeRuntime(file, { stop: SLOW_STOP, shutdownStop: FAST_SHUTDOWN });
    const failed = runtime.start(startRequest(workspace, { initialPrompt: "hi" })).catch((error: unknown) => error);

    await runtime.shutdown();

    expect(runningWith(needle)).toEqual([]);
    expect(await failed).toBeInstanceOf(Error);
  });
});
