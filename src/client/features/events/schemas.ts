import { z } from "zod";

/**
 * Client-side mirror of the event-stream contract (ADR 0003). Kept local on purpose: the browser
 * validates everything that arrives over SSE or JSON before it reaches state.
 * `entityId` / `correlationId` are only required to be non-empty here; the server already
 * guarantees UUIDs and a stricter client check would hide events instead of showing them.
 */
export const storedEventSchema = z.object({
  eventId: z.string().min(1),
  entityType: z.string(),
  entityId: z.string().min(1),
  eventType: z.string().min(1),
  occurredAt: z.iso.datetime(),
  source: z.string(),
  correlationId: z.string().min(1),
  sequence: z.number().int().nonnegative().optional(),
  payload: z.unknown(),
  /** Journal cursor: strictly increasing, used as SSE `id:` and for `after=`. */
  seq: z.number().int().nonnegative(),
});

export type StoredEvent = z.infer<typeof storedEventSchema>;

/** Data of `GET /api/events?after=&limit=`. */
export const eventsPageSchema = z.object({
  events: z.array(storedEventSchema),
  latestSeq: z.number().int().nonnegative(),
});

export type EventsPage = z.infer<typeof eventsPageSchema>;

/** Data of the SSE `resync` message (the server closes the stream right after). */
export const resyncMessageSchema = z.object({
  reason: z.string(),
});

export type ResyncMessage = z.infer<typeof resyncMessageSchema>;
