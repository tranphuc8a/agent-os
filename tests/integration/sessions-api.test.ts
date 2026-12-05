import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSessionRuntime } from "../../src/server/infrastructure/runtime-adapters/fakeSessionRuntime.js";
import { listHistory } from "../../src/server/infrastructure/sqlite/sessionRepository.js";
import { createDefaultCommandRegistry } from "../../src/server/application/systemCommands.js";
import { envelope } from "./helpers/agentsKit.js";
import { HOST_HEADER, startHarness } from "./helpers/harness.js";
import {
  createProject,
  errorCodeOf,
  get,
  persistentPaths,
  readSession,
  runCommand,
  sessionListResult,
  setupSessions,
  startSession,
  waitForLifecycle,
  type SessionEnv,
} from "./helpers/sessionsKit.js";
import { createTask } from "./helpers/tasksKit.js";

let env: SessionEnv;

beforeEach(async () => {
  env = await setupSessions();
});

afterEach(async () => {
  await env.cleanup();
});

async function list(query = "") {
  const res = await get(env.h, env.auth, `/api/sessions${query}`);
  const parsed = sessionListResult.parse(res.body);
  if (!parsed.ok) throw new Error(`list failed: ${parsed.error.code}`);
  return parsed.data;
}

describe("session reads: access control and validation", () => {
  it("every read needs the local session", async () => {
    const created = await startSession(env);
    for (const url of ["/api/sessions", `/api/sessions/${created.sessionId}`, `/api/sessions/${created.sessionId}/output`]) {
      const res = await get(env.h, null, url);
      expect(res.status).toBe(401);
    }
    const noAuth = await env.h.post(null, "session.start", envelope({ runtimeId: env.runtimeId, projectId: env.projectId }));
    expect(noAuth.statusCode).toBe(401);
    expect(env.fake.calls.start).toHaveLength(1);
  });

  it("start without the CSRF token is refused and never reaches the runtime", async () => {
    const res = await env.h.app.inject({
      method: "POST",
      url: "/api/commands/session.start",
      headers: { host: HOST_HEADER, "content-type": "application/json", cookie: env.auth.cookie },
      payload: JSON.stringify(envelope({ runtimeId: env.runtimeId, projectId: env.projectId })),
    });
    expect(res.statusCode).toBe(403);
    expect(env.fake.calls.start).toHaveLength(0);
  });

  it("malformed ids and queries are VALIDATION_FAILED; unknown ids are SESSION_NOT_FOUND", async () => {
    const created = await startSession(env);
    const bad = [
      "/api/sessions/not-a-uuid",
      "/api/sessions/not-a-uuid/output",
      `/api/sessions/${created.sessionId}/output?limit=501`,
      `/api/sessions/${created.sessionId}/output?limit=0`,
      `/api/sessions/${created.sessionId}/output?after=abc`,
      `/api/sessions/${created.sessionId}/output?after=-1`,
      `/api/sessions/${created.sessionId}/output?path=/etc/passwd`,
      "/api/sessions?limit=201",
      "/api/sessions?lifecycle=disconnected",
      "/api/sessions?projectId=nope",
      "/api/sessions?file=/etc/passwd",
    ];
    for (const url of bad) {
      const res = await get(env.h, env.auth, url);
      expect(res.status, url).toBe(400);
      expect(errorCodeOf(res.body), url).toBe("VALIDATION_FAILED");
    }
    for (const url of [`/api/sessions/${randomUUID()}`, `/api/sessions/${randomUUID()}/output`]) {
      const res = await get(env.h, env.auth, url);
      expect(res.status).toBe(404);
      expect(errorCodeOf(res.body)).toBe("SESSION_NOT_FOUND");
    }
  });

  it("a path-like session id cannot reach anything else", async () => {
    const res = await get(env.h, env.auth, "/api/sessions/..%2F..%2Fetc%2Fpasswd/output");
    expect([400, 404]).toContain(res.status);
  });

  it("error bodies never carry a stack, a pid or an absolute path", async () => {
    const responses = [
      await get(env.h, env.auth, "/api/sessions/not-a-uuid"),
      await get(env.h, env.auth, `/api/sessions/${randomUUID()}`),
      await runCommand(env, "session.stop", { sessionId: randomUUID() }),
      await runCommand(env, "session.start", { runtimeId: env.runtimeId }),
      await runCommand(env, "session.start", { runtimeId: env.runtimeId, projectId: randomUUID() }),
    ];
    for (const res of responses) {
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/stack|\n\s+at |node_modules|\/tmp\//);
    }
  });

  it("only the five session commands are allow-listed; session.get and friends do not exist", async () => {
    const names = env.h.container.sessions.commandDeps === undefined ? [] : createDefaultCommandRegistry({ sessions: env.h.container.sessions.commandDeps }).names();
    expect(names.filter((n) => n.startsWith("session.")).sort()).toEqual([
      "session.archive",
      "session.continue",
      "session.rename",
      "session.start",
      "session.stop",
    ]);
    const res = await runCommand(env, "session.get", { sessionId: randomUUID() });
    expect(res.status).toBe(404);
    expect(errorCodeOf(res.body)).toBe("UNKNOWN_OPERATION");
  });
});

describe("GET /api/sessions", () => {
  it("lists newest first with a stable cursor, even while new sessions arrive", async () => {
    const s1 = await startSession(env);
    const s2 = await startSession(env);
    const s3 = await startSession(env);
    const page1 = await list("?limit=2");
    expect(page1.sessions.map((s) => s.sessionId)).toEqual([s3.sessionId, s2.sessionId]);
    expect(page1.nextCursor).toBeDefined();
    const s4 = await startSession(env);
    const page2 = await list(`?limit=2&cursor=${page1.nextCursor ?? ""}`);
    expect(page2.sessions.map((s) => s.sessionId)).toEqual([s1.sessionId]);
    expect(page2.nextCursor).toBeUndefined();
    expect((await list()).sessions.map((s) => s.sessionId)).toEqual([s4.sessionId, s3.sessionId, s2.sessionId, s1.sessionId]);
  });

  it("filters by project, task and lifecycle", async () => {
    const otherProject = await createProject(env.h, env.auth, env.workspace);
    const task = await createTask(env.h, env.auth, env.projectId, { title: "Linked" });
    const plain = await startSession(env);
    const linked = await startSession(env, { taskId: task.task.taskId });
    const foreign = await startSession(env, { projectId: otherProject });
    env.fake.state(plain.sessionId, "waiting");
    await waitForLifecycle(env, plain.sessionId, "waiting");

    const ids = async (query: string) => (await list(query)).sessions.map((s) => s.sessionId).sort();
    expect(await ids(`?projectId=${env.projectId}`)).toEqual([plain.sessionId, linked.sessionId].sort());
    expect(await ids(`?projectId=${otherProject}`)).toEqual([foreign.sessionId]);
    expect(await ids(`?taskId=${task.task.taskId}`)).toEqual([linked.sessionId]);
    expect(await ids("?lifecycle=waiting")).toEqual([plain.sessionId]);
    expect(await ids(`?projectId=${env.projectId}&lifecycle=running`)).toEqual([linked.sessionId]);
    expect(await ids(`?taskId=${randomUUID()}`)).toEqual([]);
  });

  it("the session DTO carries links, activity and the evidence behind its state", async () => {
    const task = await createTask(env.h, env.auth, env.projectId, { title: "Linked" });
    const created = await startSession(env, { taskId: task.task.taskId });
    env.fake.stdout(created.sessionId, "hello");
    await vi.waitFor(async () => {
      expect((await readSession(env, created.sessionId)).outputCursor).toBe("1");
    });
    const session = await readSession(env, created.sessionId);
    expect(session).toMatchObject({
      sessionId: created.sessionId,
      lifecycle: "running",
      runtimeId: env.runtimeId,
      projectId: env.projectId,
      taskId: task.task.taskId,
    });
    expect(session.evidence.length).toBeGreaterThan(0);
    expect(Object.keys(session)).not.toContain("nativePid");
  });
});

describe("append-only storage", () => {
  it("session_output and session_state_history reject UPDATE, DELETE and INSERT OR REPLACE", async () => {
    const { sessionId } = await startSession(env);
    env.fake.stdout(sessionId, "x");
    await vi.waitFor(async () => {
      expect((await readSession(env, sessionId)).outputCursor).toBe("1");
    });
    const { db } = env.h.container;
    const statements = [
      "UPDATE session_output SET text = 'tampered'",
      "DELETE FROM session_output",
      "INSERT OR REPLACE INTO session_output SELECT session_id, sequence, event_id, output_type, 'tampered', occurred_at, truncated FROM session_output",
      "UPDATE session_state_history SET to_lifecycle = 'stopped'",
      "DELETE FROM session_state_history",
      "INSERT OR REPLACE INTO session_state_history SELECT * FROM session_state_history",
      "DELETE FROM sessions",
    ];
    for (const sql of statements) expect(() => db.prepare(sql).run(), sql).toThrow(/rejected|append-only|never physically/);
    expect((db.prepare("SELECT text FROM session_output").get() as { text: string }).text).toBe("x");
    expect(listHistory(db, sessionId).length).toBeGreaterThan(0);
  });

  it("refuses an unknown lifecycle value at the table level", async () => {
    const { sessionId } = await startSession(env);
    expect(() => env.h.container.db.prepare("UPDATE sessions SET lifecycle = 'disconnected' WHERE session_id = ?").run(sessionId)).toThrow(/CHECK/);
    expect(() => env.h.container.db.prepare("UPDATE sessions SET lifecycle = 'unknown' WHERE session_id = ?").run(sessionId)).toThrow(/CHECK/);
  });
});

describe("restart recovery", () => {
  it("fails sessions that were creating/running/waiting, keeps the pid as evidence detail, and never kills or spawns", async () => {
    await env.cleanup();
    const first = new FakeSessionRuntime();
    first.processIdentity = { pid: 31337, startedAt: "2026-03-03T03:03:03.000Z" };
    env = await setupSessions({ persistent: true, fake: first, sessions: { supervisor: { flushIntervalMs: 5, shutdownTimeoutMs: 100 } } });
    const running = await startSession(env);
    const waiting = await startSession(env);
    env.fake.state(waiting.sessionId, "waiting");
    await waitForLifecycle(env, waiting.sessionId, "waiting");
    const stopped = await startSession(env);
    await runCommand(env, "session.stop", { sessionId: stopped.sessionId });
    const creating = randomUUID();
    const at = "2026-01-01T00:00:00.000Z";
    env.h.container.db
      .prepare(
        `INSERT INTO sessions (session_id, runtime_id, project_id, lifecycle, created_at, updated_at, native_pid, pid_started_at)
         VALUES (?, ?, ?, 'creating', ?, ?, 777, '2026-04-04T04:04:04.000Z')`,
      )
      .run(creating, env.runtimeId, env.projectId, at, at);
    const archivedLater = await startSession(env);
    first.crash(archivedLater.sessionId);
    await waitForLifecycle(env, archivedLater.sessionId, "failed");

    first.stopMode = "unknown";
    await env.h.container.sessions.supervisor.shutdown();
    await env.h.close();

    const kill = vi.spyOn(process, "kill");
    const second = new FakeSessionRuntime();
    const reopened = await startHarness({ ...persistentPaths(env), sessions: { port: second } });
    try {
      expect(reopened.container.sessions.recoveredSessions).toBe(3);
      const auth = await reopened.login();
      const read = async (id: string) => {
        const res = await get(reopened, auth, `/api/sessions/${id}`);
        if (!res.body.ok) throw new Error("not found");
        return res.body.data as { lifecycle: string; failureCode?: string; evidence: { status: string; source: string }[] };
      };
      for (const id of [running.sessionId, waiting.sessionId, creating]) {
        const session = await read(id);
        expect(session).toMatchObject({ lifecycle: "failed", failureCode: "SESSION_BACKEND_RESTARTED" });
        expect(session.evidence).toEqual([expect.objectContaining({ source: "session.recovery", status: "unknown" })]);
        const history = listHistory(reopened.container.db, id).at(-1);
        expect(history).toMatchObject({ to: "failed", reasonCode: "SESSION_BACKEND_RESTARTED" });
        expect(String(history?.detail?.["note"])).toContain("could not be verified");
      }
      const detail = listHistory(reopened.container.db, running.sessionId).at(-1)?.detail;
      expect(detail).toMatchObject({ nativePid: 31337, pidStartedAt: "2026-03-03T03:03:03.000Z", previousLifecycle: "running" });
      expect(listHistory(reopened.container.db, creating).at(-1)?.detail).toMatchObject({ nativePid: 777, previousLifecycle: "creating" });
      expect((await read(stopped.sessionId)).lifecycle).toBe("stopped");
      expect((await read(archivedLater.sessionId)).failureCode).toBe("SESSION_STREAM_ENDED");

      expect(second.calls.start).toHaveLength(0);
      expect(second.calls.stop).toHaveLength(0);
      expect(kill).not.toHaveBeenCalled();
      expect(reopened.container.sessions.supervisor.liveCount()).toBe(0);

      const events = reopened.container.journal.readAfter(0, 1000).filter((e) => e.entityType === "session");
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain("31337");
      expect(serialized).toContain("SESSION_BACKEND_RESTARTED");

      const stop = await reopened.post(auth, "session.stop", envelope({ sessionId: running.sessionId }));
      expect(errorCodeOf(stop.json())).toBe("SESSION_NOT_LIVE");
      const cont = await reopened.post(auth, "session.continue", envelope({ sessionId: waiting.sessionId, message: "hi" }));
      expect(errorCodeOf(cont.json())).toBe("SESSION_RESUME_UNAVAILABLE");
    } finally {
      kill.mockRestore();
      await reopened.close();
    }
  });

  it("a clean second start has nothing to recover", async () => {
    await env.cleanup();
    env = await setupSessions({ persistent: true });
    await startSession(env);
    await env.h.container.sessions.supervisor.shutdown();
    await env.h.close();
    const reopened = await startHarness({ ...persistentPaths(env), sessions: { port: new FakeSessionRuntime() } });
    try {
      expect(reopened.container.sessions.recoveredSessions).toBe(0);
    } finally {
      await reopened.close();
    }
  });
});
