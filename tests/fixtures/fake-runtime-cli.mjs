// Test double for a runtime CLI. Behaviour is chosen with --mode=<name> (never by product code).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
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

const emit = (text) => process.stdout.write(`${text}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keepAlive = () => setInterval(() => undefined, 1000);
const ignoreSigterm = () => process.on("SIGTERM", () => undefined);
const fixture = (name) => readFileSync(path.join(here, name), "utf8").split("\n").filter(Boolean);

function spawnStubbornChild() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--mode=stubborn-leaf"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    child.stdout.once("data", () => {
      child.stdout.destroy();
      resolve(child.pid);
    });
  });
}

switch (mode) {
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
