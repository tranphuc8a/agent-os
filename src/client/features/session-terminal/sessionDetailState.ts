import type { Session } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import type { StoredEvent } from "../events/schemas.js";
import { applyEventToSession } from "./sessionsEvents.js";

export type DetailState = {
  phase: "loading" | "ready" | "error";
  /** `null` until the first read; kept on screen while refreshing or after a failed refresh. */
  session: Session | null;
  error: ApiClientError | null;
};

export const INITIAL_DETAIL_STATE: DetailState = { phase: "loading", session: null, error: null };

export type DetailAction =
  | { type: "reset" }
  | { type: "refresh" }
  | { type: "loaded"; session: Session }
  | { type: "failure"; error: ApiClientError }
  | { type: "events"; events: readonly StoredEvent[] };

const rank = (session: Session): number => Date.parse(session.updatedAt);

/** A read never rolls back newer data already applied from an event; otherwise the read is the authority. */
export function detailReducer(state: DetailState, action: DetailAction): DetailState {
  switch (action.type) {
    case "reset":
      return INITIAL_DETAIL_STATE;
    case "refresh":
      return { ...state, phase: state.session === null ? "loading" : "ready", error: null };
    case "loaded": {
      const held = state.session;
      const fresh = action.session;
      const keepHeld =
        held !== null &&
        held.sessionId === fresh.sessionId &&
        (rank(held) > rank(fresh) || (held.lifecycle === "archived" && fresh.lifecycle !== "archived"));
      if (!keepHeld || held === null) return { phase: "ready", session: fresh, error: null };
      // Keep the fresher lifecycle/name but take the extra fields only a read carries.
      return {
        phase: "ready",
        session: {
          ...fresh,
          lifecycle: held.lifecycle,
          updatedAt: held.updatedAt,
          ...(held.name === undefined ? {} : { name: held.name }),
        },
        error: null,
      };
    }
    case "failure":
      return { ...state, phase: "error", error: action.error };
    case "events": {
      if (state.session === null) return state;
      let next = state.session;
      for (const event of action.events) next = applyEventToSession(next, event);
      return next === state.session ? state : { ...state, session: next };
    }
  }
}
