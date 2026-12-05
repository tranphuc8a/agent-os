import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionPortError } from "../../src/server/application/sessions/runtimePort.js";
import { createContainer } from "../../src/server/bootstrap/container.js";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { startHarness } from "./helpers/harness.js";
import {
  command,
  countRows,
  createAgent,
  createProject,
  errorCodeOf,
  expectSession,
  readSession,
  runCommand,
  seedRuntime,
  setupSessions,
  startSession,
  waitForLifecycle,
  type SessionEnv,
} from "./helpers/sessionsKit.js";
import { createTask, seedProject, setStatus } from "./helpers/tasksKit.js";

let env: SessionEnv;
let events: StoredEvent[];

beforeEach(async () => {
  env = await setupSessions();
  events = [];
  env.h.container.bus.subscribe((event) => {
    events.push(event);
  });
});

afterEach(async () => {
  await env.cleanup();
});

const start = (payload: Record<string, unknown>, commandId?: string) =>
  runCommand(env, "session.start", payload, commandId);

/** A refused start never reaches the runtime, never leaves a session or an agent snapshot behind. */
async function expectRefused(payload: Record<string, unknown>, code: string, status = 422) {
  const sessionsBefore = countRows(env, "sessions");
  const snapshotsBefore = countRows(env, "agent_snapshots");
  const res = await start(payload);
  expect(errorCodeOf(res.body)).toBe(code);
  expect(res.status).toBe(status);
  await env.h.container.sessions.supervisor.whenStarted();
  expect(env.fake.calls.start).toHaveLength(0);
  expect(countRows(env, "sessions")).toBe(sessionsBefore);
  expect(countRows(env, "agent_snapshots")).toBe(snapshotsBefore);
}

describe("session.start: accepted", () => {
  it("commits `creating`, then starts the runtime after commit and moves to running on the handle's evidence", async () => {
    env.fake.processIdentity = { pid: 4242, startedAt: "2026-01-01T00:00:00.000Z" };
    const res = await start({ runtimeId: env.runtimeId, projectId: env.projectId, initialPrompt: "Hello" });
    const created = expectSession(res.body);
    expect(res.status).toBe(200);
    expect(created.lifecycle).toBe("creating");
    expect(created).toMatchObject({ runtimeId: env.runtimeId, projectId: env.projectId });
    await env.h.container.sessions.supervisor.whenStarted();

    const running = await readSession(env, created.sessionId);
    expect(running.lifecycle).toBe("running");
    expect(running.evidence[0]).toMatchObject({ source: "fake.runtime", status: "verified" });

    expect(env.fake.calls.start).toHaveLength(1);
    const request = env.fake.requestOf(created.sessionId);
    expect(request.cwd).toBe(fs.realpathSync(env.workspace));
    // The adapter re-verifies the directory against this root right before it spawns; without it the check is void.
    expect(request.workspaceRoot).toBe(fs.realpathSync(env.workspace));
    expect(request.initialPrompt).toBe("Hello");
    expect(request.session).toMatchObject({ sessionId: created.sessionId, projectId: env.projectId });
    expect(request.agent).toBeUndefined();

    const types = events.filter((e) => e.entityId === created.sessionId).map((e) => e.eventType);
    expect(types).toEqual(["SessionCreated", "SessionLifecycleChanged"]);
  });

  it("keeps the native pid server-side: no API response, event or journal row carries a pid or the cwd", async () => {
    env.fake.processIdentity = { pid: 987654, startedAt: "2026-02-02T00:00:00.000Z" };
    const created = await startSession(env);
    const row = env.h.container.db
      .prepare("SELECT native_pid, pid_started_at, native_handle_id FROM sessions WHERE session_id = ?")
      .get(created.sessionId) as { native_pid: number; pid_started_at: string; native_handle_id: string };
    expect(row.native_pid).toBe(987654);
    expect(row.native_handle_id).toMatch(/^fake-/);

    const secrets = ["987654", row.pid_started_at, row.native_handle_id, fs.realpathSync(env.workspace), "nativePid", "native_pid"];
    const bodies = [
      JSON.stringify(created),
      JSON.stringify((await env.h.app.inject({ method: "GET", url: `/api/sessions/${created.sessionId}`, headers: { host: "127.0.0.1:4321", cookie: env.auth.cookie } })).json()),
      JSON.stringify((await env.h.app.inject({ method: "GET", url: "/api/sessions", headers: { host: "127.0.0.1:4321", cookie: env.auth.cookie } })).json()),
      JSON.stringify(events.filter((e) => e.entityType === "session")),
      JSON.stringify(env.h.container.journal.readAfter(0, 1000).filter((e) => e.entityType === "session")),
    ];
    for (const body of bodies) for (const secret of secrets) expect(body).not.toContain(secret);
  });

  it("is idempotent: replaying the commandId returns the same session and does not start twice", async () => {
    const commandId = randomUUID();
    const first = await start({ runtimeId: env.runtimeId, projectId: env.projectId }, commandId);
    await env.h.container.sessions.supervisor.whenStarted();
    const second = await start({ runtimeId: env.runtimeId, projectId: env.projectId }, commandId);
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    expect(expectSession(second.body).sessionId).toBe(expectSession(first.body).sessionId);
    await env.h.container.sessions.supervisor.whenStarted();
    expect(env.fake.calls.start).toHaveLength(1);
    expect(countRows(env, "sessions")).toBe(1);
  });

  it("reusing the commandId with different content is refused without starting anything", async () => {
    const commandId = randomUUID();
    await start({ runtimeId: env.runtimeId, projectId: env.projectId }, commandId);
    const other = await start({ runtimeId: env.runtimeId, projectId: env.projectId, initialPrompt: "different" }, commandId);
    expect(errorCodeOf(other.body)).toBe("COMMAND_ID_REUSED");
    await env.h.container.sessions.supervisor.whenStarted();
    expect(env.fake.calls.start).toHaveLength(1);
  });

  it("links an active agent: captures an immutable snapshot at start and hands its configuration to the runtime", async () => {
    const agent = await createAgent(env.h, env.auth, {
      runtimeId: env.runtimeId,
      name: "Starter",
      instructions: "Version one",
      lifecycle: "active",
    });
    const created = await startSession(env, { agentId: agent.agentId });
    expect(created.agentSnapshotId).toBeDefined();
    const snapshot = env.h.container.db
      .prepare("SELECT instructions, agent_id FROM agent_snapshots WHERE snapshot_id = ?")
      .get(created.agentSnapshotId) as { instructions: string; agent_id: string };
    expect(snapshot).toMatchObject({ instructions: "Version one", agent_id: agent.agentId });
    const request = env.fake.requestOf(created.sessionId);
    expect(request.agent).toMatchObject({ snapshotId: created.agentSnapshotId, name: "Starter", instructions: "Version one" });
    expect(request.session.agentId).toBe(agent.agentId);
    expect(created.agentId).toBe(agent.agentId);
  });

  it("links a task of the same project", async () => {
    const task = await createTask(env.h, env.auth, env.projectId, { title: "Do it" });
    const created = await startSession(env, { taskId: task.task.taskId });
    expect(created.taskId).toBe(task.task.taskId);
    expect(env.fake.requestOf(created.sessionId).session.taskId).toBe(task.task.taskId);
  });
});

describe("session.start: refusals (the runtime is never called)", () => {
  it("rejects fields that could smuggle a path or a command", async () => {
    for (const extra of [{ cwd: "/etc" }, { command: "sh" }, { workspacePath: "/" }]) {
      const res = await start({ runtimeId: env.runtimeId, projectId: env.projectId, ...extra });
      expect(res.status).toBe(400);
      expect(errorCodeOf(res.body)).toBe("VALIDATION_FAILED");
    }
    expect(env.fake.calls.start).toHaveLength(0);
  });

  it("unknown runtime -> RUNTIME_NOT_FOUND", async () => {
    await expectRefused({ runtimeId: randomUUID(), projectId: env.projectId }, "RUNTIME_NOT_FOUND", 404);
  });

  it("a runtime that is not ready -> SESSION_RUNTIME_NOT_READY", async () => {
    for (const lifecycle of ["unready", "unknown", "registered", "authentication_required", "disabled"] as const) {
      const runtimeId = seedRuntime(env.h, { lifecycle });
      await expectRefused({ runtimeId, projectId: env.projectId }, "SESSION_RUNTIME_NOT_READY");
    }
  });

  it("start capability unknown -> SESSION_START_CAPABILITY_UNKNOWN; unsupported -> ..._UNSUPPORTED", async () => {
    const unknown = seedRuntime(env.h, { capabilities: { start: "unknown" } });
    await expectRefused({ runtimeId: unknown, projectId: env.projectId }, "SESSION_START_CAPABILITY_UNKNOWN");
    const unsupported = seedRuntime(env.h, { capabilities: { start: "unsupported" } });
    await expectRefused({ runtimeId: unsupported, projectId: env.projectId }, "SESSION_START_CAPABILITY_UNSUPPORTED");
  });

  it("output or stop capability that is not verified also blocks the start", async () => {
    const noOutput = seedRuntime(env.h, { capabilities: { output: "unsupported" } });
    await expectRefused({ runtimeId: noOutput, projectId: env.projectId }, "SESSION_START_CAPABILITY_UNSUPPORTED");
    const noStop = seedRuntime(env.h, { capabilities: { stop: "unknown" } });
    await expectRefused({ runtimeId: noStop, projectId: env.projectId }, "SESSION_START_CAPABILITY_UNKNOWN");
  });

  it("no project -> SESSION_PROJECT_REQUIRED", async () => {
    await expectRefused({ runtimeId: env.runtimeId }, "SESSION_PROJECT_REQUIRED");
  });

  it("a run link cannot be claimed from the browser -> SESSION_LINK_INVALID", async () => {
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, runId: randomUUID() }, "SESSION_LINK_INVALID");
  });

  it("agent: missing, not active, or configured for another runtime -> SESSION_LINK_INVALID (no snapshot taken)", async () => {
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, agentId: randomUUID() }, "SESSION_LINK_INVALID");
    const draft = await createAgent(env.h, env.auth, { runtimeId: env.runtimeId, name: "Draft one", lifecycle: "draft" });
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, agentId: draft.agentId }, "SESSION_LINK_INVALID");
    const other = await createAgent(env.h, env.auth, { runtimeId: "some-other-runtime", name: "Elsewhere", lifecycle: "active" });
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, agentId: other.agentId }, "SESSION_LINK_INVALID");
    const doomed = await createAgent(env.h, env.auth, { runtimeId: env.runtimeId, name: "Doomed", lifecycle: "active" });
    expect((await command(env.h, env.auth, "agent.delete", { agentId: doomed.agentId, confirm: true })).status).toBe(200);
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, agentId: doomed.agentId }, "SESSION_LINK_INVALID");
  });

  it("project: missing or archived -> SESSION_LINK_INVALID", async () => {
    await expectRefused({ runtimeId: env.runtimeId, projectId: randomUUID() }, "SESSION_LINK_INVALID");
    const archivedId = await createProject(env.h, env.auth, env.workspace);
    expect((await command(env.h, env.auth, "project.archive", { projectId: archivedId })).status).toBe(200);
    await expectRefused({ runtimeId: env.runtimeId, projectId: archivedId }, "SESSION_LINK_INVALID");
  });

  it("workspace guard: a project without a granted workspace -> SESSION_WORKSPACE_BLOCKED", async () => {
    const ungranted = seedProject(env.h, "active");
    await expectRefused({ runtimeId: env.runtimeId, projectId: ungranted }, "SESSION_WORKSPACE_BLOCKED");
  });

  it("workspace guard: a workspace that disappeared -> SESSION_WORKSPACE_BLOCKED", async () => {
    fs.rmSync(env.workspace, { recursive: true });
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId }, "SESSION_WORKSPACE_BLOCKED");
  });

  it("task: missing, of another project, or terminal -> SESSION_LINK_INVALID", async () => {
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, taskId: randomUUID() }, "SESSION_LINK_INVALID");
    const otherProject = await createProject(env.h, env.auth, env.workspace);
    const foreign = await createTask(env.h, env.auth, otherProject, { title: "Elsewhere" });
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, taskId: foreign.task.taskId }, "SESSION_LINK_INVALID");
    const own = await createTask(env.h, env.auth, env.projectId, { title: "Cancelled soon" });
    expect((await setStatus(env.h, env.auth, own.task.taskId, "cancelled")).status).toBe(200);
    await expectRefused({ runtimeId: env.runtimeId, projectId: env.projectId, taskId: own.task.taskId }, "SESSION_LINK_INVALID");
  });
});

describe("session.start: the runtime fails to start", () => {
  it("a rejected start -> failed with the port's stable code, no handle, no leaked message", async () => {
    env.fake.startMode = "reject";
    env.fake.rejectWith = new SessionPortError("SESSION_START_FAILED", "internal detail /home/secret/path");
    const created = await startSession(env);
    const failed = await readSession(env, created.sessionId);
    expect(failed).toMatchObject({ lifecycle: "failed", failureCode: "SESSION_START_FAILED" });
    const row = env.h.container.db.prepare("SELECT native_handle_id FROM sessions WHERE session_id = ?").get(created.sessionId) as { native_handle_id: string | null };
    expect(row.native_handle_id).toBeNull();
    expect(JSON.stringify(failed)).not.toContain("secret");
    expect(env.fake.aliveSessionIds()).toEqual([]);
  });

  it("a non-port error becomes SESSION_START_FAILED and its message is not stored or published", async () => {
    env.fake.startMode = "reject";
    env.fake.rejectWith = new Error("EACCES: /home/user/.secret at Object.<anonymous> (stack)");
    const created = await startSession(env);
    const failed = await readSession(env, created.sessionId);
    expect(failed.failureCode).toBe("SESSION_START_FAILED");
    const everything = JSON.stringify([events, env.h.container.journal.readAfter(0, 1000), failed]);
    expect(everything).not.toContain("EACCES");
    expect(everything).not.toContain(".secret");
  });

  it("a port that names its own stable code keeps it", async () => {
    env.fake.startMode = "reject";
    env.fake.rejectWith = new SessionPortError("SESSION_RUNTIME_NOT_READY", "login needed");
    const created = await startSession(env);
    expect((await readSession(env, created.sessionId)).failureCode).toBe("SESSION_RUNTIME_NOT_READY");
  });

  it("a handle without verified evidence is not trusted: the session fails and the stray process is stopped", async () => {
    env.fake.startMode = "unverified_handle";
    const created = await startSession(env);
    expect(await readSession(env, created.sessionId)).toMatchObject({ lifecycle: "failed", failureCode: "SESSION_START_FAILED" });
    expect(env.fake.calls.stop).toHaveLength(1);
    expect(env.fake.calls.stop[0]?.reason).toBe("runtime_error");
    expect(env.fake.aliveSessionIds()).toEqual([]);
  });

  it("a handle that belongs to another session is refused", async () => {
    env.fake.startMode = "wrong_session";
    const created = await startSession(env);
    expect((await readSession(env, created.sessionId)).lifecycle).toBe("failed");
  });

  it("while the runtime is still starting the session stays `creating` and cannot be stopped or continued", async () => {
    const release = env.fake.holdStart();
    const res = await start({ runtimeId: env.runtimeId, projectId: env.projectId });
    const created = expectSession(res.body);
    expect((await readSession(env, created.sessionId)).lifecycle).toBe("creating");
    expect(errorCodeOf((await runCommand(env, "session.stop", { sessionId: created.sessionId })).body)).toBe("SESSION_NOT_LIVE");
    expect(errorCodeOf((await runCommand(env, "session.continue", { sessionId: created.sessionId, message: "hi" })).body)).toBe("SESSION_INVALID_TRANSITION");
    release();
    await env.h.container.sessions.supervisor.whenStarted();
    expect((await readSession(env, created.sessionId)).lifecycle).toBe("running");
  });
});

describe("default container (real per-kind port)", () => {
  it("a ready-looking runtime whose executable does not exist fails the session with SESSION_RUNTIME_NOT_READY and spawns nothing", async () => {
    const h = await startHarness();
    try {
      const auth = await h.login();
      const runtimeId = seedRuntime(h);
      const dir = fs.mkdtempSync(`${env.dir.root}/default-`);
      const projectId = await createProject(h, auth, dir);
      const res = await command(h, auth, "session.start", { runtimeId, projectId });
      const created = expectSession(res.body);
      await h.container.sessions.supervisor.whenStarted();
      const failed = await waitForLifecycle({ h, auth }, created.sessionId, "failed");
      expect(failed.failureCode).toBe("SESSION_RUNTIME_NOT_READY");
      expect(h.container.sessions.supervisor.liveCount()).toBe(0);
    } finally {
      await h.close();
    }
  });

  it("the unavailable port itself never starts or fakes a handle", async () => {
    const container = createContainer({ host: "127.0.0.1", port: 1, dataDir: "unused", dbPath: ":memory:" });
    try {
      const { port } = container.sessions;
      await expect(
        port.start({ session: { sessionId: randomUUID(), runtimeId: "r", correlationId: randomUUID() }, cwd: "/x" }),
      ).rejects.toMatchObject({ code: "SESSION_RUNTIME_NOT_READY" });
    } finally {
      container.close();
    }
  });
});

describe("waitForLifecycle helper sanity", () => {
  it("sees running after start", async () => {
    const created = await startSession(env);
    expect((await waitForLifecycle(env, created.sessionId, "running")).lifecycle).toBe("running");
  });
});
