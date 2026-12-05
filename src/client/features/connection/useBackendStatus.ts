import { useEffect, useState } from "react";
import {
  classifyHealthReply,
  INITIAL_CONNECTION_STATE,
  nextConnectionState,
  type CheckOutcome,
  type ConnectionState,
} from "./connectionState.js";

export const HEALTH_POLL_INTERVAL_MS = 5_000;
export const HEALTH_REQUEST_TIMEOUT_MS = 4_000;

async function checkHealth(parentSignal: AbortSignal): Promise<CheckOutcome | "aborted"> {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => { controller.abort(); };
  parentSignal.addEventListener("abort", onParentAbort);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, HEALTH_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch("/api/health", {
      signal: controller.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { ok: false, reason: response.ok ? "invalid_response" : "http_error" };
    }
    return classifyHealthReply(response.ok, body, Date.now());
  } catch {
    if (parentSignal.aborted) return "aborted";
    return { ok: false, reason: timedOut ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener("abort", onParentAbort);
  }
}

/** Polls GET /api/health every 5 s (next poll starts after the previous one finishes). */
export function useBackendStatus(): ConnectionState {
  const [state, setState] = useState<ConnectionState>(INITIAL_CONNECTION_STATE);

  useEffect(() => {
    const lifetime = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async (): Promise<void> => {
      const outcome = await checkHealth(lifetime.signal);
      if (outcome === "aborted" || lifetime.signal.aborted) return;
      setState((previous) => nextConnectionState(previous, outcome));
      timer = setTimeout(() => { void poll(); }, HEALTH_POLL_INTERVAL_MS);
    };

    void poll();
    return () => {
      lifetime.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);

  return state;
}
