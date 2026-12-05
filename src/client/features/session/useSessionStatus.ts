import { useEffect, useState } from "react";
import { createApiClient } from "../../api/client.js";
import { checkSession, INITIAL_SESSION_STATE, type SessionState } from "./sessionState.js";

const client = createApiClient();

/**
 * Checks the session when the app loads and whenever the tab regains focus. It does not poll:
 * every authenticated request refreshes the idle timer, so a poll would keep a forgotten tab alive.
 */
export function useSessionStatus(): SessionState {
  const [state, setState] = useState<SessionState>(INITIAL_SESSION_STATE);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = (): void => {
      void checkSession(client, controller.signal).then((next) => {
        if (!controller.signal.aborted) setState(next);
      });
    };
    const onVisible = (): void => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return state;
}
