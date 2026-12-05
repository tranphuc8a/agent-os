import type { StoredEvent } from "./schemas.js";

/** At most this many events are kept in memory (the newest by `seq`). */
export const MAX_EVENTS = 200;

export type EventsState = {
  /** Newest first (descending `seq`). Never longer than MAX_EVENTS. */
  events: readonly StoredEvent[];
  /** Highest journal cursor ever observed; never decreases. */
  lastSeq: number;
  /** Ids of the events currently held in `events`. */
  seenIds: ReadonlySet<string>;
};

export type EventsAction =
  | { type: "received"; event: StoredEvent }
  | { type: "catchUp"; events: readonly StoredEvent[]; latestSeq: number }
  | { type: "reset" };

export const INITIAL_EVENTS_STATE: EventsState = {
  events: [],
  lastSeq: 0,
  seenIds: new Set(),
};

function merge(state: EventsState, incoming: readonly StoredEvent[], floor: number): EventsState {
  const seen = new Set(state.seenIds);
  const fresh: StoredEvent[] = [];
  let highest = Math.max(state.lastSeq, floor);
  for (const event of incoming) {
    highest = Math.max(highest, event.seq);
    if (seen.has(event.eventId)) continue;
    seen.add(event.eventId);
    fresh.push(event);
  }
  if (fresh.length === 0) {
    return highest === state.lastSeq ? state : { ...state, lastSeq: highest };
  }
  const events = [...state.events, ...fresh]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, MAX_EVENTS);
  return { events, lastSeq: highest, seenIds: new Set(events.map((event) => event.eventId)) };
}

/**
 * Pure reducer. Events are de-duplicated by `eventId` (SC-011). An older event that was never seen
 * is still accepted (a catch-up may fill a gap) but `lastSeq` only ever moves forward.
 * A catch-up page jumps `lastSeq` to `latestSeq` only when the page is empty (nothing newer than the
 * cursor exists); otherwise it advances to the highest returned `seq`, so paging can continue.
 */
export function eventsReducer(state: EventsState, action: EventsAction): EventsState {
  switch (action.type) {
    case "received":
      return merge(state, [action.event], 0);
    case "catchUp":
      return merge(state, action.events, action.events.length === 0 ? action.latestSeq : 0);
    case "reset":
      return INITIAL_EVENTS_STATE;
  }
}

/** The newest `limit` events for display. */
export function recentEvents(state: EventsState, limit: number): readonly StoredEvent[] {
  return state.events.slice(0, limit);
}
