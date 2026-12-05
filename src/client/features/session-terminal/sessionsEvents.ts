import { z } from "zod";
import {
  SESSION_EVENT_SOURCE,
  SESSION_EVENT_TYPES,
  sessionIdSchema,
  sessionLifecycleSchema,
  sessionOutputAppendedPayloadSchema,
  type Session,
  type SessionOutputAppendedPayload,
} from "../../../shared/contracts/index.js";
import type { StoredEvent } from "../events/schemas.js";

const lifecyclePayload = z.object({
  sessionId: sessionIdSchema,
  from: sessionLifecycleSchema,
  to: sessionLifecycleSchema,
  reasonCode: z.string().optional(),
});
const renamedPayload = z.object({ sessionId: sessionIdSchema, name: z.string() });
const sessionOnlyPayload = z.object({ sessionId: sessionIdSchema });

export type SessionEventChange =
  | { kind: "created"; sessionId: string }
  | { kind: "lifecycle"; sessionId: string; from: string; to: Session["lifecycle"]; reasonCode?: string }
  | { kind: "output"; sessionId: string; payload: SessionOutputAppendedPayload }
  | { kind: "input"; sessionId: string }
  | { kind: "renamed"; sessionId: string; name: string }
  | { kind: "archived"; sessionId: string };

const SESSION_EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(SESSION_EVENT_TYPES));

/** True for a MOD-05 event of the shared stream (the owner's `source` and entity type both match). */
export const isSessionEvent = (event: Pick<StoredEvent, "entityType" | "source" | "eventType">): boolean =>
  event.entityType === "session" && event.source === SESSION_EVENT_SOURCE && SESSION_EVENT_TYPE_SET.has(event.eventType);

/** Typed content of a session event; `undefined` when the payload does not match the contract (it is then ignored, not guessed). */
export function parseSessionEvent(event: StoredEvent): SessionEventChange | undefined {
  if (!isSessionEvent(event)) return undefined;
  switch (event.eventType) {
    case SESSION_EVENT_TYPES.created: {
      const parsed = sessionOnlyPayload.safeParse(event.payload);
      return parsed.success ? { kind: "created", sessionId: parsed.data.sessionId } : undefined;
    }
    case SESSION_EVENT_TYPES.lifecycleChanged: {
      const parsed = lifecyclePayload.safeParse(event.payload);
      if (!parsed.success) return undefined;
      const { sessionId, from, to, reasonCode } = parsed.data;
      return { kind: "lifecycle", sessionId, from, to, ...(reasonCode === undefined ? {} : { reasonCode }) };
    }
    case SESSION_EVENT_TYPES.outputAppended: {
      const parsed = sessionOutputAppendedPayloadSchema.safeParse(event.payload);
      return parsed.success ? { kind: "output", sessionId: parsed.data.sessionId, payload: parsed.data } : undefined;
    }
    case SESSION_EVENT_TYPES.inputSent: {
      const parsed = sessionOnlyPayload.safeParse(event.payload);
      return parsed.success ? { kind: "input", sessionId: parsed.data.sessionId } : undefined;
    }
    case SESSION_EVENT_TYPES.renamed: {
      const parsed = renamedPayload.safeParse(event.payload);
      return parsed.success ? { kind: "renamed", sessionId: parsed.data.sessionId, name: parsed.data.name } : undefined;
    }
    case SESSION_EVENT_TYPES.archived: {
      const parsed = sessionOnlyPayload.safeParse(event.payload);
      return parsed.success ? { kind: "archived", sessionId: parsed.data.sessionId } : undefined;
    }
    default:
      return undefined;
  }
}

const later = (a: string | undefined, b: string): string => (a === undefined || Date.parse(b) > Date.parse(a) ? b : a);

/**
 * Applies one owner event to a session DTO already held. Events never roll a session back: an archived session
 * stays archived, and a lifecycle event older than the data held is ignored. The lifecycle only ever comes from
 * a SessionLifecycleChanged/SessionArchived event, never from output text.
 */
export function applyEventToSession(session: Session, event: StoredEvent, change?: SessionEventChange): Session {
  const parsed = change ?? parseSessionEvent(event);
  if (parsed === undefined || parsed.sessionId !== session.sessionId || event.entityId !== session.sessionId) return session;
  const at = event.occurredAt;
  switch (parsed.kind) {
    case "created":
      return session;
    case "lifecycle": {
      if (session.lifecycle === "archived" || Date.parse(at) < Date.parse(session.updatedAt)) return session;
      return { ...session, lifecycle: parsed.to, updatedAt: at };
    }
    case "archived":
      return session.lifecycle === "archived" ? session : { ...session, lifecycle: "archived", updatedAt: later(session.updatedAt, at) };
    case "renamed":
      return { ...session, name: parsed.name, updatedAt: later(session.updatedAt, at) };
    case "input":
      return { ...session, lastActivityAt: later(session.lastActivityAt, at) };
    case "output": {
      const known = Number(session.outputCursor ?? "0");
      return {
        ...session,
        lastActivityAt: later(session.lastActivityAt, at),
        ...(parsed.payload.toSequence > known ? { outputCursor: String(parsed.payload.toSequence) } : {}),
      };
    }
  }
}

/** Session events of the stream newer than `afterSeq`, oldest first, for the given session (or all of them). */
export function newSessionEvents(
  events: readonly StoredEvent[],
  afterSeq: number,
  sessionId?: string,
): StoredEvent[] {
  return events
    .filter(
      (event) =>
        event.seq > afterSeq && isSessionEvent(event) && (sessionId === undefined || event.entityId === sessionId),
    )
    .sort((a, b) => a.seq - b.seq);
}

export const highestSeq = (events: readonly StoredEvent[]): number =>
  events.reduce((highest, event) => (event.seq > highest ? event.seq : highest), 0);
