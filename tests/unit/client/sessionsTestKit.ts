import type { Session, SessionOutputAppendedPayload, SessionOutputLine } from "../../../src/shared/contracts/index.js";
import type { StoredEvent } from "../../../src/client/features/events/schemas.js";

export const SESSION_ID = "11111111-2222-4333-8444-555555555555";
export const OTHER_SESSION_ID = "aaaaaaaa-2222-4333-8444-555555555555";
export const RUNTIME_ID = "6b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b";
export const PROJECT_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
export const TASK_ID = "7c6d5e4f-4a3b-4c2d-9e0f-9a8b7c6d5e4f";
export const AGENT_ID = "5e4f4a3b-8c2d-4e0f-9a8b-7c6d5e4f3a2b";

export function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    sessionId: SESSION_ID,
    lifecycle: "running",
    runtimeId: RUNTIME_ID,
    projectId: PROJECT_ID,
    createdAt: "2026-12-05T08:00:00.000Z",
    updatedAt: "2026-12-05T08:00:10.000Z",
    lastActivityAt: "2026-12-05T08:00:20.000Z",
    evidence: [{ source: "session-terminal", occurredAt: "2026-12-05T08:00:10.000Z", status: "verified" }],
    ...overrides,
  };
}

export function makeLine(sequence: number, overrides: Partial<SessionOutputLine> = {}): SessionOutputLine {
  return { sequence, outputType: "stdout", text: `dòng ${String(sequence)}`, occurredAt: "2026-12-05T08:00:20.000Z", ...overrides };
}

export const makeLines = (from: number, to: number): SessionOutputLine[] =>
  Array.from({ length: to - from + 1 }, (_value, index) => makeLine(from + index));

let seq = 0;

export function makeEvent(
  eventType: string,
  payload: unknown,
  overrides: Partial<StoredEvent> = {},
): StoredEvent {
  seq += 1;
  return {
    eventId: `evt-${String(seq)}`,
    entityType: "session",
    entityId: SESSION_ID,
    eventType,
    occurredAt: "2026-12-05T08:01:00.000Z",
    source: "session-terminal",
    correlationId: "corr-1",
    payload,
    seq,
    ...overrides,
  };
}

export function outputPayload(from: number, to: number, overrides: Partial<SessionOutputAppendedPayload> = {}): SessionOutputAppendedPayload {
  return {
    sessionId: SESSION_ID,
    fromSequence: from,
    toSequence: to,
    lineCount: to - from + 1,
    lines: makeLines(from, to),
    linesOmitted: false,
    ...overrides,
  };
}
