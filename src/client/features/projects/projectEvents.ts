import { PROJECT_EVENT_SOURCE, PROJECT_EVENT_TYPES } from "../../../shared/contracts/index.js";
import type { EventsState } from "../events/eventsState.js";
import type { StoredEvent } from "../events/schemas.js";

const PROJECT_EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(PROJECT_EVENT_TYPES));

/** True for the MOD-03 events that change what the project pages show. */
export function isProjectEvent(event: StoredEvent): boolean {
  return event.source === PROJECT_EVENT_SOURCE && PROJECT_EVENT_TYPE_SET.has(event.eventType);
}

/**
 * Whether the shared stream holds a project event newer than `afterSeq` (optionally for one project).
 * The stream is the single EventSource of the app; this only reads its snapshot.
 */
export function hasProjectEventAfter(state: EventsState, afterSeq: number, projectId?: string): boolean {
  return state.events.some(
    (event) =>
      event.seq > afterSeq &&
      isProjectEvent(event) &&
      (projectId === undefined || event.entityId === projectId),
  );
}
