import type { OutgoingHttpHeaders } from "node:http";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  DOMAIN_EVENT_NAME,
  EVENT_STREAM_PATH,
  EVENTS_PAGE_DEFAULT_LIMIT,
  EVENTS_PAGE_MAX_LIMIT,
  EVENTS_PAGE_PATH,
  ok,
  RESYNC_EVENT,
  STREAM_RETRY_MS,
  type ApiResult,
  type ResyncPayload,
} from "../../shared/contracts/index.js";
import type { DomainEventBus } from "../application/unitOfWork.js";
import type { EventJournal, StoredEvent } from "../infrastructure/sqlite/eventJournal.js";
import { sendError } from "./errors.js";

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_MAX_PENDING_EVENTS = 1000;
export const DEFAULT_REPLAY_BATCH_SIZE = 200;

export type EventStreamOptions = {
  /** Interval between `: hb` comment lines (ms). Default 15 s. Tests shorten it. */
  heartbeatIntervalMs?: number;
  /**
   * Max live events buffered per client while it replays or is slower than the producer. One more
   * and the stream sends `resync` and closes (events are never silently dropped). Default 1000.
   */
  maxPendingEvents?: number;
  /** Journal rows read per replay batch (1..200). Default 200. */
  replayBatchSize?: number;
  /**
   * TEST-ONLY: awaited after each replay batch is read from the journal and before it is written.
   * Lets a test hold a replay open and append events meanwhile. Never set by production code.
   */
  onReplayBatch?: (batch: readonly StoredEvent[]) => void | Promise<void>;
};

export type EventRouteOptions = {
  journal: EventJournal;
  bus: DomainEventBus;
  clock?: () => number;
  stream?: EventStreamOptions;
};

type ResolvedStreamOptions = {
  heartbeatIntervalMs: number;
  maxPendingEvents: number;
  replayBatchSize: number;
  onReplayBatch: EventStreamOptions["onReplayBatch"];
};

/** Same shape as EventsPage; events keep the server-side StoredEvent type (payload is validated JSON). */
type EventsPageResult = { events: StoredEvent[]; latestSeq: number };

const NON_NEGATIVE_INTEGER = /^\d+$/;

/** Parses a non-negative safe integer from a request string; anything else (arrays included) is null. */
function parseNonNegativeInt(raw: unknown): number | null {
  if (typeof raw !== "string" || !NON_NEGATIVE_INTEGER.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function queryOf(request: FastifyRequest): Record<string, unknown> {
  const query = request.query;
  return typeof query === "object" && query !== null ? (query as Record<string, unknown>) : {};
}

const sseMessage = (event: string, data: string, id?: number): string =>
  `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${data}\n\n`;

/** One browser connection: replay from the journal, then live events, with no gap and no duplicate. */
class EventStream {
  /** Live events not yet written. Filled from the bus subscription from the very start. */
  private readonly pending: StoredEvent[] = [];
  private lastSent = 0;
  private live = false;
  private pumping = false;
  private waitingForDrain = false;
  private done = false;
  private unsubscribe: (() => void) | undefined;
  private heartbeat: NodeJS.Timeout | undefined;

  constructor(
    private readonly request: FastifyRequest,
    private readonly res: FastifyReply["raw"],
    private readonly deps: { journal: EventJournal; bus: DomainEventBus; clock: () => number },
    private readonly options: ResolvedStreamOptions,
    private readonly onFinished: (stream: EventStream) => void,
  ) {}

  /**
   * @param cursor last seq the client has; undefined = live only (start from the current latest).
   * Resolves when the stream ended or reached the live phase's end (client gone / shutdown).
   */
  async run(cursor: number | undefined, headers: OutgoingHttpHeaders): Promise<void> {
    const { res, deps, options } = this;
    res.writeHead(200, headers);
    res.on("close", () => {
      this.finish();
    });
    res.write(`retry: ${STREAM_RETRY_MS}\n\n`);
    this.heartbeat = setInterval(() => {
      this.tick();
    }, options.heartbeatIntervalMs);
    this.heartbeat.unref();

    try {
      // Order matters (no gap): subscribe FIRST so nothing committed afterwards is missed, then
      // snapshot. Commit+publish are one synchronous step, so every event is either <= snapshot
      // (read from the journal) or delivered through the subscription; overlap is skipped by seq.
      this.unsubscribe = deps.bus.subscribe((event) => {
        this.onLive(event);
      });
      const snapshot = deps.journal.latestSeq();
      if (cursor === undefined) {
        this.lastSent = snapshot;
      } else if (cursor > snapshot) {
        // The client claims to be ahead of this journal (data directory replaced/reset): it cannot
        // be resumed incrementally.
        this.endWithResync("cursor_ahead");
        return;
      } else {
        this.lastSent = cursor;
        while (!this.done && this.lastSent < snapshot) {
          const batch = deps.journal.readAfter(this.lastSent, options.replayBatchSize);
          if (batch.length === 0) break;
          await options.onReplayBatch?.(batch);
          for (const event of batch) {
            if (this.done || event.seq > snapshot) break;
            await this.send(event);
          }
          // Rows beyond the snapshot belong to the live buffer (published after subscribing).
        }
      }
      this.live = true;
      await this.pump();
    } catch (error) {
      this.request.log.error({ err: error }, "event stream failed");
      this.destroy();
    }
  }

  /** Graceful end (server shutdown): flush what was written, then close the response. */
  shutdown(): void {
    if (this.done) return;
    this.cleanup();
    this.res.end();
  }

  private onLive(event: StoredEvent): void {
    if (this.done) return;
    if (this.pending.length >= this.options.maxPendingEvents) {
      this.endWithResync("overflow");
      return;
    }
    this.pending.push(event);
    if (this.live) {
      this.pump().catch((error: unknown) => {
        this.request.log.error({ err: error }, "event stream failed");
        this.destroy();
      });
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.done) {
        const event = this.pending.shift();
        if (event === undefined) break;
        if (event.seq <= this.lastSent) continue;
        await this.send(event);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async send(event: StoredEvent): Promise<void> {
    // NOTE: event payloads are shown to the browser; owners must never put secrets in them.
    await this.write(sseMessage(DOMAIN_EVENT_NAME, JSON.stringify(event), event.seq));
    this.lastSent = event.seq;
  }

  /** Honours backpressure: when write() reports a full buffer, wait for 'drain' (or close). */
  private async write(chunk: string): Promise<void> {
    if (this.done) return;
    if (this.res.write(chunk)) return;
    this.waitingForDrain = true;
    await new Promise<void>((resolve) => {
      const wake = () => {
        this.res.off("drain", wake);
        this.res.off("close", wake);
        resolve();
      };
      this.res.once("drain", wake);
      this.res.once("close", wake);
    });
    this.waitingForDrain = false;
  }

  private tick(): void {
    if (this.done) return;
    const session = this.request.agentSession;
    if (session !== null && this.deps.clock() >= session.expiresAt) {
      // Absolute session lifetime is enforced on open streams too; the reconnect gets a 401.
      this.shutdown();
      return;
    }
    // Skip while backpressured: a heartbeat must not pile up behind a stalled client.
    if (!this.waitingForDrain) this.res.write(": hb\n\n");
  }

  private endWithResync(reason: ResyncPayload["reason"]): void {
    if (this.done) return;
    const message = sseMessage(RESYNC_EVENT, JSON.stringify({ reason } satisfies ResyncPayload));
    this.cleanup();
    this.res.end(message);
  }

  private destroy(): void {
    if (this.done) return;
    this.cleanup();
    this.res.destroy();
  }

  /** Called when the response closed (client abort, end, destroy). Idempotent. */
  private finish(): void {
    this.cleanup();
  }

  private cleanup(): void {
    if (this.done) return;
    this.done = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.heartbeat !== undefined) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.pending.length = 0;
    this.onFinished(this);
  }
}

/**
 * Registers the read side of the event journal for the browser (session required: the global
 * session hook covers /api/*; Host/Origin/Sec-Fetch-Site guards run before it):
 * - GET /api/events/stream: SSE, see EventStream and docs/adr/0003-event-transport-sse.md.
 * - GET /api/events: JSON page for catch-up/diagnostics.
 *
 * Starting cursor of the stream: `Last-Event-ID` header, else query `after`; either must be a
 * non-negative safe integer (else 400 VALIDATION_FAILED). `after=0` replays the whole journal.
 * With NEITHER, the stream is live-only: it starts from the current latest seq (nothing replayed),
 * so a fresh page load never receives history unasked; it loads state through the API instead.
 */
export function registerEventRoutes(app: FastifyInstance, options: EventRouteOptions): void {
  const { journal, bus, clock = Date.now } = options;
  const resolved: ResolvedStreamOptions = {
    heartbeatIntervalMs: options.stream?.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
    maxPendingEvents: options.stream?.maxPendingEvents ?? DEFAULT_MAX_PENDING_EVENTS,
    replayBatchSize: Math.min(
      Math.max(1, options.stream?.replayBatchSize ?? DEFAULT_REPLAY_BATCH_SIZE),
      EVENTS_PAGE_MAX_LIMIT,
    ),
    onReplayBatch: options.stream?.onReplayBatch,
  };
  const streams = new Set<EventStream>();

  // preClose runs before the HTTP server stops accepting/draining: open streams never finish on
  // their own, so without this app.close() would wait for every browser tab.
  app.addHook("preClose", (done) => {
    for (const stream of [...streams]) stream.shutdown();
    done();
  });

  app.get(EVENTS_PAGE_PATH, (request, reply): ApiResult<EventsPageResult> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = queryOf(request);
    const after = query["after"] === undefined ? 0 : parseNonNegativeInt(query["after"]);
    const limit =
      query["limit"] === undefined ? EVENTS_PAGE_DEFAULT_LIMIT : parseNonNegativeInt(query["limit"]);
    if (after === null) {
      return sendError(request, reply, 400, "VALIDATION_FAILED", "after must be a non-negative integer");
    }
    if (limit === null || limit < 1 || limit > EVENTS_PAGE_MAX_LIMIT) {
      return sendError(
        request, reply, 400, "VALIDATION_FAILED", `limit must be an integer from 1 to ${EVENTS_PAGE_MAX_LIMIT}`,
      );
    }
    const events = journal.readAfter(after, limit);
    return ok({ events, latestSeq: journal.latestSeq() }, []);
  });

  app.get(EVENT_STREAM_PATH, (request, reply) => {
    let cursor: number | undefined;
    const lastEventId = request.headers["last-event-id"];
    if (typeof lastEventId === "string" && lastEventId !== "") {
      const parsed = parseNonNegativeInt(lastEventId);
      if (parsed === null) {
        return sendError(request, reply, 400, "VALIDATION_FAILED", "Last-Event-ID must be a non-negative integer");
      }
      cursor = parsed;
    } else {
      const after = queryOf(request)["after"];
      if (after !== undefined) {
        const parsed = parseNonNegativeInt(after);
        if (parsed === null) {
          return sendError(request, reply, 400, "VALIDATION_FAILED", "after must be a non-negative integer");
        }
        cursor = parsed;
      }
    }

    const headers: OutgoingHttpHeaders = {
      ...(reply.getHeaders() as OutgoingHttpHeaders), // security headers set by the onRequest hook
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    };
    reply.hijack();
    request.raw.socket.setNoDelay(true);
    const stream = new EventStream(
      request,
      reply.raw,
      { journal, bus, clock },
      resolved,
      (finished) => streams.delete(finished),
    );
    streams.add(stream);
    void stream.run(cursor, headers);
    return reply;
  });
}
