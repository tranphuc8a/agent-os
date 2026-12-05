import { sessionInfoSchema } from "../../../shared/contracts/index.js";
import { createApiClient, type ApiClient } from "../../api/client.js";
import { eventsPageSchema, type StoredEvent } from "./schemas.js";

export type PageOutcome =
  | { ok: true; events: readonly StoredEvent[]; latestSeq: number }
  | { ok: false; unauthorized: boolean };

export type SessionCheck = "valid" | "expired" | "unreachable";

export type EventsApi = {
  /** `GET /api/events?after=&limit=`. */
  fetchPage(after: number, limit: number, signal?: AbortSignal): Promise<PageOutcome>;
  /** `GET /api/session`: tells an expired session apart from a backend that is simply down. */
  checkSession(signal?: AbortSignal): Promise<SessionCheck>;
};

export function createEventsApi(client: ApiClient = createApiClient()): EventsApi {
  return {
    async fetchPage(after, limit, signal) {
      const result = await client.get(
        `/api/events?after=${String(after)}&limit=${String(limit)}`,
        eventsPageSchema,
        signal === undefined ? undefined : { signal },
      );
      if (result.ok) return { ok: true, events: result.data.events, latestSeq: result.data.latestSeq };
      return { ok: false, unauthorized: result.error.kind === "session_required" };
    },
    async checkSession(signal) {
      const result = await client.get(
        "/api/session",
        sessionInfoSchema,
        signal === undefined ? undefined : { signal },
      );
      if (result.ok) return "valid";
      return result.error.kind === "session_required" ? "expired" : "unreachable";
    },
  };
}
