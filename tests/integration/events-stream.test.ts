import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DOMAIN_EVENT_NAME,
  RESYNC_EVENT,
  apiResultSchema,
  eventsPageSchema,
  storedEventSchema,
  type ApiResult,
} from "../../src/shared/contracts/index.js";
import type { NewDomainEvent, StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { HOST_HEADER, startHarness, type Auth, type Harness, type HarnessOptions } from "./helpers/harness.js";
import type { SseClient } from "./helpers/sse.js";

let harness: Harness | undefined;
const clients: SseClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await harness?.close();
  harness = undefined;
});

async function setup(options: HarnessOptions = {}): Promise<{ h: Harness; auth: Auth }> {
  const h = await startHarness(options);
  harness = h;
  return { h, auth: await h.login() };
}

async function open(h: Harness, auth: Auth | null, path?: string, headers?: Record<string, string>) {
  const client = await h.stream({ auth, ...(path === undefined ? {} : { path }), ...(headers === undefined ? {} : { headers }) });
  clients.push(client);
  return client;
}

/** Appends one ping through the real command pipeline; returns the committed seq. */
async function ping(h: Harness, auth: Auth, note?: string): Promise<number> {
  const res = await h.post(auth, "system.ping", {
    commandId: randomUUID(),
    correlationId: randomUUID(),
    payload: note === undefined ? {} : { note },
  });
  expect(res.statusCode).toBe(200);
  return res.json<{ data: { seq: number } }>().data.seq;
}

function bigEvent(i: number, size: number): NewDomainEvent {
  return {
    entityType: "test",
    entityId: randomUUID(),
    eventType: "TestBig",
    occurredAt: new Date().toISOString(),
    source: "test.owner",
    correlationId: randomUUID(),
    payload: { i, filler: "x".repeat(size) },
  };
}

/** seq of every domain message, read from the SSE `id:` field (cheap; the id equals the event seq). */
const seqs = (client: SseClient) =>
  client.messages.filter((m) => m.event === DOMAIN_EVENT_NAME).map((m) => Number(m.id));

describe("security", () => {
  it("rejects the stream and the JSON page without a session (401 envelope)", async () => {
    const { h } = await setup();
    const stream = await open(h, null);
    expect(stream.status).toBe(401);
    expect(stream.headers["content-type"]).toContain("application/json");
    await stream.untilEnded();
    const parsed = JSON.parse(stream.body) as ApiResult<never>;
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.code).toBe("SESSION_REQUIRED");

    const page = await h.app.inject({ method: "GET", url: "/api/events", headers: { host: HOST_HEADER } });
    expect(page.statusCode).toBe(401);
  });

  it("keeps the Host and Sec-Fetch-Site guards in front of the stream", async () => {
    const { h, auth } = await setup();
    const badHost = await h.stream({ auth, headers: { host: "evil.example:80" } });
    clients.push(badHost);
    expect(badHost.status).toBe(403);
    const crossSite = await open(h, auth, undefined, { "sec-fetch-site": "cross-site" });
    expect(crossSite.status).toBe(403);
    const page = await h.app.inject({
      method: "GET",
      url: "/api/events",
      headers: { host: HOST_HEADER, cookie: auth.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(page.statusCode).toBe(403);
  });
});

describe("cursor validation", () => {
  it.each([
    ["abc"],
    ["-1"],
    ["1.5"],
    ["1e3"],
    [""],
    ["9007199254740993"],
  ])("rejects after=%j with a 400 VALIDATION_FAILED envelope", async (value) => {
    const { h, auth } = await setup();
    const stream = await open(h, auth, `/api/events/stream?after=${encodeURIComponent(value)}`);
    expect(stream.status).toBe(400);
    await stream.untilEnded();
    const parsed = JSON.parse(stream.body) as ApiResult<never>;
    expect(parsed).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED", source: "http" } });
  });

  it("rejects a repeated after, an invalid Last-Event-ID and bad page parameters", async () => {
    const { h, auth } = await setup();
    const repeated = await open(h, auth, "/api/events/stream?after=1&after=2");
    expect(repeated.status).toBe(400);
    const header = await open(h, auth, undefined, { "last-event-id": "nope" });
    expect(header.status).toBe(400);
    for (const query of ["after=x", "after=-1", "limit=0", "limit=201", "limit=abc", "limit=1&limit=2"]) {
      const res = await h.app.inject({
        method: "GET",
        url: `/api/events?${query}`,
        headers: { host: HOST_HEADER, cookie: auth.cookie },
      });
      expect(res.statusCode, query).toBe(400);
      expect(res.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
  });
});

describe("GET /api/events", () => {
  it("returns a page after a cursor with latestSeq, in order, validated by the shared schema", async () => {
    const { h, auth } = await setup();
    for (let i = 0; i < 5; i += 1) await ping(h, auth, `n${i}`);
    const get = (query: string) =>
      h.app.inject({ method: "GET", url: `/api/events${query}`, headers: { host: HOST_HEADER, cookie: auth.cookie } });
    const schema = apiResultSchema(eventsPageSchema);

    const all = schema.parse((await get("")).json());
    if (!all.ok) throw new Error("expected ok");
    expect(all.data.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(all.data.latestSeq).toBe(5);
    expect(all.evidence).toEqual([]);

    const page = schema.parse((await get("?after=2&limit=2")).json());
    if (!page.ok) throw new Error("expected ok");
    expect(page.data.events.map((e) => e.seq)).toEqual([3, 4]);
    expect(page.data.latestSeq).toBe(5);

    const empty = schema.parse((await get("?after=5")).json());
    if (!empty.ok) throw new Error("expected ok");
    expect(empty.data).toEqual({ events: [], latestSeq: 5 });
    expect((await get("")).headers["cache-control"]).toBe("no-store");
  });
});

describe("stream wire format", () => {
  it("sets the SSE headers, announces retry, and emits the exact message format", async () => {
    const { h, auth } = await setup();
    const stream = await open(h, auth);
    expect(stream.status).toBe(200);
    expect(stream.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(stream.headers["cache-control"]).toBe("no-cache, no-transform");
    expect(stream.headers["connection"]).toBe("keep-alive");
    expect(stream.headers["x-accel-buffering"]).toBe("no");
    expect(stream.headers["x-content-type-options"]).toBe("nosniff"); // security hooks still apply
    await stream.until(() => stream.raw.startsWith("retry: 3000\n\n"), "retry line");
    expect(stream.retry).toBe(3000);

    const seq = await ping(h, auth, "hello");
    await stream.untilMessages(1);
    const message = stream.messages[0];
    expect(message).toMatchObject({ id: String(seq), event: DOMAIN_EVENT_NAME });
    expect(stream.raw).toBe(`retry: 3000\n\nid: ${seq}\nevent: domain\ndata: ${message?.data}\n\n`);
    expect(message?.data).not.toContain("\n");
    const event = storedEventSchema.parse(JSON.parse(message?.data ?? ""));
    expect(event).toMatchObject({
      seq,
      entityType: "system",
      eventType: "SystemPinged",
      source: "system.diagnostics",
      payload: { note: "hello" },
    });
  });

  it("without a cursor streams live only (history is not replayed)", async () => {
    const { h, auth } = await setup();
    await ping(h, auth);
    await ping(h, auth);
    const stream = await open(h, auth);
    await stream.until(() => stream.retry === 3000, "open");
    const seq = await ping(h, auth);
    await stream.untilMessages(1);
    expect(seqs(stream)).toEqual([seq]);
    expect(seq).toBe(3);
  });
});

describe("replay and resume", () => {
  it("replays everything for after=0 and then continues live", async () => {
    const { h, auth } = await setup();
    await ping(h, auth);
    await ping(h, auth);
    await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=0");
    await stream.untilMessages(3);
    expect(seqs(stream)).toEqual([1, 2, 3]);
    await ping(h, auth);
    await stream.untilMessages(4);
    expect(seqs(stream)).toEqual([1, 2, 3, 4]);
  });

  it("replays only events after the given cursor", async () => {
    const { h, auth } = await setup();
    for (let i = 0; i < 4; i += 1) await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=2");
    await stream.untilMessages(2);
    expect(seqs(stream)).toEqual([3, 4]);
  });

  it("resumes from Last-Event-ID, which wins over ?after", async () => {
    const { h, auth } = await setup();
    for (let i = 0; i < 4; i += 1) await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=0", { "last-event-id": "3" });
    await stream.untilMessages(1);
    const seq = await ping(h, auth);
    await stream.untilMessages(2);
    expect(seqs(stream)).toEqual([4, seq]);
  });

  it("replays across several batches in order without duplicates", async () => {
    const { h, auth } = await setup({ app: { eventStream: { replayBatchSize: 3 } } });
    for (let i = 0; i < 10; i += 1) await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=0");
    await stream.untilMessages(10);
    expect(seqs(stream)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("delivers events appended during a paused replay exactly once and in order", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const firstBatch = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let batches = 0;
    const { h, auth } = await setup({
      app: {
        eventStream: {
          replayBatchSize: 2,
          onReplayBatch: async () => {
            batches += 1;
            if (batches === 1) {
              reached();
              await gate;
            }
          },
        },
      },
    });
    for (let i = 0; i < 5; i += 1) await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=0");
    await firstBatch; // replay is now held after reading rows 1-2
    const live = [await ping(h, auth), await ping(h, auth)]; // seq 6, 7: committed while replaying
    expect(live).toEqual([6, 7]);
    expect(stream.messages).toEqual([]); // nothing written yet: replay is paused
    release();
    await stream.untilMessages(7);
    expect(seqs(stream)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // Still exactly once after more live traffic.
    const next = await ping(h, auth);
    await stream.untilMessages(8);
    expect(seqs(stream)).toEqual([1, 2, 3, 4, 5, 6, 7, next]);
  });

  it("does not duplicate an event that is both in the journal snapshot and the live buffer", async () => {
    // Commit between subscribe and snapshot: simulate by appending right as the hook runs for the
    // only batch; the event has seq > snapshot only if appended after the snapshot, so also append
    // BEFORE the stream connects and rely on the buffer/journal overlap rules via seq filtering.
    let reached: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { h, auth } = await setup({
      app: { eventStream: { replayBatchSize: 200, onReplayBatch: async () => { reached(); await gate; } } },
    });
    await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=0");
    await held;
    await ping(h, auth); // seq 2 > snapshot: only via the live buffer
    release();
    await stream.untilMessages(2);
    await ping(h, auth);
    await stream.untilMessages(3);
    expect(seqs(stream)).toEqual([1, 2, 3]);
  });
});

describe("heartbeat", () => {
  it("emits `: hb` comment lines on the configured interval", async () => {
    const { h, auth } = await setup({ app: { eventStream: { heartbeatIntervalMs: 25 } } });
    const stream = await open(h, auth);
    await stream.until(() => stream.comments.filter((c) => c === "hb").length >= 2, "two heartbeats");
    expect(stream.raw).toContain("\n: hb\n\n");
    expect(stream.messages).toEqual([]); // heartbeats are comments, not events
  });
});

describe("resync", () => {
  it("sends resync and closes when the live buffer overflows (no silent drop)", async () => {
    let reached: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { h, auth } = await setup({
      app: {
        eventStream: {
          maxPendingEvents: 2,
          replayBatchSize: 1,
          onReplayBatch: async () => {
            reached();
            await gate;
          },
        },
      },
    });
    await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=0");
    await held;
    await ping(h, auth);
    await ping(h, auth);
    expect(stream.messages).toEqual([]);
    await ping(h, auth); // third live event exceeds the cap of 2
    await stream.untilEnded();
    release();
    expect(stream.raw).toBe('retry: 3000\n\nevent: resync\ndata: {"reason":"overflow"}\n\n');
    expect(stream.messages).toEqual([{ id: undefined, event: RESYNC_EVENT, data: '{"reason":"overflow"}' }]);
  });

  it("sends resync cursor_ahead when the cursor is beyond the journal", async () => {
    const { h, auth } = await setup();
    await ping(h, auth);
    const stream = await open(h, auth, "/api/events/stream?after=999");
    await stream.untilEnded();
    expect(stream.messages).toEqual([{ id: undefined, event: "resync", data: '{"reason":"cursor_ahead"}' }]);
  });
});

describe("backpressure", () => {
  it("stops reading the journal while the client is not draining, then delivers everything in order", async () => {
    const { h, auth } = await setup({ app: { eventStream: { replayBatchSize: 2 } } });
    const total = 40;
    for (let i = 0; i < total; i += 1) {
      withTransaction(h.container, (tx) => tx.appendEvent(bigEvent(i, 1_000_000)));
    }
    const readAfter = vi.spyOn(h.container.journal, "readAfter");
    const stream = await open(h, auth, "/api/events/stream?after=0");
    stream.pause();
    await new Promise((resolve) => setTimeout(resolve, 400));
    // 40 rows / batch 2 = 20 batches if the server ignored write() === false.
    expect(readAfter.mock.calls.length).toBeLessThan(total / 2);
    expect(stream.ended).toBe(false);
    stream.resume();
    await stream.untilMessages(total, 15_000);
    expect(seqs(stream)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  }, 30_000);
});

describe("lifecycle", () => {
  it("unsubscribes from the bus and stops its timers when the client goes away", async () => {
    const { h, auth } = await setup({ app: { eventStream: { heartbeatIntervalMs: 20 } } });
    const unsubscribed: boolean[] = [];
    const original = h.container.bus.subscribe.bind(h.container.bus);
    vi.spyOn(h.container.bus, "subscribe").mockImplementation((listener) => {
      const stop = original(listener);
      const index = unsubscribed.push(false) - 1;
      return () => {
        unsubscribed[index] = true;
        stop();
      };
    });
    const stream = await open(h, auth);
    await stream.until(() => stream.retry === 3000, "open");
    await vi.waitFor(() => expect(unsubscribed).toEqual([false]));
    stream.close();
    await vi.waitFor(() => expect(unsubscribed).toEqual([true]));
    // The server keeps working for others.
    const second = await open(h, auth);
    await ping(h, auth);
    await second.untilMessages(1);
  });

  it("app.close() ends every open stream and resolves quickly", async () => {
    const { h, auth } = await setup();
    const a = await open(h, auth);
    const b = await open(h, auth, "/api/events/stream?after=0");
    await a.until(() => a.retry === 3000, "open a");
    await b.until(() => b.retry === 3000, "open b");
    const started = Date.now();
    await h.close();
    expect(Date.now() - started).toBeLessThan(2000);
    await a.untilEnded();
    await b.untilEnded();
    expect(a.ended && b.ended).toBe(true);
  });

  it("ends an open stream once the session's absolute lifetime has passed", async () => {
    let now = 1_000_000;
    const { h, auth } = await setup({
      app: { clock: () => now, sessionTtl: { absoluteMs: 60_000 }, eventStream: { heartbeatIntervalMs: 20 } },
    });
    const stream = await open(h, auth);
    await stream.until(() => stream.comments.includes("hb"), "heartbeat");
    now += 61_000;
    await stream.untilEnded();
    expect(stream.ended).toBe(true);
  });
});

describe("payloads", () => {
  it("streams events appended by other owners (not only commands) after commit", async () => {
    const { h, auth } = await setup();
    const stream = await open(h, auth);
    await stream.until(() => stream.retry === 3000, "open");
    const stored: StoredEvent[] = [];
    withTransaction(h.container, (tx) => stored.push(tx.appendEvent(bigEvent(1, 10))));
    await stream.untilMessages(1);
    expect(JSON.parse(stream.messages[0]?.data ?? "")).toEqual(stored[0]);
  });
});
