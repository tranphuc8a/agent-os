import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eventually, isGone, makeFakeClaude, type FakeClaude } from "../helpers/claudeKit.js";
import { isWindows, makeTempDir, type TempDir } from "../helpers/fsKit.js";
import { startHarness, type Harness } from "./helpers/harness.js";
import {
  createProject,
  expectSession,
  readOutput,
  readSession,
  runCommand,
  seedRuntime,
  waitForLifecycle,
  type SessionEnv,
} from "./helpers/sessionsKit.js";

let dir: TempDir;
let h: Harness;
let env: Pick<SessionEnv, "h" | "auth">;
let projectId: string;
let closed: boolean;

beforeEach(async () => {
  dir = makeTempDir("agent-os-sess-claude-");
  const workspace = path.join(fs.realpathSync(dir.root), "ws");
  fs.mkdirSync(workspace);
  h = await startHarness({ sessions: { supervisor: { flushIntervalMs: 5 } } });
  closed = false;
  const auth = await h.login();
  env = { h, auth };
  projectId = await createProject(h, auth, workspace);
});

afterEach(async () => {
  if (!closed) await h.close();
  dir.cleanup();
});

const texts = async (sessionId: string) => (await readOutput(env, sessionId)).lines.map((line) => line.text);

async function startWith(fake: FakeClaude, extra: Record<string, unknown> = {}) {
  const runtimeId = seedRuntime(h, { executablePath: fake.file });
  const res = await runCommand(env, "session.start", { runtimeId, projectId, ...extra });
  return { runtimeId, res };
}

describe.skipIf(isWindows)("sessions through the real Claude Code port (fake CLI)", () => {
  it("start with a prompt -> waiting, continue -> second turn, stop -> stopped with the process tree gone", async () => {
    const fake = makeFakeClaude(dir.root);
    const { res } = await startWith(fake, { initialPrompt: "first prompt" });
    const created = expectSession(res.body);
    await waitForLifecycle(env, created.sessionId, "waiting");
    expect(await texts(created.sessionId)).toContain("OK #1: first prompt");

    const cont = await runCommand(env, "session.continue", { sessionId: created.sessionId, message: "second prompt" });
    expect(cont.status).toBe(200);
    await waitForOutputText(created.sessionId, "OK #2: second prompt");
    await waitForLifecycle(env, created.sessionId, "waiting");

    const stopped = await runCommand(env, "session.stop", { sessionId: created.sessionId });
    expect(stopped.status).toBe(200);
    expect(expectSession(stopped.body).lifecycle).toBe("stopped");
    expect(isGone(fake.pid())).toBe(true);
    const final = await readSession(env, created.sessionId);
    expect(final.lifecycle).toBe("stopped");
    expect(JSON.stringify(final)).not.toContain(String(fake.pid()));
    expect(JSON.stringify(final)).not.toContain(dir.root);
  });

  it("a session started without a prompt becomes waiting on its own", async () => {
    const fake = makeFakeClaude(dir.root);
    const { res } = await startWith(fake);
    const created = expectSession(res.body);
    await waitForLifecycle(env, created.sessionId, "waiting");
    const stopped = await runCommand(env, "session.stop", { sessionId: created.sessionId });
    expect(expectSession(stopped.body).lifecycle).toBe("stopped");
  });

  it("an authentication failure ends the session as failed with a stable code and no process left", async () => {
    const fake = makeFakeClaude(dir.root, { scenario: "auth-failed" });
    const { res } = await startWith(fake, { initialPrompt: "hi" });
    const created = expectSession(res.body);
    const failed = await waitForLifecycle(env, created.sessionId, "failed");
    expect(failed.failureCode).toBe("RUNTIME_AUTHENTICATION_FAILED");
    await eventually(() => isGone(fake.pid()), "process gone");
  });

  it("a crash mid-turn ends the session as failed with process_crashed", async () => {
    const fake = makeFakeClaude(dir.root, { scenario: "crash-on-second" });
    const { res } = await startWith(fake, { initialPrompt: "one" });
    const created = expectSession(res.body);
    await waitForLifecycle(env, created.sessionId, "waiting");
    await runCommand(env, "session.continue", { sessionId: created.sessionId, message: "two" });
    const failed = await waitForLifecycle(env, created.sessionId, "failed");
    expect(failed.failureCode).toBe("RUNTIME_PROCESS_CRASHED");
  });

  it("a registered executable that is no longer valid fails the start with RUNTIME_NOT_READY and runs nothing", async () => {
    const fake = makeFakeClaude(dir.root);
    const runtimeId = seedRuntime(h, { executablePath: fake.file });
    fs.rmSync(fake.file);
    const res = await runCommand(env, "session.start", { runtimeId, projectId });
    const created = expectSession(res.body);
    const failed = await waitForLifecycle(env, created.sessionId, "failed");
    expect(failed.failureCode).toBe("SESSION_RUNTIME_NOT_READY");
    expect(fs.existsSync(fake.recordPath)).toBe(false);
  });

  it("a runtime whose executable changed since it was pinned fails the start with RUNTIME_NOT_READY and runs nothing", async () => {
    const fake = makeFakeClaude(dir.root);
    const runtimeId = seedRuntime(h, { executablePath: fake.file });
    fs.appendFileSync(fake.file, "# replaced after the pin\n");
    const created = expectSession((await runCommand(env, "session.start", { runtimeId, projectId })).body);
    const failed = await waitForLifecycle(env, created.sessionId, "failed");
    expect(failed.failureCode).toBe("SESSION_RUNTIME_NOT_READY");
    expect(fs.existsSync(fake.recordPath)).toBe(false);
  });

  it("a runtime row that was never pinned (written before the pin existed) fails the start until it is probed", async () => {
    const fake = makeFakeClaude(dir.root);
    const runtimeId = seedRuntime(h, { executablePath: fake.file });
    h.container.db.prepare("UPDATE runtimes SET executable_identity = NULL WHERE runtime_id = ?").run(runtimeId);
    const created = expectSession((await runCommand(env, "session.start", { runtimeId, projectId })).body);
    const failed = await waitForLifecycle(env, created.sessionId, "failed");
    expect(failed.failureCode).toBe("SESSION_RUNTIME_NOT_READY");
    expect(fs.existsSync(fake.recordPath)).toBe(false);
  });

  it("Gemini and Antigravity have no driver: the session fails with RUNTIME_NOT_READY and nothing is spawned", async () => {
    for (const kind of ["gemini-cli", "antigravity-cli"] as const) {
      const fake = makeFakeClaude(dir.root);
      const runtimeId = seedRuntime(h, { executablePath: fake.file, kind });
      const res = await runCommand(env, "session.start", { runtimeId, projectId });
      const created = expectSession(res.body);
      const failed = await waitForLifecycle(env, created.sessionId, "failed");
      expect(failed.failureCode).toBe("SESSION_RUNTIME_NOT_READY");
      expect(fs.existsSync(fake.recordPath)).toBe(false);
    }
  });

  it("the fifth concurrent Claude session is refused with a clear start failure", async () => {
    const fake = makeFakeClaude(dir.root);
    const runtimeId = seedRuntime(h, { executablePath: fake.file });
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const res = await runCommand(env, "session.start", { runtimeId, projectId });
      ids.push(expectSession(res.body).sessionId);
    }
    for (const id of ids) await waitForLifecycle(env, id, "waiting");
    const fifth = expectSession((await runCommand(env, "session.start", { runtimeId, projectId })).body);
    const failed = await waitForLifecycle(env, fifth.sessionId, "failed");
    expect(failed.failureCode).toBe("SESSION_START_FAILED");
    for (const id of ids) await runCommand(env, "session.stop", { sessionId: id });
  });

  it("closing the backend with live sessions leaves no process behind", async () => {
    const first = makeFakeClaude(dir.root);
    const second = makeFakeClaude(dir.root, { scenario: "ignore-term" });
    const a = expectSession((await startWith(first, { initialPrompt: "a" })).res.body);
    const b = expectSession((await startWith(second, { initialPrompt: "b" })).res.body);
    await waitForLifecycle(env, a.sessionId, "waiting");
    await waitForLifecycle(env, b.sessionId, "waiting");
    const pids = [first.pid(), second.pid()];
    await h.close();
    closed = true;
    for (const pid of pids) expect(isGone(pid)).toBe(true);
  });
});

async function waitForOutputText(sessionId: string, text: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    if ((await texts(sessionId)).includes(text)) return;
    if (Date.now() > deadline) throw new Error(`output never contained ${text}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
