import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createClaudeCodeAdapter,
} from "../../../src/server/infrastructure/runtime-adapters/claudeCode.js";
import {
  createAntigravityCliAdapter,
  createGeminiCliAdapter,
} from "../../../src/server/infrastructure/runtime-adapters/googleCli.js";
import { minimalEnv } from "../../../src/server/infrastructure/runtime-adapters/minimalEnv.js";
import { scanPath } from "../../../src/server/infrastructure/runtime-adapters/pathScan.js";
import {
  runFixedCommand,
  type FixedCommand,
  type FixedCommandResult,
} from "../../../src/server/infrastructure/runtime-adapters/runFixedCommand.js";
import { executableIdentityOf, nodeExecutableFs, type ExecutableFs } from "../../../src/server/infrastructure/filesystem/executableInspector.js";
import { isWindows, makeTempDir, type TempDir } from "../../helpers/fsKit.js";
import { isDeadOrZombie, waitFor } from "../../helpers/processKit.js";

const temps: TempDir[] = [];
afterEach(() => {
  while (temps.length > 0) temps.pop()?.cleanup();
});
const tempDir = (): TempDir => {
  const dir = makeTempDir("agent-os-rt-");
  temps.push(dir);
  return dir;
};

function exited(stdout: string, exitCode = 0): FixedCommandResult {
  return { status: "exited", exitCode, stdout, stderr: "", truncated: false };
}

function scripted(results: Record<string, FixedCommandResult>) {
  const calls: FixedCommand[] = [];
  const run = (command: FixedCommand): Promise<FixedCommandResult> => {
    calls.push(command);
    return Promise.resolve(results[command.args.join(" ")] ?? { status: "spawn_error", code: "ENOENT" });
  };
  return { run, calls };
}

describe("claude-code adapter (scripted commands)", () => {
  const baseDeps = { platform: "linux" as const, env: { PATH: "/x", HOME: "/home/u", ANTHROPIC_API_KEY: "sk-secret" } };

  it("runs only the two fixed commands and reads version + valid login", async () => {
    const { run, calls } = scripted({
      "--version": exited("2.1.332 (Claude Code)\n"),
      "auth status": exited('{"loggedIn":true,"email":"a@b.c"}'),
    });
    const facts = await createClaudeCodeAdapter({ ...baseDeps, run }).probe("/opt/claude");
    expect(facts).toEqual({ execution: "ok", version: "2.1.332", authentication: "valid", authenticationCheck: "ok" });
    expect(calls.map((c) => [c.file, ...c.args])).toEqual([
      ["/opt/claude", "--version"],
      ["/opt/claude", "auth", "status"],
    ]);
    for (const call of calls) {
      expect(call.timeoutMs).toBe(10_000);
      expect(call.maxBytes).toBe(64 * 1024);
      expect(call.env).toEqual({ PATH: "/x", HOME: "/home/u" });
    }
  });

  it("exit 1 with loggedIn:false means login required", async () => {
    const { run } = scripted({
      "--version": exited("2.1.332 (Claude Code)"),
      "auth status": exited('{"loggedIn":false,"authMethod":"none"}', 1),
    });
    const facts = await createClaudeCodeAdapter({ ...baseDeps, run }).probe("/opt/claude");
    expect(facts).toMatchObject({ execution: "ok", authentication: "required", authenticationCheck: "ok" });
  });

  it("an auth command that errors or times out leaves the login unknown", async () => {
    for (const authResult of [
      { status: "timeout", stdout: "", stderr: "", truncated: false } as const,
      { status: "spawn_error", code: "EACCES" } as const,
      exited("garbage", 1),
    ]) {
      const { run } = scripted({ "--version": exited("2.1.332 (Claude Code)"), "auth status": authResult });
      const facts = await createClaudeCodeAdapter({ ...baseDeps, run }).probe("/opt/claude");
      expect(facts).toMatchObject({ execution: "ok", authentication: "unknown", authenticationCheck: "failed" });
    }
  });

  it("does not run auth status when the version check fails, and classifies the failure", async () => {
    const cases: [FixedCommandResult, string][] = [
      [{ status: "spawn_error", code: "ENOENT" }, "not_found"],
      [{ status: "spawn_error", code: "EACCES" }, "denied"],
      [{ status: "timeout", stdout: "", stderr: "", truncated: false }, "failed"],
      [exited("", 3), "failed"],
      [exited("not a version"), "failed"],
    ];
    for (const [versionResult, execution] of cases) {
      const { run, calls } = scripted({ "--version": versionResult });
      const facts = await createClaudeCodeAdapter({ ...baseDeps, run }).probe("/opt/claude");
      expect(facts.execution).toBe(execution);
      expect(calls).toHaveLength(1);
    }
  });
});

describe("gemini-cli and antigravity-cli adapters (version only)", () => {
  it("read --version and always leave login unknown, with no auth command", async () => {
    for (const make of [createGeminiCliAdapter, createAntigravityCliAdapter]) {
      const { run, calls } = scripted({ "--version": exited("tool 0.5.1") });
      const facts = await make({ platform: "linux", env: {}, run }).probe("/opt/tool");
      expect(facts).toEqual({
        execution: "ok",
        version: "0.5.1",
        authentication: "unknown",
        authenticationCheck: "not_supported",
      });
      expect(calls.map((c) => c.args.join(" "))).toEqual(["--version"]);
    }
  });

  it("a version it cannot parse stays unverified (no invented version)", async () => {
    const { run } = scripted({ "--version": exited("hello") });
    const facts = await createGeminiCliAdapter({ platform: "linux", env: {}, run }).probe("/opt/gemini");
    expect(facts.execution).toBe("ok");
    expect(facts.version).toBeUndefined();
  });
});

describe("minimalEnv", () => {
  it("forwards only what a CLI needs to find its install and login, never tokens", () => {
    const env = minimalEnv(
      {
        PATH: "/bin",
        HOME: "/h",
        XDG_CONFIG_HOME: "/c",
        CLAUDE_CONFIG_DIR: "/cc",
        ANTHROPIC_API_KEY: "k",
        GEMINI_API_KEY: "k",
        GITHUB_TOKEN: "t",
        AWS_SECRET_ACCESS_KEY: "s",
      },
      "linux",
    );
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", XDG_CONFIG_HOME: "/c", CLAUDE_CONFIG_DIR: "/cc" });
  });

  it("matches Windows names case-insensitively and keeps their spelling", () => {
    const env = minimalEnv({ Path: "C:\\x", SystemRoot: "C:\\Windows", UserProfile: "C:\\u", AppData: "C:\\a", API_TOKEN: "t" }, "win32");
    expect(env).toEqual({ Path: "C:\\x", SystemRoot: "C:\\Windows", UserProfile: "C:\\u", AppData: "C:\\a" });
  });
});

describe("scanPath", () => {
  const files = (existing: string[], dirs: string[] = []): ExecutableFs => ({
    realpathSync: (target) => {
      if (existing.includes(target) || dirs.includes(target)) return target;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    statSync: (target) => ({ isFile: () => existing.includes(target) }),
    lstatSync: () => ({ isSymbolicLink: () => false }),
    accessExecutableSync: () => undefined,
    identitySync: (target) => `fake:${target}`,
  });

  it("returns the first executable in PATH order, skipping empty and relative entries and directories", () => {
    const fake = files(["/b/claude", "/c/claude"], ["/a/claude"]);
    expect(scanPath("claude-code", ":rel:/a::/b:/c", "linux", fake)).toEqual({ executablePath: "/b/claude" });
  });

  it("never uses a relative PATH entry, even when a file of that name exists relative to it", () => {
    const fake = files(["rel/claude", "./rel/claude", "claude", "/b/claude"]);
    expect(scanPath("claude-code", "rel:./rel:.:/b", "linux", fake)).toEqual({ executablePath: "/b/claude" });
    expect(scanPath("claude-code", "rel:./rel:.", "linux", fake)).toEqual({});
  });

  it("finds nothing without PATH or when no directory holds the file", () => {
    expect(scanPath("claude-code", undefined, "linux", files([]))).toEqual({});
    expect(scanPath("claude-code", "", "linux", files([]))).toEqual({});
    expect(scanPath("claude-code", "/a:/b", "linux", files(["/a/gemini"]))).toEqual({});
  });

  it("on win32 looks for .exe and reports a shim-only install without returning it", () => {
    const exe = files(["C:\\t\\claude.exe"]);
    expect(scanPath("claude-code", "C:\\x;C:\\t", "win32", exe)).toEqual({ executablePath: "C:\\t\\claude.exe" });
    const shim = files(["C:\\npm\\gemini.cmd"]);
    expect(scanPath("gemini-cli", "C:\\npm", "win32", shim)).toEqual({ shimFound: true });
  });

  it.skipIf(isWindows)("walks real directories and requires the execute bit", () => {
    const withoutBit = tempDir();
    const withBit = tempDir();
    fs.writeFileSync(path.join(withoutBit.root, "claude"), "#!/bin/sh\n");
    fs.chmodSync(path.join(withoutBit.root, "claude"), 0o644);
    fs.writeFileSync(path.join(withBit.root, "claude"), "#!/bin/sh\n");
    fs.chmodSync(path.join(withBit.root, "claude"), 0o755);
    const pathEnv = [withoutBit.root, withBit.root].join(path.delimiter);
    expect(scanPath("claude-code", pathEnv, process.platform, nodeExecutableFs)).toEqual({
      executablePath: path.join(withBit.root, "claude"),
    });
  });
});

describe("runFixedCommand", () => {
  const node = process.execPath;
  const winEnv: Record<string, string> = isWindows ? { SystemRoot: process.env["SystemRoot"] ?? "" } : {};
  const base = { file: node, timeoutMs: 10_000, maxBytes: 1024, env: winEnv, cwd: process.cwd() };

  it("captures output and the exit code without a shell", async () => {
    const result = await runFixedCommand({
      ...base,
      args: ["-e", "process.stdout.write('hi $HOME'); process.stderr.write('e'); process.exit(3)"],
    });
    expect(result).toEqual({ status: "exited", exitCode: 3, stdout: "hi $HOME", stderr: "e", truncated: false });
  });

  it("passes only the given environment", async () => {
    process.env["AGENT_OS_TEST_LEAK"] = "leak";
    try {
      const result = await runFixedCommand({
        ...base,
        env: { ...winEnv, KEEP: "1" },
        args: ["-e", "process.stdout.write(`${process.env.KEEP}|${process.env.AGENT_OS_TEST_LEAK}`)"],
      });
      expect(result).toMatchObject({ status: "exited", stdout: "1|undefined" });
    } finally {
      delete process.env["AGENT_OS_TEST_LEAK"];
    }
  });

  it("caps each stream and says so", async () => {
    const result = await runFixedCommand({
      ...base,
      maxBytes: 100,
      args: ["-e", "process.stdout.write('x'.repeat(5000))"],
    });
    expect(result.status).toBe("exited");
    if (result.status === "exited") {
      expect(result.stdout).toHaveLength(100);
      expect(result.truncated).toBe(true);
    }
  });

  it("kills a command that outlives its timeout", async () => {
    const started = Date.now();
    const result = await runFixedCommand({ ...base, timeoutMs: 200, args: ["-e", "setInterval(() => {}, 1000)"] });
    expect(result.status).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it.skipIf(isWindows)("is not held by a background child that keeps the output pipe open (exit + grace, not pipe close)", async () => {
    const dir = tempDir();
    const pidFile = path.join(dir.root, "bg.pid");
    const script = path.join(dir.root, "claude");
    fs.writeFileSync(script, `#!/bin/sh\nsleep 120 &\necho $! > '${pidFile}'\necho "2.1.332 (Claude Code)"\nexit 0\n`, { mode: 0o755 });
    const started = Date.now();
    const result = await runFixedCommand({ ...base, file: script, args: [], env: {} });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result).toMatchObject({ status: "exited", exitCode: 0, stdout: "2.1.332 (Claude Code)\n" });
    const background = Number(fs.readFileSync(pidFile, "utf8"));
    await waitFor(() => isDeadOrZombie(background), "the background child to be killed", 10_000);
  });

  it.skipIf(isWindows)("a timeout releases the caller even when a child holds the pipe, and kills the whole group", async () => {
    const dir = tempDir();
    const pidFile = path.join(dir.root, "bg.pid");
    const script = path.join(dir.root, "claude");
    fs.writeFileSync(script, `#!/bin/sh\nsleep 120 &\necho $! > '${pidFile}'\nwait\n`, { mode: 0o755 });
    const started = Date.now();
    const result = await runFixedCommand({ ...base, file: script, args: [], env: {}, timeoutMs: 400 });
    expect(result.status).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(8000);
    const background = Number(fs.readFileSync(pidFile, "utf8"));
    await waitFor(() => isDeadOrZombie(background), "the group to be killed", 10_000);
  });

  it.skipIf(isWindows)("refuses to spawn a file whose identity is not the expected one", async () => {
    const dir = tempDir();
    const marker = path.join(dir.root, "RAN");
    const script = path.join(dir.root, "claude");
    fs.writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const result = await runFixedCommand({ ...base, file: script, args: [], env: {}, expectedIdentity: "1:2:3:4" });
    expect(result).toEqual({ status: "spawn_error", code: "EIDENTITY" });
    expect(fs.existsSync(marker)).toBe(false);
    const ok = await runFixedCommand({ ...base, file: script, args: [], env: {}, expectedIdentity: executableIdentityOf(script) });
    expect(ok.status).toBe("exited");
    expect(fs.existsSync(marker)).toBe(true);
  });

  it("reports a missing executable as spawn_error ENOENT", async () => {
    const result = await runFixedCommand({ ...base, file: path.join(tempDir().root, "nope"), args: [] });
    expect(result).toEqual({ status: "spawn_error", code: "ENOENT" });
  });

  it("calls the injected spawn with shell:false and returns spawn exceptions as spawn_error", async () => {
    const seen: { file: string; args: readonly string[]; shell: unknown }[] = [];
    const result = await runFixedCommand({ ...base, file: "/x/claude", args: ["--version"] }, (file, args, options) => {
      seen.push({ file, args, shell: options.shell });
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    expect(result).toEqual({ status: "spawn_error", code: "EACCES" });
    expect(seen).toEqual([{ file: "/x/claude", args: ["--version"], shell: false }]);
  });
});

describe.skipIf(isWindows)("the directory a probe runs in", () => {
  it("is a private (0700) directory of its own, removed afterwards, never the shared temp directory", async () => {
    const dir = tempDir();
    const recorded = path.join(dir.root, "cwd.txt");
    const script = path.join(dir.root, "claude");
    fs.writeFileSync(script, `#!/bin/sh\npwd -P > '${recorded}'\nstat -c %a . >> '${recorded}'\necho "2.1.332 (Claude Code)"\n`, { mode: 0o755 });
    const facts = await createClaudeCodeAdapter({ env: {} }).probe(script);
    expect(facts.execution).toBe("ok");
    const [cwd, mode] = fs.readFileSync(recorded, "utf8").trim().split("\n");
    expect(path.basename(cwd ?? "")).toMatch(/^agent-os-probe-/);
    expect(path.dirname(cwd ?? "")).toBe(fs.realpathSync(os.tmpdir()));
    expect(mode).toBe("700");
    expect(fs.existsSync(cwd ?? "")).toBe(false);
  });

  it("each probe gets a different directory", async () => {
    const dir = tempDir();
    const recorded = path.join(dir.root, "cwd.txt");
    const script = path.join(dir.root, "claude");
    fs.writeFileSync(script, `#!/bin/sh\npwd -P >> '${recorded}'\necho "2.1.332 (Claude Code)"\n`, { mode: 0o755 });
    const adapter = createClaudeCodeAdapter({ env: {} });
    await adapter.readVersion(script);
    await adapter.readVersion(script);
    const seen = fs.readFileSync(recorded, "utf8").trim().split("\n");
    expect(new Set(seen).size).toBe(2);
  });
});

