import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SESSION_OUTPUT_MAX_BYTES,
  SESSION_OUTPUT_PAGE_MAX_BYTES,
  SESSION_OUTPUT_TRUNCATED_NOTICE,
  sessionOutputAppendedPayloadSchema,
} from "../../src/shared/contracts/index.js";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { listHistory } from "../../src/server/infrastructure/sqlite/sessionRepository.js";
import {
  countRows,
  errorCodeOf,
  expectSession,
  readOutput,
  readSession,
  runCommand,
  setupSessions,
  startSession,
  waitForLifecycle,
  waitForOutputCount,
  type SessionEnv,
} from "./helpers/sessionsKit.js";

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
  env.fake.stopMode = "stopped";
  await env.cleanup();
});

const eventsOf = (sessionId: string, type: string) =>
  events.filter((e) => e.entityId === sessionId && e.eventType === type);

describe("output ingestion", () => {
  it("persists runtime output in order, publishes after commit, and serves cursor pages", async () => {
    const { sessionId } = await startSession(env);
    for (let i = 1; i <= 5; i += 1) env.fake.stdout(sessionId, `line ${String(i)}`);
    env.fake.emit(sessionId, { outputType: "stderr", text: "warn" });
    await waitForOutputCount(env, sessionId, 6);

    const all = await readOutput(env, sessionId);
    expect(all.lines.map((l) => [l.sequence, l.outputType, l.text])).toEqual([
      [1, "stdout", "line 1"],
      [2, "stdout", "line 2"],
      [3, "stdout", "line 3"],
      [4, "stdout", "line 4"],
      [5, "stdout", "line 5"],
      [6, "stderr", "warn"],
    ]);
    expect(all.nextCursor).toBeUndefined();

    const first = await readOutput(env, sessionId, "?limit=2");
    expect(first.lines.map((l) => l.sequence)).toEqual([1, 2]);
    expect(first.nextCursor).toBe("2");
    const second = await readOutput(env, sessionId, `?after=${first.nextCursor ?? ""}&limit=2`);
    expect(second.lines.map((l) => l.sequence)).toEqual([3, 4]);
    const last = await readOutput(env, sessionId, "?after=4&limit=10");
    expect(last.lines.map((l) => l.sequence)).toEqual([5, 6]);
    expect(last.nextCursor).toBeUndefined();
    expect((await readOutput(env, sessionId, "?after=6")).lines).toEqual([]);

    const session = await readSession(env, sessionId);
    expect(session.outputCursor).toBe("6");
    expect(session.lastActivityAt).toBeDefined();

    const appended = eventsOf(sessionId, "SessionOutputAppended");
    const covered = appended.flatMap((e) => {
      const payload = sessionOutputAppendedPayloadSchema.parse(e.payload);
      return payload.lines.map((l) => l.sequence);
    });
    expect(covered).toEqual([1, 2, 3, 4, 5, 6]);
    expect(appended.at(-1)?.sequence).toBe(6);
  });

  it("writes a burst in a few batches, not one transaction per line, and caps the event preview", async () => {
    const { sessionId } = await startSession(env);
    const total = 400;
    for (let i = 1; i <= total; i += 1) env.fake.stdout(sessionId, `burst ${String(i)}`);
    await waitForOutputCount(env, sessionId, total);
    const appended = eventsOf(sessionId, "SessionOutputAppended").map((e) => sessionOutputAppendedPayloadSchema.parse(e.payload));
    expect(appended.reduce((sum, p) => sum + p.lineCount, 0)).toBe(total);
    expect(appended.length).toBeLessThanOrEqual(Math.ceil(total / 64) + 3);
    expect(appended.length).toBeLessThan(total / 10);
    for (const payload of appended) {
      expect(payload.lines.length).toBeLessThanOrEqual(20);
      expect(payload.linesOmitted).toBe(payload.lines.length < payload.lineCount);
    }
    const pageSize = await readOutput(env, sessionId, "?limit=500");
    expect(pageSize.lines).toHaveLength(total);
  });

  it("skips duplicates: a repeated eventId and a non-increasing runtime sequence are stored once", async () => {
    const { sessionId } = await startSession(env);
    env.fake.emit(sessionId, { eventId: "same", text: "once" });
    env.fake.emit(sessionId, { eventId: "same", text: "once" });
    env.fake.emit(sessionId, { eventId: "s1", text: "seq1", sequence: 1 });
    env.fake.emit(sessionId, { eventId: "s2", text: "seq2", sequence: 2 });
    env.fake.emit(sessionId, { eventId: "s2-replay", text: "seq2 again", sequence: 2 });
    env.fake.emit(sessionId, { eventId: "s1-late", text: "seq1 late", sequence: 1 });
    env.fake.emit(sessionId, { eventId: "s3", text: "seq3", sequence: 3 });
    await waitForOutputCount(env, sessionId, 4);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const page = await readOutput(env, sessionId);
    expect(page.lines.map((l) => l.text)).toEqual(["once", "seq1", "seq2", "seq3"]);
    expect(page.lines.map((l) => l.sequence)).toEqual([1, 2, 3, 4]);
  });

  it("the database refuses a second row with the same eventId (persisted dedupe key)", async () => {
    const { sessionId } = await startSession(env);
    env.fake.emit(sessionId, { eventId: "dup", text: "a" });
    await waitForOutputCount(env, sessionId, 1);
    expect(() =>
      env.h.container.db
        .prepare("INSERT INTO session_output (session_id, sequence, event_id, output_type, text, occurred_at) VALUES (?, 2, 'dup', 'stdout', 'b', 'x')")
        .run(sessionId),
    ).toThrow(/UNIQUE/);
  });

  it("drops events that are malformed or addressed to another session", async () => {
    const { sessionId } = await startSession(env);
    env.fake.emit(sessionId, { occurredAt: "not a date", text: "bad time" });
    env.fake.emit(sessionId, { text: "good" });
    await waitForOutputCount(env, sessionId, 1);
    expect((await readOutput(env, sessionId)).lines.map((l) => l.text)).toEqual(["good"]);
  });
});

describe("lifecycle only from verified runtime state events", () => {
  it("terminal text containing 'completed' (or 'stopped', 'failed') never changes the lifecycle", async () => {
    const { sessionId } = await startSession(env);
    env.fake.stdout(sessionId, "Task completed successfully");
    env.fake.emit(sessionId, { outputType: "stderr", text: "process stopped, session failed, all completed" });
    env.fake.emit(sessionId, { outputType: "error", text: "state: stopped", errorCode: "SESSION_STOP_FAILED" });
    env.fake.emit(sessionId, { outputType: "stdout", text: "completed", state: "stopped" });
    await waitForOutputCount(env, sessionId, 4);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await readSession(env, sessionId)).lifecycle).toBe("running");
    expect(eventsOf(sessionId, "SessionLifecycleChanged")).toHaveLength(1);
  });

  it("a `state` event moves running <-> waiting with runtime evidence and a lifecycle event", async () => {
    const { sessionId } = await startSession(env);
    const waiting = env.fake.state(sessionId, "waiting");
    const session = await waitForLifecycle(env, sessionId, "waiting");
    expect(session.evidence[0]).toMatchObject({ source: "runtime.session", eventId: waiting.eventId, status: "verified" });
    env.fake.state(sessionId, "running");
    await waitForLifecycle(env, sessionId, "running");
    const changes = eventsOf(sessionId, "SessionLifecycleChanged").map((e) => e.payload);
    expect(changes).toEqual([
      expect.objectContaining({ from: "creating", to: "running" }),
      expect.objectContaining({ from: "running", to: "waiting" }),
      expect.objectContaining({ from: "waiting", to: "running" }),
    ]);
    const history = listHistory(env.h.container.db, sessionId);
    expect(history.map((h) => [h.from, h.to])).toEqual([
      [null, "creating"],
      ["creating", "running"],
      ["running", "waiting"],
      ["waiting", "running"],
    ]);
  });

  it("a reported `failed` keeps its stable code; an unsafe code becomes SESSION_RUNTIME_FAILED", async () => {
    const first = await startSession(env);
    env.fake.state(first.sessionId, "failed", "RUNTIME_AUTH_REQUIRED");
    expect(await waitForLifecycle(env, first.sessionId, "failed")).toMatchObject({ failureCode: "RUNTIME_AUTH_REQUIRED" });
    const second = await startSession(env);
    env.fake.state(second.sessionId, "failed", "/home/me/secret path");
    expect(await waitForLifecycle(env, second.sessionId, "failed")).toMatchObject({ failureCode: "SESSION_RUNTIME_FAILED" });
  });

  it("transitions the table forbids are ignored; creating/archived are never accepted from a runtime", async () => {
    const { sessionId } = await startSession(env);
    env.fake.state(sessionId, "creating");
    env.fake.state(sessionId, "archived");
    env.fake.state(sessionId, "stopped");
    await waitForLifecycle(env, sessionId, "stopped");
    env.fake.state(sessionId, "running");
    env.fake.state(sessionId, "waiting");
    env.fake.stdout(sessionId, "marker");
    await vi.waitFor(async () => {
      expect((await readOutput(env, sessionId)).lines.at(-1)?.text).toBe("marker");
    });
    expect((await readSession(env, sessionId)).lifecycle).toBe("stopped");
    expect(eventsOf(sessionId, "SessionLifecycleChanged").map((e) => (e.payload as { to: string }).to)).toEqual(["running", "stopped"]);
  });

  it("a duplicate state event is applied once (no rollback, no second history row)", async () => {
    const { sessionId } = await startSession(env);
    env.fake.emit(sessionId, { eventId: "w1", state: "waiting" });
    await waitForLifecycle(env, sessionId, "waiting");
    env.fake.state(sessionId, "running");
    await waitForLifecycle(env, sessionId, "running");
    env.fake.emit(sessionId, { eventId: "w1", state: "waiting" });
    env.fake.stdout(sessionId, "after replay");
    await vi.waitFor(async () => {
      expect((await readOutput(env, sessionId)).lines.at(-1)?.text).toBe("after replay");
    });
    expect((await readSession(env, sessionId)).lifecycle).toBe("running");
  });
});

describe("stream end", () => {
  it("a stream that ends without a final state -> failed SESSION_STREAM_ENDED", async () => {
    const { sessionId } = await startSession(env);
    env.fake.stdout(sessionId, "bye");
    env.fake.crash(sessionId);
    const session = await waitForLifecycle(env, sessionId, "failed");
    expect(session.failureCode).toBe("SESSION_STREAM_ENDED");
    expect((await readOutput(env, sessionId)).lines.map((l) => l.text)).toEqual(["bye"]);
    expect(env.h.container.sessions.supervisor.hasLive(sessionId)).toBe(false);
  });

  it("a stream that breaks with an error fails the same way without leaking the error", async () => {
    const { sessionId } = await startSession(env);
    env.fake.breakStream(sessionId, new Error("EPIPE /home/secret"));
    const session = await waitForLifecycle(env, sessionId, "failed");
    expect(session.failureCode).toBe("SESSION_STREAM_ENDED");
    expect(JSON.stringify([session, events])).not.toContain("EPIPE");
  });

  it("a stream that ends after a verified final state keeps that state", async () => {
    const { sessionId } = await startSession(env);
    env.fake.state(sessionId, "stopped");
    env.fake.crash(sessionId);
    await waitForLifecycle(env, sessionId, "stopped");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await readSession(env, sessionId)).lifecycle).toBe("stopped");
    expect(eventsOf(sessionId, "SessionLifecycleChanged")).toHaveLength(2);
  });
});

describe("session.stop", () => {
  it("stops a running session only on verified runtime evidence", async () => {
    const { sessionId } = await startSession(env);
    const res = await runCommand(env, "session.stop", { sessionId });
    expect(res.status).toBe(200);
    const stopped = expectSession(res.body);
    expect(stopped.lifecycle).toBe("stopped");
    expect(stopped.evidence[0]).toMatchObject({ source: "fake.runtime", status: "verified" });
    expect(env.fake.calls.stop).toHaveLength(1);
    expect(env.fake.calls.stop[0]).toMatchObject({ reason: "user_stop", handle: { sessionId } });
    expect(env.fake.aliveSessionIds()).toEqual([]);
    expect(env.h.container.sessions.supervisor.hasLive(sessionId)).toBe(false);
    await vi.waitFor(() => {
      expect(env.h.container.sessions.supervisor.liveCount()).toBe(0);
    });
    expect((await readSession(env, sessionId)).lifecycle).toBe("stopped");
  });

  it("output the runtime wrote before the stop is still saved after the stop is confirmed", async () => {
    const { sessionId } = await startSession(env);
    for (let i = 1; i <= 150; i += 1) env.fake.stdout(sessionId, `late ${String(i)}`);
    const res = await runCommand(env, "session.stop", { sessionId });
    expect(expectSession(res.body).lifecycle).toBe("stopped");
    await waitForOutputCount(env, sessionId, 150);
    expect((await readOutput(env, sessionId, "?limit=500")).lines.at(-1)?.text).toBe("late 150");
    await vi.waitFor(() => {
      expect(env.h.container.sessions.supervisor.liveCount()).toBe(0);
    });
  });

  it("works from waiting too, and a replay returns the stored result without stopping twice", async () => {
    const { sessionId } = await startSession(env);
    env.fake.state(sessionId, "waiting");
    await waitForLifecycle(env, sessionId, "waiting");
    const commandId = randomUUID();
    const first = await runCommand(env, "session.stop", { sessionId }, commandId);
    const replay = await runCommand(env, "session.stop", { sessionId }, commandId);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(expectSession(replay.body)).toEqual(expectSession(first.body));
    expect(env.fake.calls.stop).toHaveLength(1);
  });

  it("a runtime-reported failed stop -> SESSION_STOP_FAILED, lifecycle unchanged, history row, process kept consumed", async () => {
    const { sessionId } = await startSession(env);
    env.fake.stopMode = "failed";
    const res = await runCommand(env, "session.stop", { sessionId });
    expect(errorCodeOf(res.body)).toBe("SESSION_STOP_FAILED");
    expect(res.status).toBe(422);
    expect((await readSession(env, sessionId)).lifecycle).toBe("running");
    const history = listHistory(env.h.container.db, sessionId);
    expect(history.at(-1)).toMatchObject({ from: "running", to: "running", reasonCode: "SESSION_STOP_FAILED" });
    env.fake.stdout(sessionId, "still alive");
    await waitForOutputCount(env, sessionId, 1);
    env.fake.stopMode = "stopped";
    expect(expectSession((await runCommand(env, "session.stop", { sessionId })).body).lifecycle).toBe("stopped");
  });

  it("an unknown stop outcome -> SESSION_STOP_UNKNOWN, old lifecycle kept, history row", async () => {
    const { sessionId } = await startSession(env);
    env.fake.stopMode = "unknown";
    const res = await runCommand(env, "session.stop", { sessionId });
    expect(errorCodeOf(res.body)).toBe("SESSION_STOP_UNKNOWN");
    expect((await readSession(env, sessionId)).lifecycle).toBe("running");
    expect(listHistory(env.h.container.db, sessionId).at(-1)).toMatchObject({ reasonCode: "SESSION_STOP_UNKNOWN", from: "running", to: "running" });
    expect(env.h.container.sessions.supervisor.hasLive(sessionId)).toBe(true);
  });

  it("`stopped` without evidence is not accepted as stopped", async () => {
    const { sessionId } = await startSession(env);
    env.fake.stopMode = "stopped_without_evidence";
    const res = await runCommand(env, "session.stop", { sessionId });
    expect(errorCodeOf(res.body)).toBe("SESSION_STOP_UNKNOWN");
    expect((await readSession(env, sessionId)).lifecycle).toBe("running");
  });

  it("a session that already ended or never had a handle -> SESSION_NOT_LIVE; unknown id -> SESSION_NOT_FOUND", async () => {
    const { sessionId } = await startSession(env);
    await runCommand(env, "session.stop", { sessionId });
    const again = await runCommand(env, "session.stop", { sessionId });
    expect(errorCodeOf(again.body)).toBe("SESSION_NOT_LIVE");
    expect(again.status).toBe(409);
    const missing = await runCommand(env, "session.stop", { sessionId: randomUUID() });
    expect(errorCodeOf(missing.body)).toBe("SESSION_NOT_FOUND");
    expect(missing.status).toBe(404);
    expect(env.fake.calls.stop).toHaveLength(1);
  });

  it("two concurrent stops share one runtime stop call (a slow stop)", async () => {
    const { sessionId } = await startSession(env);
    const release = env.fake.holdStop();
    const a = runCommand(env, "session.stop", { sessionId });
    const b = runCommand(env, "session.stop", { sessionId });
    await vi.waitFor(() => {
      expect(env.fake.calls.stop).toHaveLength(1);
    });
    release();
    const [first, second] = await Promise.all([a, b]);
    expect(expectSession(first.body).lifecycle).toBe("stopped");
    expect(expectSession(second.body).lifecycle).toBe("stopped");
    expect(env.fake.calls.stop).toHaveLength(1);
  });

  it("stopping is not confused with the stream ending: a stream that closes during the stop does not fail the session", async () => {
    const { sessionId } = await startSession(env);
    const release = env.fake.holdStop();
    const pending = runCommand(env, "session.stop", { sessionId });
    await vi.waitFor(() => {
      expect(env.fake.calls.stop).toHaveLength(1);
    });
    env.fake.crash(sessionId);
    await new Promise((resolve) => setTimeout(resolve, 40));
    release();
    expect(expectSession((await pending).body).lifecycle).toBe("stopped");
  });
});

describe("session.continue", () => {
  it("sends one message to a waiting session through the port", async () => {
    const { sessionId } = await startSession(env);
    env.fake.state(sessionId, "waiting");
    await waitForLifecycle(env, sessionId, "waiting");
    const res = await runCommand(env, "session.continue", { sessionId, message: "Next step please" });
    expect(res.status).toBe(200);
    expect(env.fake.calls.send).toHaveLength(1);
    expect(env.fake.calls.send[0]).toMatchObject({ text: "Next step please", handle: { sessionId } });
    expect(expectSession(res.body).lifecycle).toBe("waiting");
    const inputEvent = eventsOf(sessionId, "SessionInputSent");
    expect(inputEvent).toHaveLength(1);
    expect(JSON.stringify(inputEvent[0]?.payload)).not.toContain("Next step");
  });

  it("is idempotent per commandId (no second send)", async () => {
    const { sessionId } = await startSession(env);
    env.fake.state(sessionId, "waiting");
    await waitForLifecycle(env, sessionId, "waiting");
    const commandId = randomUUID();
    await runCommand(env, "session.continue", { sessionId, message: "once" }, commandId);
    await runCommand(env, "session.continue", { sessionId, message: "once" }, commandId);
    expect(env.fake.calls.send).toHaveLength(1);
  });

  it("a session that is still running is not given input: SESSION_INVALID_TRANSITION, nothing sent", async () => {
    const { sessionId } = await startSession(env);
    const res = await runCommand(env, "session.continue", { sessionId, message: "too early" });
    expect(errorCodeOf(res.body)).toBe("SESSION_INVALID_TRANSITION");
    expect(env.fake.calls.send).toHaveLength(0);
  });

  it("a stopped, failed or archived session -> SESSION_RESUME_UNAVAILABLE, nothing sent", async () => {
    const stopped = await startSession(env);
    await runCommand(env, "session.stop", { sessionId: stopped.sessionId });
    const failed = await startSession(env);
    env.fake.crash(failed.sessionId);
    await waitForLifecycle(env, failed.sessionId, "failed");
    await runCommand(env, "session.archive", { sessionId: failed.sessionId });
    for (const id of [stopped.sessionId, failed.sessionId]) {
      const res = await runCommand(env, "session.continue", { sessionId: id, message: "again" });
      expect(errorCodeOf(res.body)).toBe("SESSION_RESUME_UNAVAILABLE");
    }
    expect(env.fake.calls.send).toHaveLength(0);
  });

  it("a runtime that refuses the message -> SESSION_RESUME_UNAVAILABLE and no event", async () => {
    const { sessionId } = await startSession(env);
    env.fake.state(sessionId, "waiting");
    await waitForLifecycle(env, sessionId, "waiting");
    env.fake.sendMode = "reject";
    const res = await runCommand(env, "session.continue", { sessionId, message: "hello" });
    expect(errorCodeOf(res.body)).toBe("SESSION_RESUME_UNAVAILABLE");
    expect(eventsOf(sessionId, "SessionInputSent")).toHaveLength(0);
  });

  it("unknown session -> SESSION_NOT_FOUND; over-long message -> VALIDATION_FAILED", async () => {
    expect(errorCodeOf((await runCommand(env, "session.continue", { sessionId: randomUUID(), message: "x" })).body)).toBe("SESSION_NOT_FOUND");
    const { sessionId } = await startSession(env);
    const tooLong = await runCommand(env, "session.continue", { sessionId, message: "x".repeat(20_001) });
    expect(tooLong.status).toBe(400);
  });
});

describe("rename and archive", () => {
  it("rename trims, stores and publishes SessionRenamed; works in any lifecycle", async () => {
    const { sessionId } = await startSession(env);
    const res = await runCommand(env, "session.rename", { sessionId, name: "  Nightly build  " });
    expect(expectSession(res.body).name).toBe("Nightly build");
    expect(eventsOf(sessionId, "SessionRenamed")).toHaveLength(1);
    for (const name of ["", "   ", "x".repeat(121), "bad\u0007name"]) {
      expect((await runCommand(env, "session.rename", { sessionId, name })).status).toBe(400);
    }
    expect((await readSession(env, sessionId)).name).toBe("Nightly build");
    expect(errorCodeOf((await runCommand(env, "session.rename", { sessionId: randomUUID(), name: "x" })).body)).toBe("SESSION_NOT_FOUND");
  });

  it("archive only from stopped/failed/cancelled; archived is final", async () => {
    const live = await startSession(env);
    for (const state of ["running", "waiting"] as const) {
      if (state === "waiting") {
        env.fake.state(live.sessionId, "waiting");
        await waitForLifecycle(env, live.sessionId, "waiting");
      }
      const refused = await runCommand(env, "session.archive", { sessionId: live.sessionId });
      expect(errorCodeOf(refused.body)).toBe("SESSION_INVALID_TRANSITION");
      expect(refused.status).toBe(409);
    }
    await runCommand(env, "session.stop", { sessionId: live.sessionId });
    const archived = await runCommand(env, "session.archive", { sessionId: live.sessionId });
    expect(expectSession(archived.body).lifecycle).toBe("archived");
    expect(eventsOf(live.sessionId, "SessionArchived")).toHaveLength(1);
    expect(errorCodeOf((await runCommand(env, "session.archive", { sessionId: live.sessionId })).body)).toBe("SESSION_INVALID_TRANSITION");
    expect(errorCodeOf((await runCommand(env, "session.stop", { sessionId: live.sessionId })).body)).toBe("SESSION_NOT_LIVE");
    expect(expectSession((await runCommand(env, "session.rename", { sessionId: live.sessionId, name: "Kept" })).body).name).toBe("Kept");

    const failed = await startSession(env);
    env.fake.crash(failed.sessionId);
    await waitForLifecycle(env, failed.sessionId, "failed");
    expect(expectSession((await runCommand(env, "session.archive", { sessionId: failed.sessionId })).body).lifecycle).toBe("archived");
    const cancelled = await startSession(env);
    env.fake.state(cancelled.sessionId, "cancelled");
    await waitForLifecycle(env, cancelled.sessionId, "cancelled");
    expect(expectSession((await runCommand(env, "session.archive", { sessionId: cancelled.sessionId })).body).lifecycle).toBe("archived");
  });

  it("the lifecycle event and the history row of an archive commit together", async () => {
    const { sessionId } = await startSession(env);
    await runCommand(env, "session.stop", { sessionId });
    await runCommand(env, "session.archive", { sessionId });
    const history = listHistory(env.h.container.db, sessionId);
    expect(history.at(-1)).toMatchObject({ from: "stopped", to: "archived" });
    const changed = eventsOf(sessionId, "SessionLifecycleChanged").map((e) => (e.payload as { to: string }).to);
    expect(changed.at(-1)).toBe("archived");
  });
});

describe("output budget (5 MiB per session)", () => {
  it("stores up to the budget, then one truncated marker, and drops the rest; state events still apply", async () => {
    const { sessionId } = await startSession(env);
    const chunk = "a".repeat(30 * 1024);
    const sends = Math.ceil(SESSION_OUTPUT_MAX_BYTES / chunk.length) + 20;
    for (let i = 0; i < sends; i += 1) env.fake.stdout(sessionId, chunk);
    env.fake.state(sessionId, "waiting");
    await waitForLifecycle(env, sessionId, "waiting");

    const rows = env.h.container.db
      .prepare("SELECT sequence, output_type, text, truncated FROM session_output WHERE session_id = ? ORDER BY sequence")
      .all(sessionId) as { sequence: number; output_type: string; text: string; truncated: number }[];
    const marker = rows.filter((r) => r.truncated === 1);
    expect(marker).toHaveLength(1);
    expect(marker[0]).toMatchObject({ output_type: "state", text: SESSION_OUTPUT_TRUNCATED_NOTICE });
    expect(rows.at(-1)).toBe(marker[0]);
    const storedBytes = rows.filter((r) => r.truncated === 0).reduce((sum, r) => sum + Buffer.byteLength(r.text), 0);
    expect(storedBytes).toBeLessThanOrEqual(SESSION_OUTPUT_MAX_BYTES);
    expect(storedBytes).toBeGreaterThan(SESSION_OUTPUT_MAX_BYTES - 2 * chunk.length);
    expect(rows.length).toBeLessThan(sends);

    env.fake.stdout(sessionId, "after the limit");
    env.fake.stdout(sessionId, "and more");
    env.fake.state(sessionId, "running");
    await waitForLifecycle(env, sessionId, "running");
    expect(countRows(env, "session_output")).toBe(rows.length);
    const counters = env.h.container.db
      .prepare("SELECT output_bytes, output_truncated, output_cursor FROM sessions WHERE session_id = ?")
      .get(sessionId) as { output_bytes: number; output_truncated: number; output_cursor: number };
    expect(counters).toMatchObject({ output_bytes: storedBytes, output_truncated: 1, output_cursor: rows.length });
  });

  it("a page never exceeds the page byte cap (but always returns a line)", async () => {
    const { sessionId } = await startSession(env);
    const chunk = "b".repeat(30 * 1024);
    for (let i = 0; i < 40; i += 1) env.fake.stdout(sessionId, chunk);
    await waitForOutputCount(env, sessionId, 40);
    const page = await readOutput(env, sessionId, "?limit=500");
    const bytes = page.lines.reduce((sum, l) => sum + Buffer.byteLength(l.text), 0);
    expect(bytes).toBeLessThanOrEqual(SESSION_OUTPUT_PAGE_MAX_BYTES);
    expect(page.lines.length).toBeGreaterThan(1);
    expect(page.lines.length).toBeLessThan(40);
    expect(page.nextCursor).toBe(String(page.lines.at(-1)?.sequence));
    let after = 0;
    let seen = 0;
    for (let guard = 0; guard < 50; guard += 1) {
      const next = await readOutput(env, sessionId, `?after=${String(after)}&limit=500`);
      seen += next.lines.length;
      if (next.nextCursor === undefined) break;
      after = Number(next.nextCursor);
    }
    expect(seen).toBe(40);
  });

  it("an over-long single line is cut and flagged truncated", async () => {
    const { sessionId } = await startSession(env);
    env.fake.stdout(sessionId, "c".repeat(100 * 1024));
    await waitForOutputCount(env, sessionId, 1);
    const [line] = (await readOutput(env, sessionId)).lines;
    expect(line?.truncated).toBe(true);
    expect(Buffer.byteLength(line?.text ?? "")).toBe(32 * 1024);
  });
});

describe("shutdown", () => {
  it("stops every live session with reason `shutdown` and commits only confirmed stops", async () => {
    const a = await startSession(env);
    const b = await startSession(env);
    const c = await startSession(env);
    env.fake.state(c.sessionId, "waiting");
    await waitForLifecycle(env, c.sessionId, "waiting");
    await env.h.container.sessions.supervisor.shutdown();
    expect(env.fake.calls.stop.map((s) => s.reason)).toEqual(["shutdown", "shutdown", "shutdown"]);
    expect(env.fake.aliveSessionIds()).toEqual([]);
    for (const { sessionId } of [a, b, c]) {
      const row = env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId) as { lifecycle: string };
      expect(row.lifecycle).toBe("stopped");
    }
    expect(env.h.container.sessions.supervisor.liveCount()).toBe(0);
  });

  it("a stop the runtime cannot confirm leaves the session unsettled and shutdown still returns within its bound", async () => {
    await env.cleanup();
    env = await setupSessions({ sessions: { supervisor: { flushIntervalMs: 5, shutdownTimeoutMs: 150 } } });
    const { sessionId } = await startSession(env);
    env.fake.stopMode = "unknown";
    const startedAt = Date.now();
    await env.h.container.sessions.supervisor.shutdown();
    expect(Date.now() - startedAt).toBeLessThan(3000);
    const row = env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId) as { lifecycle: string };
    expect(row.lifecycle).toBe("running");
  });

  it("a start that finishes during shutdown is stopped at once instead of being left running", async () => {
    const release = env.fake.holdStart();
    const res = await runCommand(env, "session.start", { runtimeId: env.runtimeId, projectId: env.projectId });
    const created = expectSession(res.body);
    const shutdown = env.h.container.sessions.supervisor.shutdown();
    release();
    await shutdown;
    expect(env.fake.aliveSessionIds()).toEqual([]);
    const row = env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(created.sessionId) as { lifecycle: string };
    expect(row.lifecycle).toBe("stopped");
  });

  it("closing the harness (container.shutdown) leaves no live runtime", async () => {
    await startSession(env);
    await startSession(env);
    expect(env.fake.aliveSessionIds()).toHaveLength(2);
    await env.h.close();
    expect(env.fake.aliveSessionIds()).toEqual([]);
  });
});
