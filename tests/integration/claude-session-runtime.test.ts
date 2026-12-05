import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeOutputEvent } from "../../src/shared/contracts/index.js";
import { SessionPortError } from "../../src/server/application/sessions/runtimePort.js";
import {
  ClaudeSessionRuntime,
  type ClaudeSessionRuntimeOptions,
} from "../../src/server/infrastructure/runtime-adapters/claudeSessionRuntime.js";
import {
  eventually,
  isGone,
  isState,
  makeFakeClaude,
  readAll,
  readUntil,
  startRequest,
  type FakeClaude,
} from "../helpers/claudeKit.js";
import { isWindows, linkDirectory, makeTempDir, symlinksSupported, type TempDir } from "../helpers/fsKit.js";

const FAST_STOP = { graceMs: 300, verifyTimeoutMs: 5000 };

let dir: TempDir;
let workspace: string;
let runtimes: ClaudeSessionRuntime[];
let spawnedPids: number[];

function makeRuntime(
  claude: FakeClaude | (() => string | undefined),
  overrides: Partial<ClaudeSessionRuntimeOptions> = {},
): ClaudeSessionRuntime {
  const runtime = new ClaudeSessionRuntime({
    resolveRuntime: () => {
      const file = typeof claude === "function" ? claude() : claude.file;
      return file === undefined ? undefined : { executablePath: file };
    },
    stop: FAST_STOP,
    shutdownStop: FAST_STOP,
    initTimeoutMs: 10_000,
    ...overrides,
  });
  runtimes.push(runtime);
  return runtime;
}

const trackPid = (fake: FakeClaude): void => {
  void eventually(() => fs.existsSync(fake.recordPath), "record", 15_000)
    .then(() => {
      spawnedPids.push(fake.pid());
    })
    .catch(() => undefined);
};

beforeEach(() => {
  dir = makeTempDir("agent-os-claude-rt-");
  workspace = path.join(fs.realpathSync(dir.root), "ws");
  fs.mkdirSync(workspace);
  runtimes = [];
  spawnedPids = [];
});

afterEach(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.shutdown()));
  for (const pid of spawnedPids) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  dir.cleanup();
});

const textsOf = (events: RuntimeOutputEvent[]) =>
  events.filter((event) => event.outputType === "stdout").map((event) => event.payload.text);
const statesOf = (events: RuntimeOutputEvent[]) =>
  events.filter((event) => event.outputType === "state").map((event) => event.payload.state);

describe.skipIf(isWindows)("ClaudeSessionRuntime", () => {
  describe("turns", () => {
    it("starts with a prompt, proves spawn and init, maps text to stdout and the result to waiting", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "hello" }));

      expect(started.handle.nativeHandleId).toMatch(/^claude-[0-9a-f-]{36}$/);
      expect(started.handle.nativeHandleId).not.toContain(String(started.process?.pid));
      expect(started.handle.evidence.map((ref) => [ref.source, ref.status])).toEqual([
        ["runtime.claude-code.spawn", "verified"],
        ["runtime.claude-code.init", "verified"],
      ]);
      expect(started.process?.pid).toBe(fake.pid());
      expect(fake.record().cwd).toBe(workspace);

      const events = await readUntil(started, isState("waiting"));
      expect(textsOf(events)).toEqual(["OK #1: hello"]);
      expect(events.at(-1)?.payload).toEqual({ state: "waiting" });
      expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index + 1));
      expect(new Set(events.map((event) => event.eventId)).size).toBe(events.length);
    });

    it("starts without a prompt as waiting on spawn evidence alone, then runs a sent message through running and waiting", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace));
      expect(started.handle.evidence.map((ref) => ref.source)).toEqual(["runtime.claude-code.spawn"]);

      const opening = await readUntil(started, isState("waiting"));
      expect(statesOf(opening)).toEqual(["waiting"]);

      await runtime.send(started.handle, "second question");
      const turn = await readUntil(started, isState("waiting"));
      expect(statesOf(turn)).toEqual(["running", "waiting"]);
      expect(textsOf(turn)).toEqual(["OK #1: second question"]);
    });

    it("refuses a message while a turn is running and after the process is gone", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "no-result" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "first" }));
      await expect(runtime.send(started.handle, "too early")).rejects.toMatchObject({
        code: "SESSION_INVALID_TRANSITION",
      });
      await runtime.stop({ handle: started.handle, reason: "user_stop", correlationId: crypto.randomUUID() });
      await expect(runtime.send(started.handle, "too late")).rejects.toMatchObject({
        code: "SESSION_RESUME_UNAVAILABLE",
      });
    });

    it("never reads a state from the text: 'completed' in the answer leaves the turn running until the result", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "no-result", reply: "task completed successfully" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "go" }));
      const events = await readUntil(started, (event) => event.outputType === "stdout");
      expect(textsOf(events)[0]).toContain("completed");
      expect(statesOf(events)).toEqual([]);
      await expect(runtime.send(started.handle, "again")).rejects.toBeInstanceOf(SessionPortError);
    });

    it("keeps hook output out of the stream and maps stderr lines to stderr events", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "hooks-first" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      const events = await readUntil(started, isState("waiting"));
      expect(JSON.stringify(events)).not.toContain("SECRET-HOOK-OUTPUT");

      const noisy = makeRuntime(makeFakeClaude(dir.root, { scenario: "stderr-noise" }));
      const second = await noisy.start(startRequest(workspace, { initialPrompt: "hi" }));
      const seen = await readUntil(second, isState("waiting"));
      expect(seen.some((event) => event.outputType === "stderr" && event.payload.text === "fake stderr line")).toBe(true);
    });
  });

  describe("failures", () => {
    it("a crash mid-turn becomes error process_crashed then failed, and frees the slot", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "crash-on-second" });
      const runtime = makeRuntime(fake, { maxConcurrent: 1 });
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "one" }));
      await readUntil(started, isState("waiting"));
      await runtime.send(started.handle, "two");
      const rest = await readAll(started);
      expect(rest.map((event) => [event.outputType, event.payload.state ?? event.payload.errorCode])).toEqual([
        ["state", "running"],
        ["error", "process_crashed"],
        ["state", "failed"],
      ]);
      expect(rest.at(-1)?.payload.errorCode).toBe("RUNTIME_PROCESS_CRASHED");
      await eventually(() => runtime.liveCount === 0, "slot freed");
    });

    it("an unexpected clean exit also fails the session instead of leaving it waiting", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "exit-after-result" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "one" }));
      const events = await readAll(started);
      expect(statesOf(events)).toEqual(["waiting", "failed"]);
      expect(events.at(-1)?.payload.errorCode).toBe("RUNTIME_PROCESS_EXITED");
    });

    it("authentication failure: one error event, failed with a stable code, no answer text", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "auth-failed" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      const events = await readAll(started);
      expect(events.filter((event) => event.outputType === "error").map((event) => event.payload.errorCode)).toEqual([
        "authentication_failed",
      ]);
      expect(textsOf(events)).toEqual([]);
      expect(events.at(-1)?.payload).toEqual({ state: "failed", errorCode: "RUNTIME_AUTHENTICATION_FAILED" });
    });

    it("an error result fails the session and stops the still-running process tree", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "result-error" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      const events = await readAll(started);
      expect(statesOf(events)).toEqual(["failed"]);
      expect(events.some((event) => event.outputType === "error" && event.payload.errorCode === "api_error")).toBe(true);
      await eventually(() => isGone(fake.pid()), "process reaped");
    });

    it("a budget-exceeded result is reported as such", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "budget-exceeded" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      const events = await readAll(started);
      expect(events.at(-1)?.payload.errorCode).toBe("RUNTIME_BUDGET_EXCEEDED");
    });

    it("rejects the start and stops the process when init never arrives in time", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "no-init" });
      const runtime = makeRuntime(fake, { initTimeoutMs: 1500 });
      trackPid(fake);
      const started = runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      await expect(started).rejects.toMatchObject({ code: "SESSION_START_FAILED" });
      expect(runtime.liveCount).toBe(0);
      expect(fs.existsSync(fake.recordPath)).toBe(true);
      await eventually(() => isGone(fake.pid()), "process stopped after init timeout");
    }, 30_000);

    it("rejects the start when the process exits before init", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "exit-before-init" });
      const runtime = makeRuntime(fake);
      await expect(runtime.start(startRequest(workspace, { initialPrompt: "hi" }))).rejects.toMatchObject({
        code: "SESSION_START_FAILED",
      });
      expect(runtime.liveCount).toBe(0);
    });

    it("rejects an invalid agent model instead of passing a free string to the CLI", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const request = startRequest(workspace, {
        agent: { snapshotId: "s", name: "a", instructions: "", model: "haiku; rm -rf /" },
      });
      await expect(runtime.start(request)).rejects.toMatchObject({ code: "SESSION_START_FAILED" });
      expect(fs.existsSync(fake.recordPath)).toBe(false);
    });
  });

  describe("stop", () => {
    it("stops the process tree with verified evidence, ends the stream with state stopped, and is idempotent", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      await readUntil(started, isState("waiting"));
      const input = { handle: started.handle, reason: "user_stop", correlationId: crypto.randomUUID() } as const;

      const result = await runtime.stop(input);
      expect(result.lifecycle).toBe("stopped");
      expect(result.evidence).toEqual([
        expect.objectContaining({ source: "runtime.claude-code.stop", status: "verified" }),
      ]);
      expect(isGone(fake.pid())).toBe(true);
      const tail = await readAll(started);
      expect(statesOf(tail)).toEqual(["stopped"]);
      expect(runtime.liveCount).toBe(0);

      const again = await runtime.stop(input);
      expect(again.lifecycle).toBe("stopped");
    });

    it("escalates to SIGKILL for a process that ignores SIGTERM and still confirms the tree dead", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "ignore-term" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      await readUntil(started, isState("waiting"));
      const result = await runtime.stop({ handle: started.handle, reason: "user_stop", correlationId: crypto.randomUUID() });
      expect(result.lifecycle).toBe("stopped");
      expect(isGone(fake.pid())).toBe(true);
    });

    it("answers for a handle it no longer knows with unknown and no evidence, never a fabricated stop", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace));
      const stranger = { ...started.handle, nativeHandleId: "claude-unknown" };
      const result = await runtime.stop({ handle: stranger, reason: "user_stop", correlationId: crypto.randomUUID() });
      expect(result).toMatchObject({ lifecycle: "unknown", evidence: [] });
    });

    it("is safe after the process exited by itself and still answers stopped", async () => {
      const fake = makeFakeClaude(dir.root, { scenario: "exit-after-result" });
      const runtime = makeRuntime(fake);
      const started = await runtime.start(startRequest(workspace, { initialPrompt: "one" }));
      await readAll(started);
      const result = await runtime.stop({ handle: started.handle, reason: "user_stop", correlationId: crypto.randomUUID() });
      expect(result.lifecycle).toBe("stopped");
    });

    it("tells an observer whether a stop met a live tree or an already gone one", async () => {
      const stops: { alreadyGone: boolean; confirmedDead: boolean }[] = [];
      const observer = { onStop: (_id: string, info: { alreadyGone: boolean; confirmedDead: boolean }) => stops.push(info) };
      const alive = makeRuntime(makeFakeClaude(dir.root), { observer });
      const a = await alive.start(startRequest(workspace, { initialPrompt: "hi" }));
      await readUntil(a, isState("waiting"));
      await alive.stop({ handle: a.handle, reason: "user_stop", correlationId: crypto.randomUUID() });

      const gone = makeRuntime(makeFakeClaude(dir.root, { scenario: "exit-after-result" }), { observer });
      const b = await gone.start(startRequest(workspace, { initialPrompt: "hi" }));
      await readAll(b);
      await gone.stop({ handle: b.handle, reason: "user_stop", correlationId: crypto.randomUUID() });
      await eventually(() => stops.length >= 2, "both stops observed");
      expect(stops[0]).toMatchObject({ alreadyGone: false, confirmedDead: true, survivors: 0 });
      expect(stops.at(-1)).toMatchObject({ confirmedDead: true });
    });

    it("shutdown stops every live process and refuses new starts", async () => {
      const first = makeFakeClaude(dir.root);
      const second = makeFakeClaude(dir.root);
      const runtime = makeRuntime((() => {
        const files = [first.file, second.file];
        let index = 0;
        return () => files[index++];
      })());
      const a = await runtime.start(startRequest(workspace, { initialPrompt: "a" }));
      const b = await runtime.start(startRequest(workspace, { initialPrompt: "b" }));
      expect(runtime.liveCount).toBe(2);
      await runtime.shutdown();
      expect(isGone(first.pid())).toBe(true);
      expect(isGone(second.pid())).toBe(true);
      expect(runtime.liveCount).toBe(0);
      await readAll(a);
      await readAll(b);
      await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({ code: "SESSION_START_FAILED" });
    });
  });

  describe("limits and environment", () => {
    it("refuses a start beyond the concurrency limit with a clear reason, and accepts one again after a stop", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake, { maxConcurrent: 2 });
      const a = await runtime.start(startRequest(workspace));
      await runtime.start(startRequest(workspace));
      const refused = await runtime.start(startRequest(workspace)).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SessionPortError);
      expect((refused as SessionPortError).code).toBe("SESSION_START_FAILED");
      expect((refused as SessionPortError).message).toContain("giới hạn 2");

      await runtime.stop({ handle: a.handle, reason: "user_stop", correlationId: crypto.randomUUID() });
      await expect(runtime.start(startRequest(workspace))).resolves.toBeDefined();
    });

    it("counts starts that are still in flight against the limit", async () => {
      const fake = makeFakeClaude(dir.root, { initDelayMs: 300 });
      const runtime = makeRuntime(fake, { maxConcurrent: 1 });
      const slow = runtime.start(startRequest(workspace, { initialPrompt: "slow" }));
      await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({ code: "SESSION_START_FAILED" });
      await slow;
    });

    it("gives the child no inherited secrets: API keys and tokens never reach it, the allow-list does", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake, {
        env: {
          PATH: process.env["PATH"],
          HOME: "/home/someone",
          ANTHROPIC_API_KEY: "sk-ant-test-secret",
          ANTHROPIC_AUTH_TOKEN: "token-secret",
          GITHUB_TOKEN: "ghp_secret",
          AWS_SECRET_ACCESS_KEY: "aws-secret",
        },
      });
      await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
      const { envNames } = fake.record();
      expect(envNames).toEqual(expect.arrayContaining(["PATH", "HOME"]));
      expect(envNames).not.toContain("ANTHROPIC_API_KEY");
      expect(envNames).not.toContain("ANTHROPIC_AUTH_TOKEN");
      expect(envNames).not.toContain("GITHUB_TOKEN");
      expect(envNames).not.toContain("AWS_SECRET_ACCESS_KEY");
    });

    it("runs claude with isolation and the safe permission mode, the agent's model, and never the prompt on argv", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake, { maxBudgetUsd: 0.05 });
      await runtime.start(
        startRequest(workspace, {
          initialPrompt: "PROMPT-MUST-NOT-BE-ARGV",
          agent: { snapshotId: "s", name: "a", instructions: "x", model: "sonnet" },
        }),
      );
      const { args } = fake.record();
      expect(args).toEqual(
        expect.arrayContaining([
          "-p",
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--safe-mode",
          "--strict-mcp-config",
          "--permission-mode",
          "dontAsk",
          "--max-budget-usd",
          "0.05",
        ]),
      );
      expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
      expect(args.join(" ")).not.toContain("PROMPT-MUST-NOT-BE-ARGV");
      expect(args).not.toContain("--include-partial-messages");
    });
  });

  describe("executable and working-directory re-checks at spawn time", () => {
    it("rejects when the registered path no longer exists, is not executable, or is not named claude", async () => {
      const fake = makeFakeClaude(dir.root);
      let current: string | undefined = fake.file;
      const runtime = makeRuntime(() => current);

      fs.chmodSync(fake.file, 0o644);
      await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({ code: "SESSION_RUNTIME_NOT_READY" });
      fs.chmodSync(fake.file, 0o755);

      const renamed = path.join(path.dirname(fake.file), "not-claude");
      fs.copyFileSync(fake.file, renamed);
      fs.chmodSync(renamed, 0o755);
      current = renamed;
      await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({ code: "SESSION_RUNTIME_NOT_READY" });

      fs.rmSync(fake.file);
      current = fake.file;
      await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({ code: "SESSION_RUNTIME_NOT_READY" });

      current = undefined;
      await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({ code: "SESSION_RUNTIME_NOT_READY" });
      expect(fs.existsSync(fake.recordPath)).toBe(false);
    });

    it("rejects a path that is a directory", async () => {
      const folder = path.join(dir.root, "dirclaude", "claude");
      fs.mkdirSync(folder, { recursive: true });
      const runtime = makeRuntime(() => folder);
      await expect(runtime.start(startRequest(workspace))).rejects.toMatchObject({ code: "SESSION_RUNTIME_NOT_READY" });
    });

    it.skipIf(!symlinksSupported)("rejects a cwd that was swapped for a symlink to somewhere else", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const outside = fs.realpathSync(fs.mkdtempSync(path.join(dir.root, "outside-")));
      const project = path.join(workspace, "project");
      fs.mkdirSync(project);
      fs.renameSync(project, path.join(dir.root, "moved-away"));
      linkDirectory(outside, project);
      await expect(
        runtime.start(startRequest(project, { workspaceRoot: workspace })),
      ).rejects.toMatchObject({ code: "SESSION_WORKSPACE_BLOCKED" });
      expect(fs.existsSync(fake.recordPath)).toBe(false);
    });

    it.skipIf(!symlinksSupported)("rejects a cwd whose parent directory became a symlink out of the root", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const outside = fs.realpathSync(fs.mkdtempSync(path.join(dir.root, "outside-")));
      fs.mkdirSync(path.join(outside, "inner"));
      const parent = path.join(workspace, "parent");
      fs.mkdirSync(path.join(parent, "inner"), { recursive: true });
      const cwd = path.join(parent, "inner");
      fs.renameSync(parent, path.join(dir.root, "moved-parent"));
      linkDirectory(outside, parent);
      await expect(runtime.start(startRequest(cwd, { workspaceRoot: workspace }))).rejects.toMatchObject({
        code: "SESSION_WORKSPACE_BLOCKED",
      });
      expect(fs.existsSync(fake.recordPath)).toBe(false);
    });

    it("rejects a cwd outside the granted root and a cwd that vanished", async () => {
      const fake = makeFakeClaude(dir.root);
      const runtime = makeRuntime(fake);
      const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(dir.root, "elsewhere-")));
      await expect(runtime.start(startRequest(elsewhere, { workspaceRoot: workspace }))).rejects.toMatchObject({
        code: "SESSION_WORKSPACE_BLOCKED",
      });
      await expect(runtime.start(startRequest(path.join(workspace, "gone")))).rejects.toMatchObject({
        code: "SESSION_WORKSPACE_BLOCKED",
      });
    });
  });

  it("does not leave processes behind across the whole suite of scenarios", async () => {
    const fake = makeFakeClaude(dir.root, { scenario: "ignore-term" });
    const runtime = makeRuntime(fake);
    const started = await runtime.start(startRequest(workspace, { initialPrompt: "hi" }));
    await readUntil(started, isState("waiting"));
    const pid = fake.pid();
    await runtime.shutdown();
    await vi.waitFor(() => {
      expect(isGone(pid)).toBe(true);
    });
  });
});
