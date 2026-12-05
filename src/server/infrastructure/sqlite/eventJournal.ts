import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { z } from "zod";
import { domainEventSchema, type DomainEvent } from "../../../shared/contracts/events.js";
import type { Db } from "./database.js";

/** Event as supplied by an owner module; `eventId` is generated when omitted. */
export type NewDomainEvent<T = unknown> = Omit<DomainEvent<T>, "eventId"> & { eventId?: string };

/** Persisted event; `seq` is the journal cursor (transport metadata, never owner state evidence). */
export type StoredEvent<T = unknown> = DomainEvent<T> & { seq: number };

export const MAX_READ_LIMIT = 1000;

export class InvalidEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEventError";
  }
}

export class DuplicateEventError extends Error {
  constructor(readonly eventId: string) {
    super(`event ${eventId} already exists`);
    this.name = "DuplicateEventError";
  }
}

const eventSchema = domainEventSchema(z.json());

type EventRow = {
  seq: number;
  event_id: string;
  entity_type: string;
  entity_id: string;
  event_type: string;
  occurred_at: string;
  source: string;
  correlation_id: string;
  sequence: number | null;
  payload_json: string;
};

function toStored(row: EventRow): StoredEvent {
  const event: StoredEvent = {
    seq: row.seq,
    eventId: row.event_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    eventType: row.event_type,
    occurredAt: row.occurred_at,
    source: row.source,
    correlationId: row.correlation_id,
    payload: JSON.parse(row.payload_json) as unknown,
  };
  if (row.sequence !== null) event.sequence = row.sequence;
  return event;
}

function isUniqueEventIdViolation(error: unknown): boolean {
  return (
    error instanceof Database.SqliteError &&
    error.code === "SQLITE_CONSTRAINT_UNIQUE" &&
    error.message.includes("events.event_id")
  );
}

/**
 * Append-only event journal. `append` takes the db explicitly so it can run on the connection
 * that owns the current transaction; reads use the connection given at construction.
 */
export class EventJournal {
  constructor(private readonly readDb: Db) {}

  /** Validates against the shared domainEventSchema, then inserts. Returns the stored event with its `seq`. */
  append<T>(db: Db, event: NewDomainEvent<T>): StoredEvent<T> {
    const candidate = { ...event, eventId: event.eventId ?? randomUUID() };
    const parsed = eventSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new InvalidEventError(`invalid domain event: ${z.prettifyError(parsed.error)}`);
    }
    const valid = parsed.data;
    let seq: number;
    try {
      const info = db
        .prepare(
          `INSERT INTO events
             (event_id, entity_type, entity_id, event_type, occurred_at, source, correlation_id, sequence, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          valid.eventId,
          valid.entityType,
          valid.entityId,
          valid.eventType,
          valid.occurredAt,
          valid.source,
          valid.correlationId,
          valid.sequence ?? null,
          JSON.stringify(valid.payload),
        );
      seq = Number(info.lastInsertRowid);
    } catch (error) {
      if (isUniqueEventIdViolation(error)) throw new DuplicateEventError(valid.eventId);
      throw error;
    }
    const stored: StoredEvent<T> = {
      seq,
      eventId: valid.eventId,
      entityType: valid.entityType,
      entityId: valid.entityId,
      eventType: valid.eventType,
      occurredAt: valid.occurredAt,
      source: valid.source,
      correlationId: valid.correlationId,
      payload: event.payload,
    };
    if (valid.sequence !== undefined) stored.sequence = valid.sequence;
    return stored;
  }

  /** Events with seq strictly greater than `cursor`, ascending, at most `limit` (capped at MAX_READ_LIMIT). */
  readAfter(cursor: number, limit: number): StoredEvent[] {
    if (!Number.isInteger(cursor) || cursor < 0) throw new RangeError("cursor must be an integer >= 0");
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be an integer >= 1");
    const rows = this.readDb
      .prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?")
      .all(cursor, Math.min(limit, MAX_READ_LIMIT)) as EventRow[];
    return rows.map(toStored);
  }

  /** Highest assigned seq, or 0 when the journal is empty. */
  latestSeq(): number {
    const row = this.readDb.prepare("SELECT MAX(seq) AS seq FROM events").get() as { seq: number | null };
    return row.seq ?? 0;
  }
}
