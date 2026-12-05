import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import type { SessionFilters, SessionsApi } from "./sessionsApi.js";
import { eventsNeedReload, INITIAL_LIST_STATE, listReducer, type ListState } from "./sessionsList.js";
import { useNewSessionEvents, useReconnectCount } from "./streamHooks.js";

export type SessionListHandle = { state: ListState; reload: () => void; loadMore: () => void };

/**
 * The session list: first page by filter, events applied in place, a re-read on a new session, on a lifecycle
 * filter change, after a stream reconnect/resync, and on demand. "Tải thêm" appends the next cursor page.
 */
export function useSessionList(api: SessionsApi, filters: SessionFilters, stream: EventStreamSnapshot): SessionListHandle {
  const [state, dispatch] = useReducer(listReducer, INITIAL_LIST_STATE);
  const [tick, setTick] = useState(0);
  const reconnects = useReconnectCount(stream.status);
  const filterKey = `${filters.lifecycle ?? ""}|${filters.projectId ?? ""}`;
  const lastKey = useRef(filterKey);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const controller = new AbortController();
    if (lastKey.current !== filterKey) {
      lastKey.current = filterKey;
      dispatch({ type: "reset" });
    } else {
      dispatch({ type: "refresh" });
    }
    void api.listSessions(filtersRef.current, undefined, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      dispatch(result.ok ? { type: "firstPage", list: result.data } : { type: "failure", error: result.error });
    });
    return () => {
      controller.abort();
    };
  }, [api, filterKey, reconnects, tick]);

  useNewSessionEvents(stream.events.events, undefined, (batch) => {
    dispatch({ type: "events", events: batch, lifecycleFilter: filtersRef.current.lifecycle });
    if (eventsNeedReload(batch, filtersRef.current.lifecycle)) setTick((count) => count + 1);
  });

  const reload = useCallback(() => {
    setTick((count) => count + 1);
  }, []);

  const loadMore = useCallback(() => {
    const current = stateRef.current;
    if (current.nextCursor === undefined || current.loadingMore) return;
    dispatch({ type: "moreStart" });
    const keyAtStart = lastKey.current;
    void api.listSessions(filtersRef.current, current.nextCursor).then((result) => {
      if (lastKey.current !== keyAtStart) return;
      dispatch(result.ok ? { type: "morePage", list: result.data } : { type: "failure", error: result.error });
    });
  }, [api]);

  return { state, reload, loadMore };
}
