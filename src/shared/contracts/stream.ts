import { z } from "zod";
import { domainEventSchema } from "./events.js";

/**
 * Event stream and catch-up contract (ADR 0003, contracts.md "Event-stream semantics").
 *
 * SECURITY: event payloads are shown to the browser. Owners must never put secrets (tokens,
 * credentials, cookies, raw environment) in an event payload.
 */

/** SSE endpoint: `GET /api/events/stream[?after=<seq>]`, resumable with the `Last-Event-ID` header. */
export const EVENT_STREAM_PATH = "/api/events/stream";
/** JSON catch-up endpoint: `GET /api/events?after=<seq>&limit=<1..200>`. */
export const EVENTS_PAGE_PATH = "/api/events";

/** SSE `event:` name of every persisted domain event; the SSE `id:` is the journal `seq`. */
export const DOMAIN_EVENT_NAME = "domain";
/**
 * SSE `event:` name telling the client its position can no longer be served incrementally. The
 * server closes the stream right after it; the client must reload state from the API and then
 * reconnect with an explicit `after`.
 */
export const RESYNC_EVENT = "resync";

/** Reconnect delay (ms) announced to EventSource via the initial `retry:` field. */
export const STREAM_RETRY_MS = 3000;
export const EVENTS_PAGE_DEFAULT_LIMIT = 100;
export const EVENTS_PAGE_MAX_LIMIT = 200;

/** Persisted event as sent to the browser; `seq` is the journal cursor (transport metadata only). */
export const storedEventSchema = domainEventSchema(z.json()).extend({
  seq: z.number().int().positive(),
});
export type StoredEventDto = z.infer<typeof storedEventSchema>;

export const eventsPageSchema = z.object({
  events: z.array(storedEventSchema),
  /** Highest seq in the journal at read time (0 when empty); `events` may stop earlier (limit). */
  latestSeq: z.number().int().nonnegative(),
});
export type EventsPage = z.infer<typeof eventsPageSchema>;

/** `overflow`: the client was too slow and live events were not buffered; `cursor_ahead`: the cursor is beyond the journal. */
export const resyncPayloadSchema = z.object({
  reason: z.enum(["overflow", "cursor_ahead"]),
});
export type ResyncPayload = z.infer<typeof resyncPayloadSchema>;
