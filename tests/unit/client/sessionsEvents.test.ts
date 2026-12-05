import { describe, expect, it } from "vitest";
import { SESSION_EVENT_TYPES } from "../../../src/shared/contracts/index.js";
import { detailReducer, INITIAL_DETAIL_STATE } from "../../../src/client/features/session-terminal/sessionDetailState.js";
import {
  applyEventToSession,
  highestSeq,
  isSessionEvent,
  newSessionEvents,
  parseSessionEvent,
} from "../../../src/client/features/session-terminal/sessionsEvents.js";
import {
  appendPage,
  eventsNeedReload,
  INITIAL_LIST_STATE,
  listReducer,
  mergeFirstPage,
  type ListState,
} from "../../../src/client/features/session-terminal/sessionsList.js";
import { makeEvent, makeSession, OTHER_SESSION_ID, outputPayload, SESSION_ID } from "./sessionsTestKit.js";

const lifecycleEvent = (to: string, at = "2026-12-05T08:02:00.000Z", sessionId = SESSION_ID) =>
  makeEvent(SESSION_EVENT_TYPES.lifecycleChanged, { sessionId, from: "running", to }, { occurredAt: at, entityId: sessionId });

describe("session events", () => {
  it("recognises MOD-05 events by owner source, entity type and type name", () => {
    expect(isSessionEvent(lifecycleEvent("waiting"))).toBe(true);
    expect(isSessionEvent(makeEvent("RuntimeProbed", {}, { entityType: "runtime", source: "runtime.manager" }))).toBe(false);
    expect(isSessionEvent(makeEvent(SESSION_EVENT_TYPES.renamed, {}, { source: "someone-else" }))).toBe(false);
  });

  it("parses every payload type and ignores a payload that breaks the contract", () => {
    expect(parseSessionEvent(lifecycleEvent("waiting"))).toMatchObject({ kind: "lifecycle", to: "waiting" });
    expect(parseSessionEvent(makeEvent(SESSION_EVENT_TYPES.renamed, { sessionId: SESSION_ID, name: "X" }))).toMatchObject({ kind: "renamed", name: "X" });
    expect(parseSessionEvent(makeEvent(SESSION_EVENT_TYPES.archived, { sessionId: SESSION_ID }))).toMatchObject({ kind: "archived" });
    expect(parseSessionEvent(makeEvent(SESSION_EVENT_TYPES.inputSent, { sessionId: SESSION_ID, length: 3 }))).toMatchObject({ kind: "input" });
    expect(parseSessionEvent(makeEvent(SESSION_EVENT_TYPES.created, { sessionId: SESSION_ID }))).toMatchObject({ kind: "created" });
    expect(parseSessionEvent(makeEvent(SESSION_EVENT_TYPES.outputAppended, outputPayload(1, 2)))).toMatchObject({ kind: "output" });
    expect(parseSessionEvent(lifecycleEvent("disconnected"))).toBeUndefined();
    expect(parseSessionEvent(makeEvent(SESSION_EVENT_TYPES.outputAppended, { sessionId: SESSION_ID }))).toBeUndefined();
  });
});

describe("applying an event to a session", () => {
  it("moves the lifecycle only on a lifecycle event", () => {
    const next = applyEventToSession(makeSession(), lifecycleEvent("waiting"));
    expect(next.lifecycle).toBe("waiting");
    expect(next.updatedAt).toBe("2026-12-05T08:02:00.000Z");
  });

  it("does not change the lifecycle for output that says completed", () => {
    const text = "task completed successfully";
    const event = makeEvent(SESSION_EVENT_TYPES.outputAppended, outputPayload(1, 1, { lines: [{ sequence: 1, outputType: "stdout", text, occurredAt: "2026-12-05T08:03:00.000Z" }] }), {
      occurredAt: "2026-12-05T08:03:00.000Z",
    });
    const next = applyEventToSession(makeSession(), event);
    expect(next.lifecycle).toBe("running");
    expect(next.lastActivityAt).toBe("2026-12-05T08:03:00.000Z");
    expect(next.outputCursor).toBe("1");
  });

  it("ignores a stale lifecycle event and never leaves archived", () => {
    expect(applyEventToSession(makeSession({ lifecycle: "waiting" }), lifecycleEvent("running", "2026-12-05T08:00:01.000Z")).lifecycle).toBe("waiting");
    const archived = makeSession({ lifecycle: "archived" });
    expect(applyEventToSession(archived, lifecycleEvent("running")).lifecycle).toBe("archived");
  });

  it("ignores events of another session and keeps the same object when nothing changes", () => {
    const session = makeSession();
    expect(applyEventToSession(session, lifecycleEvent("waiting", undefined, OTHER_SESSION_ID))).toBe(session);
    expect(applyEventToSession(session, makeEvent(SESSION_EVENT_TYPES.created, { sessionId: SESSION_ID }))).toBe(session);
  });

  it("applies rename, archive and the output cursor without lowering it", () => {
    const renamed = applyEventToSession(makeSession(), makeEvent(SESSION_EVENT_TYPES.renamed, { sessionId: SESSION_ID, name: "Tên mới" }));
    expect(renamed.name).toBe("Tên mới");
    expect(applyEventToSession(makeSession(), makeEvent(SESSION_EVENT_TYPES.archived, { sessionId: SESSION_ID })).lifecycle).toBe("archived");
    const high = makeSession({ outputCursor: "50" });
    expect(applyEventToSession(high, makeEvent(SESSION_EVENT_TYPES.outputAppended, outputPayload(1, 3))).outputCursor).toBe("50");
  });
});

describe("event batches", () => {
  it("selects the new session events oldest first, for one session or all", () => {
    const a = lifecycleEvent("waiting");
    const b = lifecycleEvent("running", undefined, OTHER_SESSION_ID);
    const other = makeEvent("RuntimeProbed", {}, { entityType: "runtime", source: "runtime.manager" });
    const events = [other, b, a];
    expect(newSessionEvents(events, 0).map((event) => event.seq)).toEqual([a.seq, b.seq]);
    expect(newSessionEvents(events, a.seq).map((event) => event.seq)).toEqual([b.seq]);
    expect(newSessionEvents(events, 0, SESSION_ID).map((event) => event.seq)).toEqual([a.seq]);
    expect(highestSeq(events)).toBe(other.seq);
    expect(highestSeq([])).toBe(0);
  });

  it("asks for a list re-read for a new session, or for lifecycle changes under a lifecycle filter", () => {
    const created = makeEvent(SESSION_EVENT_TYPES.created, { sessionId: SESSION_ID });
    expect(eventsNeedReload([created], undefined)).toBe(true);
    expect(eventsNeedReload([lifecycleEvent("waiting")], undefined)).toBe(false);
    expect(eventsNeedReload([lifecycleEvent("waiting")], "running")).toBe(true);
    expect(eventsNeedReload([makeEvent(SESSION_EVENT_TYPES.inputSent, { sessionId: SESSION_ID })], "running")).toBe(false);
  });
});

describe("list state", () => {
  const a = makeSession({ sessionId: "a".repeat(8) + "-2222-4333-8444-555555555555", updatedAt: "2026-12-05T08:00:00.000Z" });
  const b = makeSession({ sessionId: "b".repeat(8) + "-2222-4333-8444-555555555555", updatedAt: "2026-12-05T07:00:00.000Z" });
  const ready = (sessions = [a, b], extra: Partial<ListState> = {}): ListState => ({
    ...INITIAL_LIST_STATE,
    phase: "ready",
    sessions,
    ...extra,
  });

  it("loads the first page, then applies events in place", () => {
    const loaded = listReducer(INITIAL_LIST_STATE, { type: "firstPage", list: { sessions: [a, b], nextCursor: "7" } });
    expect(loaded.phase).toBe("ready");
    expect(loaded.nextCursor).toBe("7");
    const event = lifecycleEvent("waiting", "2026-12-05T09:00:00.000Z", a.sessionId);
    const updated = listReducer(loaded, { type: "events", events: [event], lifecycleFilter: undefined });
    expect(updated.sessions?.[0]?.lifecycle).toBe("waiting");
    expect(updated.sessions?.[1]).toBe(b);
  });

  it("keeps the previous list on screen when a refresh fails", () => {
    const failed = listReducer(ready(), { type: "failure", error: { kind: "network", message: "x", retryable: true } });
    expect(failed.phase).toBe("error");
    expect(failed.sessions).toHaveLength(2);
  });

  it("does not let an older read roll back newer event data", () => {
    const newerHeld = { ...a, lifecycle: "waiting" as const, updatedAt: "2026-12-05T09:00:00.000Z" };
    const merged = mergeFirstPage([newerHeld], [a], false);
    expect(merged[0]?.lifecycle).toBe("waiting");
  });

  it("keeps an extra loaded tail on refresh and appends a next page without duplicates", () => {
    const c = makeSession({ sessionId: "c".repeat(8) + "-2222-4333-8444-555555555555" });
    expect(mergeFirstPage([a, b, c], [a], true).map((session) => session.sessionId)).toEqual([a.sessionId, b.sessionId, c.sessionId]);
    expect(mergeFirstPage([a, b, c], [a], false)).toHaveLength(1);
    expect(appendPage([a, b], [b, c]).map((session) => session.sessionId)).toEqual([a.sessionId, b.sessionId, c.sessionId]);
    const more = listReducer(ready([a], { nextCursor: "3" }), { type: "morePage", list: { sessions: [b] } });
    expect(more.sessions).toHaveLength(2);
    expect(more.nextCursor).toBeUndefined();
    expect(more.loadedMore).toBe(true);
    const refreshed = listReducer(more, { type: "firstPage", list: { sessions: [a], nextCursor: "9" } });
    expect(refreshed.sessions).toHaveLength(2);
    expect(refreshed.nextCursor).toBeUndefined();
  });

  it("drops the list on a filter change (reset)", () => {
    expect(listReducer(ready(), { type: "reset" })).toEqual(INITIAL_LIST_STATE);
  });
});

describe("detail state", () => {
  it("loads, applies events and keeps the session while refreshing", () => {
    const loaded = detailReducer(INITIAL_DETAIL_STATE, { type: "loaded", session: makeSession() });
    expect(loaded.phase).toBe("ready");
    const moved = detailReducer(loaded, { type: "events", events: [lifecycleEvent("waiting")] });
    expect(moved.session?.lifecycle).toBe("waiting");
    expect(detailReducer(moved, { type: "refresh" }).session).toBe(moved.session);
    expect(detailReducer(moved, { type: "failure", error: { kind: "network", message: "x", retryable: true } }).session).toBe(moved.session);
  });

  it("does not roll the lifecycle back when an older read arrives after a newer event", () => {
    const waiting = detailReducer(detailReducer(INITIAL_DETAIL_STATE, { type: "loaded", session: makeSession() }), {
      type: "events",
      events: [lifecycleEvent("waiting", "2026-12-05T09:00:00.000Z")],
    });
    const stale = makeSession({ lifecycle: "running", updatedAt: "2026-12-05T08:30:00.000Z" });
    const merged = detailReducer(waiting, { type: "loaded", session: stale });
    expect(merged.session?.lifecycle).toBe("waiting");
  });

  it("takes the read as the authority when it is not older", () => {
    const loaded = detailReducer(INITIAL_DETAIL_STATE, { type: "loaded", session: makeSession({ lifecycle: "waiting" }) });
    const fresh = makeSession({ lifecycle: "failed", updatedAt: "2026-12-05T09:30:00.000Z", failureCode: "SESSION_STREAM_ENDED" });
    expect(detailReducer(loaded, { type: "loaded", session: fresh }).session?.failureCode).toBe("SESSION_STREAM_ENDED");
  });

  it("never reopens an archived session from a stale read", () => {
    const archived = detailReducer(INITIAL_DETAIL_STATE, { type: "loaded", session: makeSession({ lifecycle: "archived" }) });
    const stale = makeSession({ lifecycle: "stopped", updatedAt: "2026-12-05T08:00:11.000Z" });
    expect(detailReducer(archived, { type: "loaded", session: stale }).session?.lifecycle).toBe("archived");
  });
});
