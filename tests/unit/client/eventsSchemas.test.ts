import { describe, expect, it } from "vitest";
import {
  eventsPageSchema,
  resyncMessageSchema,
  storedEventSchema,
} from "../../../src/client/features/events/schemas.js";
import { makeEvent } from "./eventsTestKit.js";

describe("client event schemas", () => {
  it("accepts a complete stored event and one without the optional sequence", () => {
    expect(storedEventSchema.safeParse(makeEvent(1)).success).toBe(true);
    expect(storedEventSchema.safeParse(makeEvent(2, { sequence: 7 })).success).toBe(true);
    const withoutSequence: Record<string, unknown> = { ...makeEvent(3, { sequence: 1 }) };
    delete withoutSequence["sequence"];
    expect("sequence" in withoutSequence).toBe(false);
    expect(storedEventSchema.safeParse(withoutSequence).success).toBe(true);
  });

  it.each([
    ["missing eventId", { eventId: undefined }],
    ["empty eventId", { eventId: "" }],
    ["non-ISO occurredAt", { occurredAt: "yesterday" }],
    ["negative seq", { seq: -1 }],
    ["fractional seq", { seq: 1.5 }],
    ["string seq", { seq: "3" }],
    ["negative sequence", { sequence: -2 }],
  ])("rejects a malformed event: %s", (_name, patch) => {
    expect(storedEventSchema.safeParse({ ...makeEvent(1), ...patch }).success).toBe(false);
  });

  it("rejects non-objects", () => {
    for (const value of [null, "x", 3, []]) expect(storedEventSchema.safeParse(value).success).toBe(false);
  });

  it("validates a page and rejects a page with one bad event", () => {
    expect(eventsPageSchema.safeParse({ events: [makeEvent(1)], latestSeq: 1 }).success).toBe(true);
    expect(eventsPageSchema.safeParse({ events: [], latestSeq: 0 }).success).toBe(true);
    expect(eventsPageSchema.safeParse({ events: [{ seq: 1 }], latestSeq: 1 }).success).toBe(false);
    expect(eventsPageSchema.safeParse({ events: [] }).success).toBe(false);
  });

  it("parses the resync message", () => {
    expect(resyncMessageSchema.parse({ reason: "overflow" })).toEqual({ reason: "overflow" });
    expect(resyncMessageSchema.safeParse({}).success).toBe(false);
  });
});
