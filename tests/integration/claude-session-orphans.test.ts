import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ClaudeSessionRuntime,
  type ClaudeSessionRuntimeOptions,
} from "../../src/server/infrastructure/runtime-adapters/claudeSessionRuntime.js";
import { eventually, isState, makeFakeClaude, readAll, readUntil, startRequest } from "../helpers/claudeKit.js";
import { makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { isDeadOrZombie } from "../helpers/processKit.js";

const FAST_STOP = { graceMs: 300, verifyTimeoutMs: 5000 };
const linuxOnly = process.platform !== "linux";

let dir: TempDir;
let workspace: string;
let runtimes: ClaudeSessionRuntime[];
let strayPids: number[];

function makeRuntime(file: string, overrides: Partial<ClaudeSessionRuntimeOptions> = {}): ClaudeSessionRuntime {
  const runtime = new ClaudeSessionRuntime({
    resolveRuntime: () => ({ executablePath: file }),
    stop: FAST_STOP,
    shutdownStop: FAST_STOP,
    initTimeoutMs: 10_000,
    ...overrides,
  });
  runtimes.push(runtime);
  return runtime;
}

beforeEach(() => {
  dir = makeTempDir("agent-os-claude-orphans-");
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

describe.skipIf(linuxOnly)("a process of the session that lost its parent and left its group and session", () => {
  it("is found by the session marker and stopped while the root is still running", async () => {
    const fake = makeFakeClaude(dir.root, { scenario: "reparented-child", recordChild: true });
    const stops: { confirmedDead: boolean; coverage: string; survivors: number }[] = [];
    const runtime = makeRuntime(fake.file, { observer: { onStop: (_id, info) => stops.push(info) } });
    const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
    await readUntil(started, isState("waiting"));
    const leaf = fake.childPid();
    strayPids.push(leaf);
    expect(isDeadOrZombie(leaf)).toBe(false);

    const stopped = await runtime.stop({ handle: started.handle, reason: "user_stop", correlationId: crypto.randomUUID() });

    expect(isDeadOrZombie(leaf)).toBe(true);
    expect(stopped.lifecycle).toBe("stopped");
    expect(stopped.evidence).toHaveLength(1);
    expect(stopped.evidence[0]).toMatchObject({ source: "runtime.claude-code.stop", status: "verified" });
    expect(stopped.evidence[0]?.detail).toMatch(/^coverage=process_group_and_descendants;tracked=\d+;survivors=0;unreadable=\d+$/);
    expect(stops.at(-1)).toMatchObject({ confirmedDead: true, coverage: "process_group_and_descendants", survivors: 0 });
  });

  it("is stopped after the root exited by itself: the output ends, the port stops what is left, and says so", async () => {
    const fake = makeFakeClaude(dir.root, { scenario: "reparented-child-exit", recordChild: true });
    const stops: { alreadyGone: boolean; confirmedDead: boolean; coverage: string; survivors: number }[] = [];
    const runtime = makeRuntime(fake.file, { observer: { onStop: (_id, info) => stops.push(info) } });
    const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
    await readAll(started);
    const leaf = fake.childPid();
    strayPids.push(leaf);

    await eventually(() => isDeadOrZombie(leaf), "the orphan left by the exited root to be stopped");
    const settled = await runtime.stop({ handle: started.handle, reason: "user_stop", correlationId: crypto.randomUUID() });
    expect(settled.lifecycle).toBe("stopped");
    expect(settled.evidence[0]).toMatchObject({ status: "verified" });
    expect(stops.at(-1)).toMatchObject({ alreadyGone: false, confirmedDead: true, survivors: 0 });
  });

  it("never puts the marker into the evidence or the observer", async () => {
    const fake = makeFakeClaude(dir.root, { scenario: "reparented-child", recordChild: true });
    const seen: unknown[] = [];
    const runtime = makeRuntime(fake.file, { observer: { onStop: (_id, info) => seen.push(info) } });
    const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
    await readUntil(started, isState("waiting"));
    strayPids.push(fake.childPid());
    const environ = fs.readFileSync(`/proc/${String(fake.pid())}/environ`, "utf8");
    const marker = /AGENT_OS_SESSION_MARKER=([0-9a-f-]{36})/.exec(environ)?.[1];
    expect(marker).toBeDefined();
    const stopped = await runtime.stop({ handle: started.handle, reason: "user_stop", correlationId: crypto.randomUUID() });
    expect(JSON.stringify([stopped, seen, started.handle])).not.toContain(marker);
  });
});
