import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ClientResult } from "../../api/client.js";
import { initialLoadState, loadReducer, type LoadAction, type LoadState } from "./loadState.js";

export type Remote<T> = {
  state: LoadState<T>;
  /** Re-run the request now (e.g. "Thử lại"). */
  reload: () => void;
  /** Replace the data with a fresher copy the caller already holds (e.g. a command result). */
  apply: (data: T) => void;
};

/**
 * Loads data and reloads it when `key` changes (different query: data is dropped), when
 * `refreshToken` changes (an event arrived: data is kept while refreshing) or on `reload()`.
 * A newer request aborts the older one, so a slow reply can never overwrite a fresher one.
 */
export function useRemote<T>(
  load: (signal: AbortSignal) => Promise<ClientResult<T>>,
  key: string,
  refreshToken: number,
): Remote<T> {
  const [state, dispatch] = useReducer(
    (previous: LoadState<T>, action: LoadAction<T>) => loadReducer(previous, action),
    undefined,
    () => initialLoadState<T>(),
  );
  const [reloadCount, setReloadCount] = useState(0);
  const lastKey = useRef(key);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const controller = new AbortController();
    if (lastKey.current !== key) {
      lastKey.current = key;
      dispatch({ type: "reset" });
    } else {
      dispatch({ type: "refresh" });
    }
    void loadRef.current(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      dispatch(result.ok ? { type: "success", data: result.data } : { type: "failure", error: result.error });
    });
    return () => {
      controller.abort();
    };
  }, [key, refreshToken, reloadCount]);

  const reload = useCallback(() => {
    setReloadCount((count) => count + 1);
  }, []);
  const apply = useCallback((data: T) => {
    dispatch({ type: "success", data });
  }, []);
  return { state, reload, apply };
}
