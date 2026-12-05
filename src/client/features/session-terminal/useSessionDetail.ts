import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import { detailReducer, INITIAL_DETAIL_STATE, type DetailState } from "./sessionDetailState.js";
import { parseSessionEvent } from "./sessionsEvents.js";
import type { SessionsApi } from "./sessionsApi.js";
import { isLiveLifecycle } from "./sessionsView.js";
import { useNewSessionEvents, useReconnectCount } from "./streamHooks.js";

/** Safety net while a session is live: one cheap read every few seconds covers a burst that overflowed the stream's in-memory window. */
export const LIVE_REFRESH_MS = 5_000;

export type SessionDetailHandle = { state: DetailState; reload: () => void };

export function useSessionDetail(api: SessionsApi, sessionId: string, stream: EventStreamSnapshot): SessionDetailHandle {
  const [state, dispatch] = useReducer(detailReducer, INITIAL_DETAIL_STATE);
  const [tick, setTick] = useState(0);
  const reconnects = useReconnectCount(stream.status);
  const lastId = useRef(sessionId);

  useEffect(() => {
    const controller = new AbortController();
    if (lastId.current !== sessionId) {
      lastId.current = sessionId;
      dispatch({ type: "reset" });
    } else {
      dispatch({ type: "refresh" });
    }
    void api.getSession(sessionId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      dispatch(result.ok ? { type: "loaded", session: result.data } : { type: "failure", error: result.error });
    });
    return () => {
      controller.abort();
    };
  }, [api, sessionId, reconnects, tick]);

  useNewSessionEvents(stream.events.events, sessionId, (batch) => {
    dispatch({ type: "events", events: batch });
    const needsRead = batch.some((event) => {
      const change = parseSessionEvent(event);
      return change?.kind === "lifecycle" || change?.kind === "archived";
    });
    if (needsRead) setTick((count) => count + 1);
  });

  const live = state.session !== null && isLiveLifecycle(state.session.lifecycle);
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(() => {
      setTick((count) => count + 1);
    }, LIVE_REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [live]);

  const reload = useCallback(() => {
    setTick((count) => count + 1);
  }, []);
  return { state, reload };
}
