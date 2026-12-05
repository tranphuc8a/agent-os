import type { Session, SessionList, SessionLifecycle } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import type { StoredEvent } from "../events/schemas.js";
import { applyEventToSession, parseSessionEvent } from "./sessionsEvents.js";

export type ListState = {
  phase: "loading" | "ready" | "error";
  /** `null` until the first page arrived; kept on screen while refreshing or after a failed refresh. */
  sessions: readonly Session[] | null;
  nextCursor: string | undefined;
  /** The user asked for more than the first page, so a refresh must not drop the extra pages. */
  loadedMore: boolean;
  loadingMore: boolean;
  error: ApiClientError | null;
};

export const INITIAL_LIST_STATE: ListState = {
  phase: "loading",
  sessions: null,
  nextCursor: undefined,
  loadedMore: false,
  loadingMore: false,
  error: null,
};

export type ListAction =
  | { type: "reset" }
  | { type: "refresh" }
  | { type: "firstPage"; list: SessionList }
  | { type: "moreStart" }
  | { type: "morePage"; list: SessionList }
  | { type: "failure"; error: ApiClientError }
  | { type: "events"; events: readonly StoredEvent[]; lifecycleFilter: SessionLifecycle | undefined };

const newer = (held: Session, fresh: Session): Session =>
  Date.parse(held.updatedAt) > Date.parse(fresh.updatedAt) ? held : fresh;

/** Fresh first page over what is held: fresher data wins per session, an older loaded tail is kept. */
export function mergeFirstPage(held: readonly Session[], fresh: readonly Session[], keepTail: boolean): Session[] {
  const heldById = new Map(held.map((session) => [session.sessionId, session]));
  const head = fresh.map((session) => {
    const existing = heldById.get(session.sessionId);
    return existing === undefined ? session : newer(existing, session);
  });
  if (!keepTail) return head;
  const freshIds = new Set(fresh.map((session) => session.sessionId));
  return [...head, ...held.filter((session) => !freshIds.has(session.sessionId))];
}

export function appendPage(held: readonly Session[], page: readonly Session[]): Session[] {
  const ids = new Set(held.map((session) => session.sessionId));
  return [...held, ...page.filter((session) => !ids.has(session.sessionId))];
}

/** Whether an event batch needs a re-read of the list (a new session, or a lifecycle change under a lifecycle filter). */
export function eventsNeedReload(events: readonly StoredEvent[], lifecycleFilter: SessionLifecycle | undefined): boolean {
  return events.some((event) => {
    const change = parseSessionEvent(event);
    if (change === undefined) return false;
    return change.kind === "created" || (lifecycleFilter !== undefined && (change.kind === "lifecycle" || change.kind === "archived"));
  });
}

export function listReducer(state: ListState, action: ListAction): ListState {
  switch (action.type) {
    case "reset":
      return INITIAL_LIST_STATE;
    case "refresh":
      return { ...state, phase: "loading", error: null };
    case "firstPage": {
      const held = state.sessions ?? [];
      const keepTail = state.loadedMore && state.sessions !== null;
      return {
        phase: "ready",
        sessions: mergeFirstPage(held, action.list.sessions, keepTail),
        nextCursor: keepTail ? state.nextCursor : action.list.nextCursor,
        loadedMore: keepTail,
        loadingMore: false,
        error: null,
      };
    }
    case "moreStart":
      return { ...state, loadingMore: true };
    case "morePage":
      return {
        ...state,
        phase: "ready",
        sessions: appendPage(state.sessions ?? [], action.list.sessions),
        nextCursor: action.list.nextCursor,
        loadedMore: true,
        loadingMore: false,
        error: null,
      };
    case "failure":
      return { ...state, phase: "error", loadingMore: false, error: action.error };
    case "events": {
      if (state.sessions === null) return state;
      let changed = false;
      const sessions = state.sessions.map((session) => {
        let next = session;
        for (const event of action.events) {
          if (event.entityId === session.sessionId) next = applyEventToSession(next, event);
        }
        if (next !== session) changed = true;
        return next;
      });
      return changed ? { ...state, sessions } : state;
    }
  }
}
