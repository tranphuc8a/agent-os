// Test double for a runtime CLI. Behaviour is chosen with --mode=<name> (never by product code).
import { spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const options = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);
const mode = options.get("mode") ?? "stream";
const numberOption = (name, fallback) => Number(options.get(name) ?? fallback);

setTimeout(() => process.exit(99), 120_000).unref();

/** Written whole or not at all: a test that sees the file must be able to read it (no half-written record). */
function writeAtomic(file, text) {
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, text);
  renameSync(partial, file);
}

const emit = (text) => process.stdout.write(`${text}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keepAlive = () => setInterval(() => undefined, 1000);
const ignoreSigterm = () => process.on("SIGTERM", () => undefined);
const fixture = (name) => readFileSync(path.join(here, name), "utf8").split("\n").filter(Boolean);

// `detached: true` makes the child its own session and process group (setsid): it escapes a group kill.
function spawnStubbornChild(detached = false) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--mode=stubborn-leaf"], {
      stdio: ["ignore", "pipe", "ignore"],
      detached,
    });
    child.stdout.once("data", () => {
      child.stdout.destroy();
      resolve(child.pid);
    });
  });
}

// The leaf is started by an intermediate process that exits right away: the leaf is left with another parent
// (init or a subreaper), its own session and its own group, and is no child of this process any more.
function spawnReparentedChild() {
  return new Promise((resolve) => {
    const leaf = [fileURLToPath(import.meta.url), "--mode=stubborn-leaf"];
    const script = [
      'const { spawn } = require("node:child_process");',
      `const c = spawn(process.execPath, ${JSON.stringify(leaf)}, { stdio: ["ignore", "pipe", "ignore"], detached: true });`,
      'c.stdout.once("data", () => { process.stdout.write(String(c.pid)); c.stdout.destroy(); c.unref(); process.exit(0); });',
    ].join("\n");
    const middle = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    middle.stdout.on("data", (chunk) => {
      out += chunk;
    });
    middle.on("close", () => resolve(Number(out)));
  });
}

const FAKE_SESSION_ID = "3f2b8c1e-5a47-4d0e-9b61-2c7e4a9d1f10";
const fakeInit = () => ({
  type: "system",
  subtype: "init",
  cwd: process.cwd(),
  session_id: FAKE_SESSION_ID,
  tools: [],
  mcp_servers: [],
  model: "claude-haiku-4-5",
  permissionMode: "dontAsk",
  claude_code_version: "2.1.332",
  uuid: "cccccccc-0000-4000-8000-000000000001",
});
const fakeAssistant = (text) => ({
  type: "assistant",
  message: { id: "msg_f", model: "claude-haiku-4-5", role: "assistant", content: [{ type: "text", text }] },
  session_id: FAKE_SESSION_ID,
});
const fakeResult = (extra = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  terminal_reason: "completed",
  num_turns: 1,
  duration_ms: 5,
  total_cost_usd: Number(options.get("cost") ?? 0.0012),
  usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  modelUsage: {},
  session_id: FAKE_SESSION_ID,
  ...extra,
});
const emitJson = (value) => emit(JSON.stringify(value));

// Mimics `claude -p --input-format stream-json --output-format stream-json`: it says nothing until the
// first user message arrives (real behaviour, spike), then init + assistant text + result per turn.
async function runClaudeSession() {
  const scenario = options.get("scenario") ?? "ok";
  const record = options.get("record");
  if (record) {
    writeAtomic(
      record,
      JSON.stringify({
        args: process.argv.slice(2),
        envNames: Object.keys(process.env).sort(),
        cwd: process.cwd(),
        pid: process.pid,
        ppid: process.ppid,
      }),
    );
  }
  if (scenario === "ignore-term") ignoreSigterm();
  if (scenario === "escaped-child") {
    const childPid = await spawnStubbornChild(true);
    const childRecord = options.get("child-record");
    if (childRecord) writeAtomic(childRecord, String(childPid));
  }
  if (scenario === "reparented-child" || scenario === "reparented-child-exit") {
    const childPid = await spawnReparentedChild();
    const childRecord = options.get("child-record");
    if (childRecord) writeAtomic(childRecord, String(childPid));
  }
  if (scenario === "stderr-noise") process.stderr.write("fake stderr line\n");
  keepAlive();
  let turns = 0;
  let pending = "";
  let queue = Promise.resolve();
  const onMessage = async (content) => {
    turns += 1;
    if (scenario === "no-init") return;
    if (scenario === "exit-before-init") process.exit(3);
    if (turns === 1) {
      if (scenario === "hooks-first") {
        emitJson({ type: "system", subtype: "hook_started", hook_name: "SessionStart:startup", hook_event: "SessionStart" });
        emitJson({ type: "system", subtype: "hook_response", output: "SECRET-HOOK-OUTPUT", outcome: "success" });
      }
      await sleep(numberOption("init-delay", 0));
      emitJson(fakeInit());
    }
    switch (scenario) {
      case "crash-on-message":
        process.kill(process.pid, "SIGKILL");
        return;
      case "crash-on-second":
        if (turns === 2) {
          process.kill(process.pid, "SIGKILL");
          return;
        }
        break;
      case "auth-failed":
        emitJson({
          ...fakeAssistant("Not logged in"),
          error: "authentication_failed",
          is_api_error_message: true,
        });
        emitJson(fakeResult({ is_error: true, terminal_reason: "api_error", total_cost_usd: 0 }));
        process.exit(1);
        return;
      case "result-error":
        emitJson(fakeResult({ is_error: true, terminal_reason: "api_error" }));
        return;
      case "budget-exceeded":
        emitJson(fakeResult({ subtype: "error_max_budget_usd", is_error: true, terminal_reason: "budget" }));
        return;
      case "flood-deep": {
        const deep = `${"[".repeat(100_000)}${"]".repeat(100_000)}\n`;
        for (let line = 0; line < numberOption("flood-lines", 40); line += 1) {
          if (!process.stdout.write(deep)) await new Promise((resolve) => process.stdout.once("drain", resolve));
        }
        break;
      }
      case "silent-turn":
        emitJson(fakeResult());
        return;
      case "no-result":
        emitJson(fakeAssistant(`${options.get("reply") ?? "OK"} #${turns}`));
        return;
      default:
        break;
    }
    emitJson(fakeAssistant(`${options.get("reply") ?? "OK"} #${turns}: ${content}`));
    emitJson(fakeResult());
    if (scenario === "exit-after-result" || scenario === "reparented-child-exit") setTimeout(() => process.exit(0), 30);
  };
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    pending += chunk;
    let index;
    while ((index = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      const content = JSON.parse(line)?.message?.content ?? "";
      queue = queue.then(() => onMessage(content));
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

switch (mode) {
  case "claude-session":
    await runClaudeSession();
    break;
  case "stream":
    for (const line of fixture("claude-stream-success.ndjson")) emit(line);
    break;
  case "auth-failed":
    for (const line of fixture("claude-stream-auth-failed.ndjson")) emit(line);
    process.exitCode = 1;
    break;
  case "echo-stdin": {
    emit(JSON.stringify({ type: "fake", event: "ready", pid: process.pid }));
    let pending = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      pending += chunk;
      let index;
      while ((index = pending.indexOf("\n")) !== -1) {
        emit(JSON.stringify({ type: "fake", event: "echo", line: pending.slice(0, index) }));
        pending = pending.slice(index + 1);
      }
    });
    process.stdin.on("end", () => emit(JSON.stringify({ type: "fake", event: "stdin_closed" })));
    break;
  }
  case "huge-line": {
    const bytes = numberOption("bytes", 3 * 1024 * 1024);
    process.stdout.write("x".repeat(bytes) + "\n");
    emit("after-huge");
    break;
  }
  case "no-trailing-newline":
    process.stdout.write("first\nsecond-without-newline");
    break;
  case "utf8-split": {
    const bytes = Buffer.from("xin chào — 日本語 ✓\n", "utf8");
    for (let index = 0; index < bytes.length; index += 1) {
      process.stdout.write(bytes.subarray(index, index + 1));
      await sleep(2);
    }
    break;
  }
  case "flood": {
    const lines = numberOption("lines", 40000);
    const payload = "y".repeat(numberOption("width", 1000));
    for (let index = 0; index < lines; index += 1) {
      if (!process.stdout.write(`${index} ${payload}\n`)) {
        await new Promise((resolve) => process.stdout.once("drain", resolve));
      }
    }
    emit("flood-done");
    break;
  }
  case "env":
    emit(JSON.stringify({ type: "fake", event: "env", names: Object.keys(process.env).sort() }));
    break;
  case "stderr-lines":
    process.stderr.write("warn one\nwarn two\n");
    emit("out");
    break;
  case "crash":
    process.stdout.write("partial-before-crash");
    await sleep(20);
    process.kill(process.pid, "SIGKILL");
    break;
  case "exit-code":
    emit("bye");
    process.exitCode = numberOption("code", 3);
    break;
  case "hang":
    emit(JSON.stringify({ type: "fake", event: "ready", pid: process.pid }));
    keepAlive();
    break;
  case "ignore-term":
    ignoreSigterm();
    emit(JSON.stringify({ type: "fake", event: "ready", pid: process.pid }));
    keepAlive();
    break;
  case "stubborn-tree":
    ignoreSigterm();
    emit(JSON.stringify({ type: "fake", event: "ready", pid: process.pid, grandchild: await spawnStubbornChild() }));
    keepAlive();
    break;
  case "mortal-leader-stubborn-child":
    emit(JSON.stringify({ type: "fake", event: "ready", pid: process.pid, grandchild: await spawnStubbornChild() }));
    keepAlive();
    break;
  case "orphaning-leader":
    emit(JSON.stringify({ type: "fake", event: "ready", pid: process.pid, grandchild: await spawnStubbornChild() }));
    setTimeout(() => process.exit(0), 50);
    break;
  case "stubborn-leaf":
    ignoreSigterm();
    emit("leaf-ready");
    keepAlive();
    break;
  default:
    process.stderr.write(`unknown mode ${mode}\n`);
    process.exitCode = 2;
}
