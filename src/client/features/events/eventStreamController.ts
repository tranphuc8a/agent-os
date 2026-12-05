import {
  eventsReducer,
  INITIAL_EVENTS_STATE,
  type EventsAction,
  type EventsState,
} from "./eventsState.js";
import type { EventsApi } from "./eventsApi.js";
import { storedEventSchema } from "./schemas.js";
import {
  INITIAL_STREAM_STATUS,
  nextStreamStatus,
  type StreamSignal,
  type StreamStatus,
} from "./streamStatus.js";

/** The subset of `EventSource` the controller needs (lets tests inject a fake). */
export type EventSourceLike = {
  readonly readyState: number;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
};

export type EventStreamDeps = {
  createSource: (url: string) => EventSourceLike;
  api: EventsApi;
  /** Pause before retrying a failed load or a closed stream; guards against tight loops. */
  retryDelayMs?: number;
};

export type EventStreamSnapshot = {
  status: StreamStatus;
  events: EventsState;
};

export type EventStreamController = {
  start(): void;
  stop(): void;
  getSnapshot(): EventStreamSnapshot;
  subscribe(listener: (snapshot: EventStreamSnapshot) => void): () => void;
};

export const STREAM_URL = "/api/events/stream";
export const EVENT_SOURCE_CLOSED = 2;
export const DEFAULT_RETRY_DELAY_MS = 3_000;
export const PAGE_LIMIT = 200;
/** Initial history is the newest ~50 events, not the whole journal. */
export const HISTORY_TAIL = 50;
const MAX_PAGES_PER_CATCH_UP = 50;

export const INITIAL_SNAPSHOT: EventStreamSnapshot = {
  status: INITIAL_STREAM_STATUS,
  events: INITIAL_EVENTS_STATE,
};

type LoadResult = "ok" | "unauthorized" | "error" | "aborted";

/**
 * Framework-free owner of one EventSource plus its recovery logic (FR-060, SC-011):
 * history load -> open stream with `after=<lastSeq>` -> on `resync` or when the browser gave up,
 * close, catch up through JSON paging, reopen. After an `error` followed by an automatic
 * reconnect (Last-Event-ID) one extra catch-up runs; `eventId` de-duplication makes it harmless.
 */
export function createEventStreamController(deps: EventStreamDeps): EventStreamController {
  const retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const listeners = new Set<(snapshot: EventStreamSnapshot) => void>();
  let snapshot = INITIAL_SNAPSHOT;
  let source: EventSourceLike | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = new AbortController();
  let stopped = true;
  let runToken = 0;
  let catchUpOnOpen = false;
  let sessionCheckPending = false;

  function emit(next: EventStreamSnapshot): void {
    snapshot = next;
    for (const listener of [...listeners]) listener(snapshot);
  }

  function signal(value: StreamSignal): void {
    const status = nextStreamStatus(snapshot.status, value);
    if (status !== snapshot.status) emit({ ...snapshot, status });
  }

  function dispatch(action: EventsAction): void {
    const events = eventsReducer(snapshot.events, action);
    if (events !== snapshot.events) emit({ ...snapshot, events });
  }

  function closeSource(): void {
    const current = source;
    source = null;
    current?.close();
  }

  function clearRetry(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function inactive(): boolean {
    return stopped || snapshot.status === "unauthorized";
  }

  function expire(): void {
    closeSource();
    clearRetry();
    runToken += 1;
    abort.abort();
    signal("session-expired");
  }

  /** Pages through `GET /api/events` until the cursor reaches `latestSeq`. */
  async function catchUp(startAfter?: number): Promise<LoadResult> {
    const token = runToken;
    let after = startAfter ?? snapshot.events.lastSeq;
    for (let page = 0; page < MAX_PAGES_PER_CATCH_UP; page += 1) {
      const outcome = await deps.api.fetchPage(after, PAGE_LIMIT, abort.signal);
      if (stopped || token !== runToken) return "aborted";
      if (!outcome.ok) return outcome.unauthorized ? "unauthorized" : "error";
      dispatch({ type: "catchUp", events: outcome.events, latestSeq: outcome.latestSeq });
      const cursor = snapshot.events.lastSeq;
      if (outcome.events.length === 0 || cursor >= outcome.latestSeq || cursor <= after) return "ok";
      after = cursor;
    }
    // Still behind after many pages: the stream itself replays the remainder from the journal.
    return "ok";
  }

  async function loadHistory(): Promise<LoadResult> {
    const token = runToken;
    // Probe only for `latestSeq`: the page of one event is discarded on purpose.
    const probe = await deps.api.fetchPage(0, 1, abort.signal);
    if (stopped || token !== runToken) return "aborted";
    if (!probe.ok) return probe.unauthorized ? "unauthorized" : "error";
    return catchUp(Math.max(probe.latestSeq - HISTORY_TAIL, 0));
  }

  function scheduleRetry(kind: "initial" | "recover"): void {
    clearRetry();
    timer = setTimeout(() => {
      timer = undefined;
      void run(kind);
    }, retryDelayMs);
  }

  async function run(kind: "initial" | "recover"): Promise<void> {
    if (inactive()) return;
    runToken += 1;
    const token = runToken;
    const result = kind === "initial" ? await loadHistory() : await catchUp();
    if (inactive() || token !== runToken || result === "aborted") return;
    if (result === "unauthorized") {
      expire();
      return;
    }
    if (result === "error") {
      signal("error");
      scheduleRetry(kind);
      return;
    }
    openSource();
  }

  function beginResync(): void {
    closeSource();
    clearRetry();
    signal("resync");
    void run("recover");
  }

  function handleError(origin: EventSourceLike): void {
    if (origin !== source || inactive()) return;
    signal("error");
    catchUpOnOpen = true;
    if (!sessionCheckPending) {
      sessionCheckPending = true;
      void deps.api.checkSession(abort.signal).then((check) => {
        sessionCheckPending = false;
        if (!inactive() && check === "expired") expire();
      });
    }
    if (origin.readyState === EVENT_SOURCE_CLOSED) {
      // The browser gave up (non-200, wrong content type...). Recover by hand, but not in a tight loop.
      closeSource();
      scheduleRetry("recover");
    }
  }

  function openSource(): void {
    closeSource();
    catchUpOnOpen = false;
    signal("reopening");
    const created = deps.createSource(`${STREAM_URL}?after=${String(snapshot.events.lastSeq)}`);
    source = created;

    created.addEventListener("open", () => {
      if (created !== source || inactive()) return;
      signal("open");
      if (catchUpOnOpen) {
        catchUpOnOpen = false;
        const token = runToken;
        void catchUp().then((result) => {
          if (inactive() || token !== runToken) return;
          if (result === "unauthorized") expire();
          // A failed extra catch-up is not fatal: the stream replays by Last-Event-ID.
        });
      }
    });
    created.addEventListener("domain", (message) => {
      if (created !== source || inactive()) return;
      let parsed: ReturnType<typeof storedEventSchema.safeParse>;
      try {
        parsed = storedEventSchema.safeParse(
          typeof message.data === "string" ? (JSON.parse(message.data) as unknown) : undefined,
        );
      } catch {
        parsed = storedEventSchema.safeParse(undefined);
      }
      if (!parsed.success) {
        // Never skip an event silently: re-read it from the journal through a resync.
        beginResync();
        return;
      }
      dispatch({ type: "received", event: parsed.data });
      signal("message");
    });
    created.addEventListener("resync", () => {
      // Only a reason travels with it ("overflow"); any resync is handled the same way.
      if (created !== source || inactive()) return;
      beginResync();
    });
    created.addEventListener("error", () => {
      handleError(created);
    });
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      abort = new AbortController();
      snapshot = INITIAL_SNAPSHOT;
      void run("initial");
    },
    stop() {
      stopped = true;
      runToken += 1;
      closeSource();
      clearRetry();
      abort.abort();
      listeners.clear();
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
