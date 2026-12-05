import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRuntimeEnv,
  createClaudeStreamParser,
  encodeUserMessage,
  ProcessSpawnError,
  spawnProcess,
  type ProcessHandle,
} from "../../src/server/infrastructure/process/index.js";
import {
  collect,
  FAKE_CLI,
  FakeCliHarness,
  isAlive,
  nextLine,
  parseJsonLine,
  waitFor,
} from "../helpers/processKit.js";

const posixOnly = it.skipIf(process.platform === "win32");
const harness = new FakeCliHarness();

afterEach(async () => {
  await harness.cleanup();
});

async function readReady(handle: ProcessHandle): Promise<Record<string, unknown>> {
  for await (const line of handle.stdout) {
    const parsed = parseJsonLine(line);
    if (parsed["event"] === "ready") return parsed;
  }
  throw new Error("process ended before ready");
}

describe("spawnProcess: reading output", { timeout: 60000 }, () => {
  it("streams stream-json lines, normalizes them and reports a clean exit", async () => {
    const handle = await harness.spawn("stream");
    expect(handle.pid).toBeGreaterThan(1);
    const parser = createClaudeStreamParser();
    const kinds: string[] = [];
    for await (const line of handle.stdout) {
      for (const event of parser.parseLine(line.text, { truncated: line.truncated })) kinds.push(event.kind);
    }
    expect(kinds).toEqual([
      "hook_event",
      "hook_event",
      "session_init",
      "rate_limit",
      "text_delta",
      "text_delta",
      "assistant_message",
      "tool_use",
      "result",
    ]);
    const exit = await handle.exit;
    expect(exit).toMatchObject({ code: 0, signal: null, stoppedBy: null });
    await handle.closed;
  });

  it("maps an authentication failure to authentication_failed and exit code 1", async () => {
    const handle = await harness.spawn("auth-failed");
    const parser = createClaudeStreamParser();
    const codes: (string | undefined)[] = [];
    for await (const line of handle.stdout) {
      for (const event of parser.parseLine(line.text)) {
        if (event.kind === "assistant_message" || event.kind === "result") codes.push(event.errorCode);
      }
    }
    expect(codes).toEqual(["authentication_failed", "authentication_failed"]);
    expect((await handle.exit).code).toBe(1);
  });

  it("gives the child only the environment it was given", async () => {
    const env = buildRuntimeEnv(
      { ...process.env, TOP_SECRET_TOKEN: "leak-me", ANTHROPIC_API_KEY: "sk-test" },
      { set: { ALLOWED_EXTRA: "1" } },
    );
    const handle = await harness.spawn("env", [], { env });
    const [line] = await collect(handle.stdout);
    if (line === undefined) throw new Error("no output");
    const names = parseJsonLine(line)["names"] as string[];
    expect(names).toContain("ALLOWED_EXTRA");
    expect(names).not.toContain("TOP_SECRET_TOKEN");
    expect(names).not.toContain("ANTHROPIC_API_KEY");
  });

  it("separates stdout and stderr", async () => {
    const handle = await harness.spawn("stderr-lines");
    const [out, err] = await Promise.all([collect(handle.stdout), collect(handle.stderr)]);
    expect(out.map((line) => line.text)).toEqual(["out"]);
    expect(err.map((line) => line.text)).toEqual(["warn one", "warn two"]);
  });

  it("writes stream-json turns to stdin and ends cleanly when stdin closes", async () => {
    const handle = await harness.spawn("echo-stdin");
    const iterator = handle.stdout[Symbol.asyncIterator]();
    expect(parseJsonLine(await nextLine(iterator))["event"]).toBe("ready");
    await handle.write(encodeUserMessage("xin chào\nthế giới"));
    const echoed = parseJsonLine(await nextLine(iterator));
    expect(JSON.parse(echoed["line"] as string)).toEqual({
      type: "user",
      message: { role: "user", content: "xin chào\nthế giới" },
    });
    await handle.closeStdin();
    expect(parseJsonLine(await nextLine(iterator))["event"]).toBe("stdin_closed");
    expect((await handle.exit).code).toBe(0);
    await expect(handle.write("late")).rejects.toThrow();
    await handle.closeStdin();
  });

  it("truncates a line over the limit, keeps going, and keeps memory bounded", async () => {
    const huge = 3 * 1024 * 1024;
    const handle = await harness.spawn("huge-line", [`--bytes=${huge}`], {
      maxLineBytes: 64 * 1024,
      maxBufferedBytes: 256 * 1024,
    });
    const lines = await collect(handle.stdout);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ truncated: true, bytes: huge });
    expect(lines[0]?.text.length).toBe(64 * 1024);
    expect(lines[1]).toMatchObject({ text: "after-huge", truncated: false });
    expect(handle.stdout.stats.peakBufferedBytes).toBeLessThan(256 * 1024 + 128 * 1024);
    expect(createClaudeStreamParser().parseLine(lines[0]?.text ?? "", { truncated: true })).toMatchObject([
      { kind: "invalid", reason: "line_truncated" },
    ]);
  });

  it("delivers a final line that has no newline", async () => {
    const handle = await harness.spawn("no-trailing-newline");
    expect((await collect(handle.stdout)).map((line) => line.text)).toEqual(["first", "second-without-newline"]);
  });

  it("decodes a UTF-8 character split across writes", async () => {
    const handle = await harness.spawn("utf8-split");
    expect((await collect(handle.stdout)).map((line) => line.text)).toEqual(["xin chào — 日本語 ✓"]);
  });

  it("applies backpressure: an unread pipe stalls the child instead of filling memory", async () => {
    const lineCount = 20000;
    const maxBufferedBytes = 64 * 1024;
    const handle = await harness.spawn("flood", [`--lines=${lineCount}`, "--width=1000"], {
      maxLineBytes: 4096,
      maxBufferedBytes,
    });
    await waitFor(() => handle.stdout.stats.bufferedBytes >= maxBufferedBytes, "buffer budget to fill");
    let exited = false;
    void handle.exit.then(() => {
      exited = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(exited).toBe(false);
    expect(handle.stdout.stats.peakBufferedBytes).toBeLessThan(maxBufferedBytes + 256 * 1024);

    const lines = await collect(handle.stdout);
    expect(lines).toHaveLength(lineCount + 1);
    expect(lines.at(-1)?.text).toBe("flood-done");
    expect(handle.stdout.stats.peakBufferedBytes).toBeLessThan(maxBufferedBytes + 256 * 1024);
    expect((await handle.exit).code).toBe(0);
  });

  it("reports a non-zero exit code and a process that dies abruptly with its partial line", async () => {
    const coded = await harness.spawn("exit-code", ["--code=3"]);
    expect((await collect(coded.stdout)).map((line) => line.text)).toEqual(["bye"]);
    expect(await coded.exit).toMatchObject({ code: 3, signal: null, stoppedBy: null });

    if (process.platform === "win32") return;
    const crashed = await harness.spawn("crash");
    expect((await collect(crashed.stdout)).map((line) => line.text)).toEqual(["partial-before-crash"]);
    expect(await crashed.exit).toMatchObject({ code: null, signal: "SIGKILL", stoppedBy: null });
    await crashed.closed;
  });
});

describe("spawnProcess: validation", { timeout: 30000 }, () => {
  const valid = { file: process.execPath, args: [FAKE_CLI, "--mode=stream"], cwd: os.tmpdir(), env: {} };

  async function codeOf(overrides: Record<string, unknown>): Promise<string> {
    try {
      await spawnProcess({ ...valid, ...overrides });
    } catch (error) {
      if (error instanceof ProcessSpawnError) return error.code;
      throw error;
    }
    throw new Error("expected spawn to be rejected");
  }

  it("rejects bad files, args, cwd and env before spawning", async () => {
    expect(await codeOf({ file: "node" })).toBe("invalid_file");
    expect(await codeOf({ file: path.join(os.tmpdir(), "does-not-exist-agent-os") })).toBe("invalid_file");
    expect(await codeOf({ file: os.tmpdir() })).toBe("invalid_file");
    expect(await codeOf({ file: `${process.execPath}\0` })).toBe("invalid_file");
    expect(await codeOf({ args: ["ok", "bad\0arg"] })).toBe("invalid_args");
    expect(await codeOf({ args: "not-an-array" })).toBe("invalid_args");
    expect(await codeOf({ args: [1] })).toBe("invalid_args");
    expect(await codeOf({ cwd: "relative" })).toBe("invalid_cwd");
    expect(await codeOf({ cwd: path.join(os.tmpdir(), "does-not-exist-agent-os") })).toBe("invalid_cwd");
    expect(await codeOf({ cwd: FAKE_CLI })).toBe("invalid_cwd");
    expect(await codeOf({ env: undefined })).toBe("invalid_env");
    expect(await codeOf({ env: { A: 1 } })).toBe("invalid_env");
    expect(await codeOf({ env: { A: "x\0y" } })).toBe("invalid_env");
    expect(await codeOf({ env: { "A=B": "x" } })).toBe("invalid_env");
  });

  it("rejects cmd and bat shims", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-shim-"));
    try {
      const shim = path.join(dir, "claude.cmd");
      fs.writeFileSync(shim, "@echo off\n");
      expect(await codeOf({ file: shim })).toBe("unsupported_shim");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("surfaces a spawn failure for a non-executable file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-noexec-"));
    try {
      const file = path.join(dir, "not-executable");
      fs.writeFileSync(file, "#!/bin/sh\n", { mode: 0o644 });
      expect(await codeOf({ file })).toBe("spawn_failed");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never starts a shell: metacharacters in args stay literal", async () => {
    const handle = await harness.spawn("env", ["; echo injected", "$(echo injected)", "&& echo injected"]);
    const lines = await collect(handle.stdout);
    expect(lines.map((line) => line.text).join("\n")).not.toContain("injected");
    expect((await handle.exit).code).toBe(0);
  });
});

describe("stopping the process tree (POSIX)", { timeout: 60000 }, () => {
  posixOnly("stops a cooperative process with SIGTERM and proves it is gone", async () => {
    const handle = await harness.spawn("hang");
    await readReady(handle);
    const evidence = await handle.stop("user", { graceMs: 5000 });

    expect(evidence.pid).toBe(handle.pid);
    expect(evidence.signals.map((signal) => signal.signal)).toEqual(["SIGTERM"]);
    expect(evidence).toMatchObject({
      platform: "posix",
      reason: "user",
      alreadyGone: false,
      confirmedDead: true,
      verification: { method: "process_group_probe", treeAlive: false },
    });
    expect(isAlive(handle.pid)).toBe(false);
    expect(() => process.kill(-handle.pid, 0)).toThrow(/ESRCH/);
    expect(await handle.exit).toMatchObject({ signal: "SIGTERM", stoppedBy: "user" });
    await handle.closed;
  });

  posixOnly("escalates to SIGKILL for a process that ignores SIGTERM", async () => {
    const handle = await harness.spawn("ignore-term");
    await readReady(handle);
    const evidence = await handle.stop("timeout", { graceMs: 300 });

    expect(evidence.signals.map((signal) => signal.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(evidence.confirmedDead).toBe(true);
    expect(isAlive(handle.pid)).toBe(false);
    expect(await handle.exit).toMatchObject({ signal: "SIGKILL", stoppedBy: "timeout" });
  });

  posixOnly("kills the whole group including a stubborn grandchild", async () => {
    const handle = await harness.spawn("stubborn-tree");
    const ready = await readReady(handle);
    const grandchild = ready["grandchild"] as number;
    harness.trackPid(grandchild);
    expect(isAlive(grandchild)).toBe(true);

    const evidence = await handle.stop("user", { graceMs: 300 });

    expect(evidence.signals.map((signal) => signal.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(evidence.confirmedDead).toBe(true);
    await waitFor(() => !isAlive(grandchild), "grandchild to disappear");
    expect(isAlive(handle.pid)).toBe(false);
    expect(() => process.kill(-handle.pid, 0)).toThrow(/ESRCH/);
  });

  posixOnly("escalates when the leader obeys SIGTERM but its child does not", async () => {
    const handle = await harness.spawn("mortal-leader-stubborn-child");
    const ready = await readReady(handle);
    const grandchild = ready["grandchild"] as number;
    harness.trackPid(grandchild);

    const evidence = await handle.stop("shutdown", { graceMs: 300 });

    expect(evidence.signals.map((signal) => signal.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(evidence.confirmedDead).toBe(true);
    expect(isAlive(grandchild)).toBe(false);
    expect((await handle.exit).signal).toBe("SIGTERM");
  });

  posixOnly("is idempotent: concurrent and repeated stop calls share one result", async () => {
    const handle = await harness.spawn("ignore-term");
    await readReady(handle);
    const [first, second] = await Promise.all([
      handle.stop("user", { graceMs: 200 }),
      handle.stop("timeout", { graceMs: 9999 }),
    ]);
    expect(second).toBe(first);
    expect(await handle.stop("shutdown")).toBe(first);
    expect(first.reason).toBe("user");
    expect((await handle.exit).stoppedBy).toBe("user");
  });

  it("is safe and does nothing when the process already exited by itself", async () => {
    const handle = await harness.spawn("exit-code", ["--code=0"]);
    await collect(handle.stdout);
    const exit = await handle.exit;
    expect(exit.stoppedBy).toBeNull();

    const evidence = await handle.stop("shutdown");
    expect(evidence).toMatchObject({ alreadyGone: true, confirmedDead: true, signals: [] });
    expect((await handle.exit).stoppedBy).toBeNull();
    expect(await handle.stop("user")).toBe(evidence);
  });

  posixOnly("still kills orphaned descendants after the leader exited by itself", async () => {
    const handle = await harness.spawn("orphaning-leader");
    const ready = await readReady(handle);
    const grandchild = ready["grandchild"] as number;
    harness.trackPid(grandchild);
    await handle.exit;
    expect(isAlive(grandchild)).toBe(true);

    const evidence = await handle.stop("shutdown", { graceMs: 300 });

    expect(evidence.alreadyGone).toBe(false);
    expect(evidence.signals.map((signal) => signal.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(evidence.confirmedDead).toBe(true);
    expect(isAlive(grandchild)).toBe(false);
    expect((await handle.exit).stoppedBy).toBeNull();
  });

  posixOnly("ends the output channels after a stop even with data still pending", async () => {
    const handle = await harness.spawn("stubborn-tree");
    await readReady(handle);
    await handle.stop("user", { graceMs: 200 });
    await handle.closed;
    expect(handle.stdout.stats.ended).toBe(true);
    expect(handle.stderr.stats.ended).toBe(true);
  });
});
