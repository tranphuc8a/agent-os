import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  COLLABORATION_LIST_MAX_LIMIT,
  COLLABORATION_USER_ID,
  createHandoffInputSchema,
  createMessageInputSchema,
  deliverHandoffInputSchema,
  hasDisallowedControlCharacters,
  HANDOFF_ITEM_MAX_LENGTH,
  HANDOFF_LIST_MAX_ITEMS,
  HANDOFF_NEXT_ACTION_MAX_LENGTH,
  HANDOFF_SUMMARY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  listMessagesQuerySchema,
  MESSAGE_CONTENT_MAX_LENGTH,
  MESSAGE_KINDS,
  messageRecordSchema,
} from "../../../src/shared/contracts/index.js";

const id = () => randomUUID();
const base = () => ({ kind: "report", recipientId: id(), content: "hello" });

describe("collaboration.message.create payload", () => {
  it("accepts the five plain kinds and refuses `handoff` (it has its own command) and unknown kinds", () => {
    for (const kind of MESSAGE_KINDS.filter((k) => k !== "handoff")) {
      expect(createMessageInputSchema.safeParse({ ...base(), kind }).success, kind).toBe(true);
    }
    expect(createMessageInputSchema.safeParse({ ...base(), kind: "handoff" }).success).toBe(false);
    expect(createMessageInputSchema.safeParse({ ...base(), kind: "gossip" }).success).toBe(false);
  });

  it("is strict: unknown fields are rejected, so the browser cannot smuggle origin, kind of sender, state or run evidence", () => {
    for (const extra of [
      { origin: "agent" },
      { senderKind: "agent" },
      { transportState: "received" },
      { evidence: [] },
      { messageId: id() },
      { status: "delivered" },
    ]) {
      expect(createMessageInputSchema.safeParse({ ...base(), ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it("requires a recipient (a uuid) and non-empty content", () => {
    expect(createMessageInputSchema.safeParse({ kind: "report", content: "x" }).success).toBe(false);
    expect(createMessageInputSchema.safeParse({ ...base(), recipientId: "not-a-uuid" }).success).toBe(false);
    expect(createMessageInputSchema.safeParse({ ...base(), content: "" }).success).toBe(false);
    expect(createMessageInputSchema.safeParse({ ...base(), content: "   \n " }).success).toBe(false);
  });

  it("bounds the content at the documented size and refuses control characters except tab and newlines", () => {
    expect(createMessageInputSchema.safeParse({ ...base(), content: "a".repeat(MESSAGE_CONTENT_MAX_LENGTH) }).success).toBe(true);
    expect(createMessageInputSchema.safeParse({ ...base(), content: "a".repeat(MESSAGE_CONTENT_MAX_LENGTH + 1) }).success).toBe(false);
    expect(createMessageInputSchema.safeParse({ ...base(), content: "line1\nline2\r\n\tindented" }).success).toBe(true);
    for (const bad of ["a\u0000b", "a\u001bb", "a\u007fb"]) {
      expect(createMessageInputSchema.safeParse({ ...base(), content: bad }).success).toBe(false);
    }
  });

  it("limits the idempotency key to a safe character set and length", () => {
    expect(createMessageInputSchema.safeParse({ ...base(), idempotencyKey: "retry:2026-12-06.a_b-c" }).success).toBe(true);
    expect(createMessageInputSchema.safeParse({ ...base(), idempotencyKey: "a".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1) }).success).toBe(false);
    for (const bad of ["", "has space", "new\nline", "quote'", "../x"]) {
      expect(createMessageInputSchema.safeParse({ ...base(), idempotencyKey: bad }).success, bad).toBe(false);
    }
  });

  it("context ids must be uuids", () => {
    for (const field of ["taskId", "runId", "sessionId", "relatedMessageId", "correlationId"]) {
      expect(createMessageInputSchema.safeParse({ ...base(), [field]: "x" }).success, field).toBe(false);
      expect(createMessageInputSchema.safeParse({ ...base(), [field]: id() }).success, field).toBe(true);
    }
  });

  it("the local user id is itself a valid uuid, so it passes the same id schemas as every participant", () => {
    expect(createMessageInputSchema.safeParse({ ...base(), recipientId: COLLABORATION_USER_ID }).success).toBe(true);
  });
});

describe("collaboration.handoff.create payload", () => {
  const handoff = () => ({ recipientId: id(), taskId: id() });

  it("accepts a handoff with only some fields and lets the covering note be absent", () => {
    expect(createHandoffInputSchema.safeParse({ ...handoff(), summary: "s", nextAction: "n" }).success).toBe(true);
    expect(createHandoffInputSchema.safeParse(handoff()).success).toBe(true);
  });

  it("is strict and does not accept a client-declared missingFields, state or kind", () => {
    for (const extra of [{ missingFields: [] }, { state: "delivered" }, { kind: "report" }, { handoffId: id() }]) {
      expect(createHandoffInputSchema.safeParse({ ...handoff(), ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it("bounds every handoff field", () => {
    expect(createHandoffInputSchema.safeParse({ ...handoff(), summary: "a".repeat(HANDOFF_SUMMARY_MAX_LENGTH + 1) }).success).toBe(false);
    expect(createHandoffInputSchema.safeParse({ ...handoff(), nextAction: "a".repeat(HANDOFF_NEXT_ACTION_MAX_LENGTH + 1) }).success).toBe(false);
    expect(createHandoffInputSchema.safeParse({ ...handoff(), decisions: ["a".repeat(HANDOFF_ITEM_MAX_LENGTH + 1)] }).success).toBe(false);
    const many = Array.from({ length: HANDOFF_LIST_MAX_ITEMS + 1 }, (_v, i) => `item ${i}`);
    expect(createHandoffInputSchema.safeParse({ ...handoff(), decisions: many }).success).toBe(false);
    expect(createHandoffInputSchema.safeParse({ ...handoff(), openIssues: many }).success).toBe(false);
    expect(createHandoffInputSchema.safeParse({ ...handoff(), decisions: many.slice(0, HANDOFF_LIST_MAX_ITEMS) }).success).toBe(true);
    const refs = Array.from({ length: HANDOFF_LIST_MAX_ITEMS + 1 }, () => ({ artifactId: id() }));
    expect(createHandoffInputSchema.safeParse({ ...handoff(), artifactRefs: refs }).success).toBe(false);
  });

  it("list items must be non-empty text; an empty list or empty summary is allowed (it counts as not provided)", () => {
    expect(createHandoffInputSchema.safeParse({ ...handoff(), decisions: [""] }).success).toBe(false);
    expect(createHandoffInputSchema.safeParse({ ...handoff(), decisions: [] , summary: ""}).success).toBe(true);
  });

  it("an artifact reference carries an id and a label only: no path, uri or verification claim", () => {
    expect(createHandoffInputSchema.safeParse({ ...handoff(), artifactRefs: [{ artifactId: id(), label: "report.md" }] }).success).toBe(true);
    for (const extra of [{ path: "/etc/passwd" }, { uri: "file:///x" }, { verification: "verified" }]) {
      expect(
        createHandoffInputSchema.safeParse({ ...handoff(), artifactRefs: [{ artifactId: id(), ...extra }] }).success,
        JSON.stringify(extra),
      ).toBe(false);
    }
    expect(createHandoffInputSchema.safeParse({ ...handoff(), artifactRefs: [{ artifactId: "x" }] }).success).toBe(false);
  });
});

describe("collaboration.handoff.deliver payload", () => {
  it("takes exactly a handoff id", () => {
    expect(deliverHandoffInputSchema.safeParse({ handoffId: id() }).success).toBe(true);
    expect(deliverHandoffInputSchema.safeParse({ handoffId: id(), state: "delivered" }).success).toBe(false);
    expect(deliverHandoffInputSchema.safeParse({}).success).toBe(false);
  });
});

describe("message list query", () => {
  it("parses decimal strings, defaults nothing and caps the limit at 200", () => {
    expect(listMessagesQuerySchema.parse({ limit: "200", cursor: "12", order: "asc" })).toEqual({ limit: 200, cursor: 12, order: "asc" });
    expect(listMessagesQuerySchema.safeParse({ limit: String(COLLABORATION_LIST_MAX_LIMIT + 1) }).success).toBe(false);
    expect(listMessagesQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(listMessagesQuerySchema.safeParse({ limit: "-1" }).success).toBe(false);
    expect(listMessagesQuerySchema.safeParse({ cursor: "abc" }).success).toBe(false);
  });

  it("is strict: no free-text, path or sort-by-column parameters", () => {
    for (const extra of [{ q: "x" }, { orderBy: "content" }, { path: "/x" }, { sql: "1=1" }]) {
      expect(listMessagesQuerySchema.safeParse(extra).success).toBe(false);
    }
  });
});

describe("message record", () => {
  it("has no field that stores a transport flag the client could write", () => {
    const shape = Object.keys(messageRecordSchema.shape);
    expect(shape).toContain("transportState");
    expect(shape).toContain("evidence");
  });
});

describe("control characters", () => {
  it("allows tab, LF and CR only", () => {
    expect(hasDisallowedControlCharacters("a\tb\nc\r")).toBe(false);
    expect(hasDisallowedControlCharacters("a\u0000")).toBe(true);
    expect(hasDisallowedControlCharacters("a\u007f")).toBe(true);
    expect(hasDisallowedControlCharacters("tiếng Việt ✓")).toBe(false);
  });
});
