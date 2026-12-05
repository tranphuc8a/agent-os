import { useEffect, useRef, useState } from "react";
import type { EventsState } from "../events/eventsState.js";
import { hasProjectEventAfter } from "./projectEvents.js";

/**
 * Returns a number that increases whenever the shared event stream delivers a project event that
 * arrived after this hook mounted (or after the previous one). Pages pass it to `useRemote`.
 */
export function useProjectEventRefresh(events: EventsState, projectId?: string): number {
  const handledSeq = useRef(events.lastSeq);
  const [token, setToken] = useState(0);

  useEffect(() => {
    if (hasProjectEventAfter(events, handledSeq.current, projectId)) setToken((value) => value + 1);
    handledSeq.current = Math.max(handledSeq.current, events.lastSeq);
  }, [events, projectId]);

  return token;
}
