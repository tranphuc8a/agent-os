import { z } from "zod";

/** Operation names are `<area>.<verb>`; they are the allow-list keys of POST /api/commands/:operation. */
export const OPERATION_NAME_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/;

/**
 * `system.ping` is a SKELETON / DIAGNOSTIC command. It exists to exercise and demonstrate the
 * browser -> API -> SQLite -> event journal -> bus path with idempotent replay; it carries no
 * business meaning and is kept on purpose as the end-to-end smoke path.
 */
export const SYSTEM_PING = "system.ping";

export const PING_NOTE_MAX_LENGTH = 200;

export const pingPayloadSchema = z.strictObject({
  note: z.string().max(PING_NOTE_MAX_LENGTH).optional(),
});

export type PingPayload = z.infer<typeof pingPayloadSchema>;

export const pingDataSchema = z.object({
  pingId: z.uuid(),
  eventId: z.string().min(1),
  /** Journal cursor of the SystemPinged event (transport metadata, not owner state evidence). */
  seq: z.number().int().positive(),
});

export type PingData = z.infer<typeof pingDataSchema>;
