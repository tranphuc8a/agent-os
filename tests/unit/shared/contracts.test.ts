import { randomUUID } from "node:crypto";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  apiRequestSchema,
  apiResultSchema,
  domainEventSchema,
  errorEnvelopeSchema,
  evidenceRefSchema,
  fail,
  ok,
  type ApiResult,
  type DomainEvent,
  type ErrorEnvelope,
} from "../../../src/shared/contracts/index.js";

const now = "2026-12-01T10:00:00.000Z";

const error: ErrorEnvelope = {
  code: "NOT_FOUND",
  message: "missing",
  source: "test",
  retryable: false,
  correlationId: randomUUID(),
};

describe("ok / fail", () => {
  it("builds a success envelope with the given evidence", () => {
    expect(ok({ n: 1 }, [])).toEqual({ ok: true, data: { n: 1 }, evidence: [] });
  });

  it("builds a failure envelope", () => {
    expect(fail(error)).toEqual({ ok: false, error });
  });
});

describe("evidenceRefSchema", () => {
  it("accepts every status and an optional eventId", () => {
    for (const status of ["verified", "pending", "unknown"]) {
      expect(
        evidenceRefSchema.safeParse({ source: "s", occurredAt: now, status }).success,
      ).toBe(true);
    }
    expect(
      evidenceRefSchema.safeParse({
        source: "s",
        occurredAt: now,
        status: "verified",
        eventId: randomUUID(),
      }).success,
    ).toBe(true);
  });

  it("rejects unknown status, non-UTC timestamps and empty event ids", () => {
    const base = { source: "s", occurredAt: now, status: "verified" };
    expect(evidenceRefSchema.safeParse({ ...base, status: "done" }).success).toBe(false);
    expect(
      evidenceRefSchema.safeParse({ ...base, occurredAt: "2026-12-01T10:00:00+07:00" }).success,
    ).toBe(false);
    expect(evidenceRefSchema.safeParse({ ...base, eventId: "" }).success).toBe(false);
    expect(evidenceRefSchema.safeParse({ ...base, eventId: "evt-1" }).success).toBe(true);
  });
});

describe("errorEnvelopeSchema", () => {
  it("accepts a valid envelope with optional entityId", () => {
    expect(errorEnvelopeSchema.parse({ ...error, entityId: randomUUID() }).code).toBe(
      "NOT_FOUND",
    );
  });

  it("requires retryable and a UUID correlationId", () => {
    expect(errorEnvelopeSchema.safeParse({ ...error, retryable: undefined }).success).toBe(false);
    expect(errorEnvelopeSchema.safeParse({ ...error, correlationId: "abc" }).success).toBe(false);
  });
});

describe("apiRequestSchema", () => {
  const schema = apiRequestSchema(z.object({ name: z.string() }));

  it("parses a request and validates the payload", () => {
    const request = { commandId: randomUUID(), correlationId: randomUUID(), payload: { name: "a" } };
    expect(schema.parse(request)).toEqual(request);
    expect(schema.safeParse({ ...request, payload: { name: 1 } }).success).toBe(false);
    expect(schema.safeParse({ ...request, commandId: "nope" }).success).toBe(false);
  });

  it("rejects unknown keys", () => {
    const request = { commandId: randomUUID(), correlationId: randomUUID(), payload: { name: "a" } };
    expect(schema.safeParse({ ...request, extra: 1 }).success).toBe(false);
  });
});

describe("apiResultSchema", () => {
  const schema = apiResultSchema(z.object({ n: z.number() }));

  it("parses success and failure branches into ApiResult<T>", () => {
    const success = schema.parse(ok({ n: 1 }, [{ source: "s", occurredAt: now, status: "pending" }]));
    expectTypeOf(success).toExtend<ApiResult<{ n: number }>>();
    expect(success.ok).toBe(true);
    expect(schema.parse(fail(error)).ok).toBe(false);
  });

  it("rejects a success envelope without evidence or with bad data", () => {
    expect(schema.safeParse({ ok: true, data: { n: 1 } }).success).toBe(false);
    expect(schema.safeParse(ok({ n: "1" }, [])).success).toBe(false);
    expect(schema.safeParse({ ok: false }).success).toBe(false);
  });
});

describe("domainEventSchema", () => {
  const schema = domainEventSchema(z.object({ title: z.string() }));
  const event: DomainEvent<{ title: string }> = {
    eventId: randomUUID(),
    entityType: "task",
    entityId: randomUUID(),
    eventType: "task.created",
    occurredAt: now,
    source: "tasks",
    correlationId: randomUUID(),
    payload: { title: "t" },
  };

  it("parses with and without sequence", () => {
    expect(schema.parse(event)).toEqual(event);
    expect(schema.parse({ ...event, sequence: 3 }).sequence).toBe(3);
  });

  it("accepts a non-UUID eventId but requires a UUID entityId", () => {
    expect(schema.safeParse({ ...event, eventId: "evt-42" }).success).toBe(true);
    expect(schema.safeParse({ ...event, eventId: "" }).success).toBe(false);
    expect(schema.safeParse({ ...event, entityId: "task-1" }).success).toBe(false);
  });

  it("rejects negative sequence and bad payload", () => {
    expect(schema.safeParse({ ...event, sequence: -1 }).success).toBe(false);
    expect(schema.safeParse({ ...event, payload: {} }).success).toBe(false);
  });
});
