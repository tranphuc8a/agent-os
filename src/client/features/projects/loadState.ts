import type { ApiClientError } from "../../api/client.js";

export type LoadState<T> =
  | { phase: "loading"; data: T | null; error: null }
  | { phase: "ready"; data: T; error: null }
  | { phase: "error"; data: T | null; error: ApiClientError };

export type LoadAction<T> =
  | { type: "reset" }
  | { type: "refresh" }
  | { type: "success"; data: T }
  | { type: "failure"; error: ApiClientError };

export function initialLoadState<T>(): LoadState<T> {
  return { phase: "loading", data: null, error: null };
}

/**
 * `refresh` keeps the data on screen while a new request runs (and after it fails, so the user is
 * told the data may be stale instead of losing it); `reset` drops it (a different query started).
 */
export function loadReducer<T>(state: LoadState<T>, action: LoadAction<T>): LoadState<T> {
  switch (action.type) {
    case "reset":
      return initialLoadState<T>();
    case "refresh":
      return { phase: "loading", data: state.data, error: null };
    case "success":
      return { phase: "ready", data: action.data, error: null };
    case "failure":
      return { phase: "error", data: state.data, error: action.error };
  }
}
