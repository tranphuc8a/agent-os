import { useEffect, useRef, useState } from "react";
import type { StoredEvent } from "../events/schemas.js";
import { INITIAL_RECONNECT_TRACKER, trackReconnect } from "../runtime/runtimeView.js";
import { highestSeq, newSessionEvents } from "./sessionsEvents.js";

/** How often the shared stream came back to "open" after having been open: a trigger to re-read from the API. */
export function useReconnectCount(status: string): number {
  const [tracker, setTracker] = useState(INITIAL_RECONNECT_TRACKER);
  useEffect(() => {
    setTracker((previous) => trackReconnect(previous, status));
  }, [status]);
  return tracker.reconnects;
}

/**
 * Hands every session event of the shared stream to `handler` exactly once, oldest first (the stream already
 * de-duplicates by eventId; this adds a journal-seq cursor so a re-render never replays one).
 */
export function useNewSessionEvents(
  events: readonly StoredEvent[],
  sessionId: string | undefined,
  handler: (batch: readonly StoredEvent[]) => void,
): void {
  const cursor = useRef<number | null>(null);
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    const newest = highestSeq(events);
    if (cursor.current === null) {
      cursor.current = events.length === 0 ? 0 : newest;
      return;
    }
    const batch = newSessionEvents(events, cursor.current, sessionId);
    cursor.current = Math.max(cursor.current, newest);
    if (batch.length > 0) handlerRef.current(batch);
  }, [events, sessionId]);
}
