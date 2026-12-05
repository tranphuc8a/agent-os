import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEventStreamController,
  DEFAULT_RETRY_DELAY_MS,
  HISTORY_TAIL,
  type EventStreamController,
} from "../../../src/client/features/events/eventStreamController.js";
import { makeBackend, makeEvent, type FakeBackend } from "./eventsTestKit.js";

let controller: EventStreamController | undefined;

function boot(backend: FakeBackend): EventStreamController {
  controller = createEventStreamController({
    createSource: backend.createSource,
    api: backend.api,
  });
  return controller;
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function lastSource(backend: FakeBackend) {
  const source = backend.sources.at(-1);
  if (source === undefined) throw new Error("no source was opened");
  return source;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  controller?.stop();
  controller = undefined;
  vi.useRealTimers();
});

describe("initial load", () => {
  it("starts connecting, loads bounded history, then opens the stream after the last seq", async () => {
    const backend = makeBackend(120);
    const stream = boot(backend);
    expect(stream.getSnapshot().status).toBe("connecting");
    stream.start();
    await settle();

    // probe for latestSeq, then only the newest ~HISTORY_TAIL events
    expect(backend.calls).toEqual([
      { after: 0, limit: 1 },
      { after: 120 - HISTORY_TAIL, limit: 200 },
    ]);
    const snapshot = stream.getSnapshot();
    expect(snapshot.events.events).toHaveLength(HISTORY_TAIL);
    expect(snapshot.events.events[0]?.seq).toBe(120);
    expect(snapshot.events.lastSeq).toBe(120);
    expect(backend.sources).toHaveLength(1);
    expect(lastSource(backend).url).toBe("/api/events/stream?after=120");
    expect(snapshot.status).toBe("connecting");

    lastSource(backend).emit("open");
    expect(stream.getSnapshot().status).toBe("open");
  });

  it("handles an empty journal", async () => {
    const backend = makeBackend(0);
    const stream = boot(backend);
    stream.start();
    await settle();
    expect(lastSource(backend).url).toBe("/api/events/stream?after=0");
    lastSource(backend).emit("open");
    expect(stream.getSnapshot()).toMatchObject({ status: "open" });
    expect(stream.getSnapshot().events.events).toEqual([]);
  });

  it("shows live events and ignores duplicates (same eventId)", async () => {
    const backend = makeBackend(3);
    const stream = boot(backend);
    stream.start();
    await settle();
    const source = lastSource(backend);
    source.emit("open");
    source.domain(makeEvent(4));
    source.domain(makeEvent(4));
    source.domain(makeEvent(3)); // already in history
    expect(stream.getSnapshot().events.events.map((event) => event.seq)).toEqual([4, 3, 2, 1]);
    expect(stream.getSnapshot().events.lastSeq).toBe(4);
  });

  it("retries a failed history load after the delay instead of looping", async () => {
    const backend = makeBackend(2);
    backend.failNext.push({ ok: false, unauthorized: false });
    const stream = boot(backend);
    stream.start();
    await settle();
    expect(stream.getSnapshot().status).toBe("reconnecting");
    expect(backend.calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(DEFAULT_RETRY_DELAY_MS - 1);
    expect(backend.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(backend.sources).toHaveLength(1);
    expect(stream.getSnapshot().events.events).toHaveLength(2);
  });

  it("goes unauthorized and stays quiet when the history load answers 401", async () => {
    const backend = makeBackend(2);
    backend.failNext.push({ ok: false, unauthorized: true });
    const stream = boot(backend);
    stream.start();
    await settle();
    expect(stream.getSnapshot().status).toBe("unauthorized");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backend.calls).toHaveLength(1);
    expect(backend.sources).toHaveLength(0);
  });
});

describe("resync", () => {
  it("closes the stream, pages through the journal, then reopens", async () => {
    const backend = makeBackend(5);
    const stream = boot(backend);
    stream.start();
    await settle();
    const first = lastSource(backend);
    first.emit("open");
    backend.append(450); // missed while the server dropped the stream
    backend.calls.length = 0;

    first.emit("resync", JSON.stringify({ reason: "overflow" }));
    expect(stream.getSnapshot().status).toBe("needs-resync");
    expect(first.closed).toBe(true);
    await settle();

    expect(backend.calls).toEqual([
      { after: 5, limit: 200 },
      { after: 205, limit: 200 },
      { after: 405, limit: 200 },
    ]);
    expect(stream.getSnapshot().events.lastSeq).toBe(455);
    expect(stream.getSnapshot().events.events).toHaveLength(200);
    expect(backend.sources).toHaveLength(2);
    expect(lastSource(backend).url).toBe("/api/events/stream?after=455");
    expect(stream.getSnapshot().status).toBe("connecting");
    lastSource(backend).emit("open");
    expect(stream.getSnapshot().status).toBe("open");
  });

  it("stays in needs-resync and retries after the delay when the catch-up fails", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    stream.start();
    await settle();
    backend.failNext.push({ ok: false, unauthorized: false });
    lastSource(backend).emit("resync", "{}");
    await settle();
    expect(stream.getSnapshot().status).toBe("needs-resync");
    expect(backend.sources).toHaveLength(1);
    const callsBefore = backend.calls.length;
    await vi.advanceTimersByTimeAsync(DEFAULT_RETRY_DELAY_MS - 1);
    expect(backend.calls).toHaveLength(callsBefore);
    await vi.advanceTimersByTimeAsync(1);
    expect(backend.sources).toHaveLength(2);
  });

  it("turns an unreadable domain message into a resync instead of dropping it", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    stream.start();
    await settle();
    const source = lastSource(backend);
    source.emit("open");
    backend.append(1);
    source.emit("domain", "{not json");
    expect(stream.getSnapshot().status).toBe("needs-resync");
    await settle();
    expect(stream.getSnapshot().events.events.map((event) => event.seq)).toEqual([2, 1]);
    expect(backend.sources).toHaveLength(2);
  });

  it("rejects a structurally invalid domain message the same way", async () => {
    const backend = makeBackend(0);
    const stream = boot(backend);
    stream.start();
    await settle();
    const source = lastSource(backend);
    source.emit("open");
    source.emit("domain", JSON.stringify({ seq: 1 }));
    expect(stream.getSnapshot().status).toBe("needs-resync");
    expect(stream.getSnapshot().events.events).toEqual([]);
  });
});

describe("errors and reconnects", () => {
  it("shows reconnecting on error, then runs one extra catch-up when the browser reconnects", async () => {
    const backend = makeBackend(2);
    const stream = boot(backend);
    stream.start();
    await settle();
    const source = lastSource(backend);
    source.emit("open");

    source.readyState = 0; // browser is retrying by itself
    source.emit("error");
    expect(stream.getSnapshot().status).toBe("reconnecting");
    await settle();
    expect(backend.sessionChecks).toBe(1);
    expect(stream.getSnapshot().status).toBe("reconnecting");

    backend.append(2);
    backend.calls.length = 0;
    source.readyState = 1;
    source.emit("open");
    expect(stream.getSnapshot().status).toBe("open");
    await settle();
    expect(backend.calls).toEqual([{ after: 2, limit: 200 }]);
    expect(stream.getSnapshot().events.events.map((event) => event.seq)).toEqual([4, 3, 2, 1]);

    // the replayed events from Last-Event-ID are de-duplicated
    source.domain(makeEvent(3));
    source.domain(makeEvent(4));
    expect(stream.getSnapshot().events.events).toHaveLength(4);
    expect(backend.sources).toHaveLength(1);

    // a later plain open does not repeat the catch-up
    backend.calls.length = 0;
    source.emit("open");
    await settle();
    expect(backend.calls).toEqual([]);
  });

  it("goes unauthorized when the session check says the session expired", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    stream.start();
    await settle();
    const source = lastSource(backend);
    source.emit("open");
    backend.session = "expired";
    source.readyState = 2;
    source.emit("error");
    await settle();
    expect(stream.getSnapshot().status).toBe("unauthorized");
    expect(source.closed).toBe(true);

    const calls = backend.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backend.calls).toHaveLength(calls);
    expect(backend.sources).toHaveLength(1);
    source.emit("open");
    source.domain(makeEvent(9));
    expect(stream.getSnapshot().status).toBe("unauthorized");
  });

  it("recovers by hand, without a tight loop, when the browser gave up (CLOSED) and the backend is down", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    stream.start();
    await settle();
    const source = lastSource(backend);
    source.emit("open");
    backend.session = "unreachable";
    source.readyState = 2;
    source.emit("error");
    await settle();
    expect(stream.getSnapshot().status).toBe("reconnecting");
    const callsBefore = backend.calls.length;

    // backend is down: the first manual recovery fails and schedules the next one
    backend.failNext.push({ ok: false, unauthorized: false });
    await vi.advanceTimersByTimeAsync(DEFAULT_RETRY_DELAY_MS);
    expect(backend.calls).toHaveLength(callsBefore + 1);
    await vi.advanceTimersByTimeAsync(DEFAULT_RETRY_DELAY_MS - 1);
    expect(backend.calls).toHaveLength(callsBefore + 1);

    // backend is back
    backend.session = "valid";
    backend.append(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(backend.sources).toHaveLength(2);
    expect(lastSource(backend).url).toBe("/api/events/stream?after=2");
    lastSource(backend).emit("open");
    expect(stream.getSnapshot().status).toBe("open");
  });

  it("ignores events and errors from a source that was already replaced", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    stream.start();
    await settle();
    const old = lastSource(backend);
    old.emit("open");
    old.emit("resync", "{}");
    await settle();
    const fresh = lastSource(backend);
    fresh.emit("open");
    old.domain(makeEvent(50));
    old.emit("error");
    expect(stream.getSnapshot().status).toBe("open");
    expect(stream.getSnapshot().events.events.some((event) => event.seq === 50)).toBe(false);
  });
});

describe("lifecycle", () => {
  it("stop closes the source, cancels timers and silences listeners", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    const seen: string[] = [];
    stream.subscribe((snapshot) => seen.push(snapshot.status));
    stream.start();
    await settle();
    const source = lastSource(backend);
    source.emit("open");
    stream.stop();
    expect(source.closed).toBe(true);
    const emitted = seen.length;
    source.domain(makeEvent(2));
    source.emit("error");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toHaveLength(emitted);
    expect(backend.sources).toHaveLength(1);
  });

  it("stop while a retry is pending prevents the retry", async () => {
    const backend = makeBackend(1);
    backend.failNext.push({ ok: false, unauthorized: false });
    const stream = boot(backend);
    stream.start();
    await settle();
    stream.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backend.calls).toHaveLength(1);
    expect(backend.sources).toHaveLength(0);
  });

  it("can start again after stop (React StrictMode runs effects twice) without a second live stream", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    stream.start();
    stream.stop();
    stream.start();
    await settle();
    const open = backend.sources.filter((source) => !source.closed);
    expect(open).toHaveLength(1);
  });

  it("unsubscribe stops notifications", async () => {
    const backend = makeBackend(1);
    const stream = boot(backend);
    const listener = vi.fn();
    const unsubscribe = stream.subscribe(listener);
    unsubscribe();
    stream.start();
    await settle();
    expect(listener).not.toHaveBeenCalled();
  });
});
