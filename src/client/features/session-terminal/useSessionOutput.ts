import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ApiClientError } from "../../api/client.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import {
  firstLoaded,
  INITIAL_OUTPUT_STATE,
  lastLoaded,
  OUTPUT_PAGE_LINES,
  OUTPUT_TAIL_WINDOW,
  outputReducer,
  pendingNewer,
  type OutputState,
} from "./outputBuffer.js";
import { parseSessionEvent } from "./sessionsEvents.js";
import type { SessionsApi } from "./sessionsApi.js";
import { useNewSessionEvents } from "./streamHooks.js";

const MAX_PAGES_PER_RUN = 25;

export type OutputHandle = {
  state: OutputState;
  /** `loading` until the first window arrived; `error` when it (or a later read) failed. */
  phase: "loading" | "ready" | "error";
  error: ApiClientError | null;
  /** A read for older/newer lines is running. */
  working: boolean;
  loadOlder: () => void;
  loadNewer: () => void;
  jumpToEnd: () => void;
  retry: () => void;
};

type Inputs = {
  api: SessionsApi;
  sessionId: string;
  /** `undefined` until the session itself was read; "" or absent cursor means no output yet. */
  sessionLoaded: boolean;
  outputCursor: string | undefined;
  stream: EventStreamSnapshot;
};

/**
 * Output window of one session: the newest lines first, then live events (preview lines when they are
 * contiguous), then reads through the cursor for whatever the previews did not carry. Older/newer lines are
 * read on demand, so memory stays bounded however long the session runs.
 */
export function useSessionOutput({ api, sessionId, sessionLoaded, outputCursor, stream }: Inputs): OutputHandle {
  const [state, dispatch] = useReducer(outputReducer, INITIAL_OUTPUT_STATE);
  const [phase, setPhase] = useState<OutputHandle["phase"]>("loading");
  const [error, setError] = useState<ApiClientError | null>(null);
  const [working, setWorking] = useState(false);
  const [hydrateTick, setHydrateTick] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const generation = useRef(0);
  const busy = useRef(false);
  const rerun = useRef(false);
  const hydrated = useRef(false);
  const latestFromSession = Number(outputCursor ?? "0");

  const failure = useCallback((next: ApiClientError) => {
    setError(next);
    setPhase((previous) => (previous === "ready" ? previous : "error"));
  }, []);

  useEffect(() => {
    generation.current += 1;
    hydrated.current = false;
    dispatch({ type: "reset" });
    setPhase("loading");
    setError(null);
    setWorking(false);
    busy.current = false;
  }, [sessionId]);

  useEffect(() => {
    if (!sessionLoaded) return undefined;
    const mine = generation.current;
    const controller = new AbortController();
    const latest = Math.max(latestFromSession, stateRef.current.latest);
    void api
      .readOutput(sessionId, Math.max(0, latest - OUTPUT_TAIL_WINDOW), OUTPUT_TAIL_WINDOW, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || mine !== generation.current) return;
        if (!result.ok) {
          failure(result.error);
          return;
        }
        hydrated.current = true;
        dispatch({ type: "hydrate", lines: result.data.lines, latest });
        setPhase("ready");
        setError(null);
      });
    return () => {
      controller.abort();
    };
    // The window is re-read only for a new session, a retry or a jump to the end; later growth goes through catch-up.
  }, [api, sessionId, sessionLoaded, hydrateTick]);

  useEffect(() => {
    if (latestFromSession > 0) dispatch({ type: "observeLatest", sequence: latestFromSession });
  }, [latestFromSession]);

  useNewSessionEvents(stream.events.events, sessionId, (batch) => {
    for (const event of batch) {
      const change = parseSessionEvent(event);
      if (change?.kind === "output") dispatch({ type: "preview", payload: change.payload });
    }
  });

  const catchUp = useCallback(async (): Promise<void> => {
    if (busy.current) {
      rerun.current = true;
      return;
    }
    busy.current = true;
    const mine = generation.current;
    try {
      do {
        rerun.current = false;
        let after = lastLoaded(stateRef.current);
        for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
          const result = await api.readOutput(sessionId, after, OUTPUT_PAGE_LINES);
          if (mine !== generation.current) return;
          if (!result.ok) {
            failure(result.error);
            return;
          }
          if (result.data.lines.length === 0) break;
          dispatch({ type: "appendPage", lines: result.data.lines });
          after = result.data.lines[result.data.lines.length - 1]?.sequence ?? after;
          if (result.data.nextCursor === undefined) break;
        }
        if (rerun.current) await new Promise((resolve) => setTimeout(resolve, 0));
      } while (rerun.current && mine === generation.current);
    } finally {
      if (mine === generation.current) busy.current = false;
    }
  }, [api, sessionId, failure]);

  const pending = pendingNewer(state);
  const following = !state.detached;
  useEffect(() => {
    if (hydrated.current && following && pending > 0) void catchUp();
  }, [pending, following, catchUp, phase]);

  const loadOlder = useCallback(() => {
    const current = stateRef.current;
    const first = firstLoaded(current);
    if (first <= 1 || working) return;
    const mine = generation.current;
    setWorking(true);
    void (async () => {
      const wanted = first - 1;
      let after = Math.max(0, first - 1 - OUTPUT_PAGE_LINES);
      const older = [];
      for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
        const result = await api.readOutput(sessionId, after, wanted - after);
        if (mine !== generation.current) return;
        if (!result.ok) {
          failure(result.error);
          setWorking(false);
          return;
        }
        for (const line of result.data.lines) if (line.sequence < first) older.push(line);
        const last = result.data.lines[result.data.lines.length - 1]?.sequence ?? wanted;
        if (result.data.nextCursor === undefined || last >= wanted) break;
        after = last;
      }
      dispatch({ type: "prependPage", lines: older });
      setError(null);
      setWorking(false);
    })();
  }, [api, sessionId, working, failure]);

  const loadNewer = useCallback(() => {
    if (working) return;
    const mine = generation.current;
    setWorking(true);
    void api.readOutput(sessionId, lastLoaded(stateRef.current), OUTPUT_PAGE_LINES).then((result) => {
      if (mine !== generation.current) return;
      setWorking(false);
      if (!result.ok) {
        failure(result.error);
        return;
      }
      setError(null);
      dispatch({ type: "appendPage", lines: result.data.lines });
    });
  }, [api, sessionId, working, failure]);

  const jumpToEnd = useCallback(() => {
    dispatch({ type: "reset" });
    hydrated.current = false;
    setHydrateTick((count) => count + 1);
  }, []);

  const retry = useCallback(() => {
    setError(null);
    if (!hydrated.current) {
      setPhase("loading");
      setHydrateTick((count) => count + 1);
    } else {
      void catchUp();
    }
  }, [catchUp]);

  return { state, phase, error, working, loadOlder, loadNewer, jumpToEnd, retry };
}
