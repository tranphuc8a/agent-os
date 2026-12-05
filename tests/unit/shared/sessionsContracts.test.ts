import { describe, expect, it } from "vitest";
import {
  archiveSessionPayloadSchema,
  continueSessionPayloadSchema,
  listSessionsQuerySchema,
  renameSessionPayloadSchema,
  sessionOutputQuerySchema,
  sessionSchema,
  startSessionPayloadSchema,
  stopSessionPayloadSchema,
  SESSION_ERROR_CODES,
  SESSION_PROMPT_MAX_LENGTH,
} from "../../../src/shared/contracts/index.js";

const id = "0b8b6a4e-5d1e-4c55-9a9e-3f3f0e1f7a10";

describe("session command payloads", () => {
  it("start: accepts the CreateSessionInput fields plus initialPrompt", () => {
    const parsed = startSessionPayloadSchema.safeParse({
      runtimeId: "rt",
      agentId: id,
      projectId: id,
      taskId: id,
      initialPrompt: "hello",
    });
    expect(parsed.success).toBe(true);
  });

  it("start: unknown fields (cwd, command, path) are rejected, not ignored", () => {
    for (const extra of [{ cwd: "/etc" }, { command: "rm" }, { path: "/x" }, { sessionId: id }]) {
      expect(startSessionPayloadSchema.safeParse({ runtimeId: "rt", ...extra }).success).toBe(false);
    }
  });

  it("start: the initial prompt is 1..20000 characters", () => {
    expect(startSessionPayloadSchema.safeParse({ runtimeId: "rt", initialPrompt: "" }).success).toBe(false);
    expect(startSessionPayloadSchema.safeParse({ runtimeId: "rt", initialPrompt: "x".repeat(SESSION_PROMPT_MAX_LENGTH) }).success).toBe(true);
    expect(startSessionPayloadSchema.safeParse({ runtimeId: "rt", initialPrompt: "x".repeat(SESSION_PROMPT_MAX_LENGTH + 1) }).success).toBe(false);
  });

  it("continue: message is 1..20000 characters", () => {
    expect(continueSessionPayloadSchema.safeParse({ sessionId: id, message: "" }).success).toBe(false);
    expect(continueSessionPayloadSchema.safeParse({ sessionId: id, message: "ok" }).success).toBe(true);
    expect(continueSessionPayloadSchema.safeParse({ sessionId: id, message: "x".repeat(20_001) }).success).toBe(false);
  });

  it("rename: trims, 1..120 characters, no control characters", () => {
    expect(renameSessionPayloadSchema.parse({ sessionId: id, name: "  My run  " }).name).toBe("My run");
    expect(renameSessionPayloadSchema.safeParse({ sessionId: id, name: "   " }).success).toBe(false);
    expect(renameSessionPayloadSchema.safeParse({ sessionId: id, name: "x".repeat(121) }).success).toBe(false);
    expect(renameSessionPayloadSchema.safeParse({ sessionId: id, name: "x".repeat(120) }).success).toBe(true);
    expect(renameSessionPayloadSchema.safeParse({ sessionId: id, name: "a\nb" }).success).toBe(false);
    expect(renameSessionPayloadSchema.safeParse({ sessionId: id, name: "a\u0000b" }).success).toBe(false);
  });

  it("stop and archive take only a session id", () => {
    expect(stopSessionPayloadSchema.safeParse({ sessionId: id }).success).toBe(true);
    expect(stopSessionPayloadSchema.safeParse({ sessionId: id, force: true }).success).toBe(false);
    expect(archiveSessionPayloadSchema.safeParse({ sessionId: "nope" }).success).toBe(false);
  });
});

describe("session read queries", () => {
  it("list: limit 1..200 and numeric cursor; unknown keys rejected", () => {
    expect(listSessionsQuerySchema.parse({ limit: "50", cursor: "12" })).toEqual({ limit: 50, cursor: 12 });
    expect(listSessionsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(listSessionsQuerySchema.safeParse({ limit: "201" }).success).toBe(false);
    expect(listSessionsQuerySchema.safeParse({ cursor: "-1" }).success).toBe(false);
    expect(listSessionsQuerySchema.safeParse({ lifecycle: "unknown" }).success).toBe(false);
    expect(listSessionsQuerySchema.safeParse({ path: "/x" }).success).toBe(false);
  });

  it("output: limit at most 500, after is a non-negative integer", () => {
    expect(sessionOutputQuerySchema.parse({ after: "0", limit: "500" })).toEqual({ after: 0, limit: 500 });
    expect(sessionOutputQuerySchema.safeParse({ limit: "501" }).success).toBe(false);
    expect(sessionOutputQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(sessionOutputQuerySchema.safeParse({ after: "1.5" }).success).toBe(false);
    expect(sessionOutputQuerySchema.safeParse({ after: "abc" }).success).toBe(false);
  });
});

describe("Session DTO", () => {
  it("cannot carry a pid, a handle id or a path (strict object)", () => {
    const base = {
      sessionId: id,
      lifecycle: "running",
      runtimeId: "rt",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      evidence: [],
    };
    expect(sessionSchema.safeParse(base).success).toBe(true);
    for (const extra of [{ nativePid: 1 }, { nativeHandleId: "h" }, { cwd: "/x" }, { pid: 2 }]) {
      expect(sessionSchema.safeParse({ ...base, ...extra }).success).toBe(false);
    }
  });

  it("lists the stable error codes of the design plus the lookup/state codes", () => {
    expect(Object.values(SESSION_ERROR_CODES)).toEqual(
      expect.arrayContaining([
        "SESSION_START_CAPABILITY_UNKNOWN",
        "SESSION_START_CAPABILITY_UNSUPPORTED",
        "SESSION_RUNTIME_NOT_READY",
        "SESSION_START_FAILED",
        "SESSION_STOP_FAILED",
        "SESSION_STOP_UNKNOWN",
        "SESSION_RESUME_UNAVAILABLE",
        "SESSION_ARCHIVE_FAILED",
        "SESSION_LINK_INVALID",
        "SESSION_NOT_FOUND",
        "SESSION_INVALID_TRANSITION",
        "SESSION_NOT_LIVE",
        "SESSION_PROJECT_REQUIRED",
      ]),
    );
  });
});
