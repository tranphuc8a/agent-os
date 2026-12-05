import type { EventsApi, PageOutcome, SessionCheck } from "../../../src/client/features/events/eventsApi.js";
import type { EventSourceLike } from "../../../src/client/features/events/eventStreamController.js";
import type { StoredEvent } from "../../../src/client/features/events/schemas.js";

const UUID = "7d444840-9dc0-41b7-8c2a-3a5b1f6c2f10";

export function makeEvent(seq: number, overrides: Partial<StoredEvent> = {}): StoredEvent {
  return {
    eventId: `evt${String(seq).padStart(5, "0")}-0000-4000-8000-000000000000`,
    entityType: "system",
    entityId: UUID,
    eventType: "system.pinged",
    occurredAt: new Date(Date.UTC(2026, 11, 5, 8, 0, seq % 60)).toISOString(),
    source: "system",
    correlationId: UUID,
    payload: {},
    seq,
    ...overrides,
  };
}

export class FakeEventSource implements EventSourceLike {
  readyState = 1;
  closed = false;
  private readonly handlers = new Map<string, ((event: { data?: unknown }) => void)[]>();

  constructor(readonly url: string) {}

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), listener]);
  }

  emit(type: string, data?: unknown): void {
    for (const handler of this.handlers.get(type) ?? []) handler({ data });
  }

  domain(event: StoredEvent): void {
    this.emit("domain", JSON.stringify(event));
  }
}

export type FakeBackend = {
  /** Mutable journal served by the fake API (ascending seq). */
  journal: StoredEvent[];
  calls: { after: number; limit: number }[];
  sessionChecks: number;
  /** Next outcomes forced for `fetchPage` (consumed first-in-first-out). */
  failNext: PageOutcome[];
  session: SessionCheck;
  sources: FakeEventSource[];
  api: EventsApi;
  createSource: (url: string) => FakeEventSource;
  append(count: number): void;
};

export function makeBackend(initialCount = 0): FakeBackend {
  const backend: FakeBackend = {
    journal: Array.from({ length: initialCount }, (_, index) => makeEvent(index + 1)),
    calls: [],
    sessionChecks: 0,
    failNext: [],
    session: "valid",
    sources: [],
    api: {
      fetchPage(after, limit) {
        backend.calls.push({ after, limit });
        const forced = backend.failNext.shift();
        if (forced !== undefined) return Promise.resolve(forced);
        const events = backend.journal.filter((event) => event.seq > after).slice(0, limit);
        const latestSeq = backend.journal.at(-1)?.seq ?? 0;
        return Promise.resolve({ ok: true, events, latestSeq });
      },
      checkSession() {
        backend.sessionChecks += 1;
        return Promise.resolve(backend.session);
      },
    },
    createSource(url) {
      const source = new FakeEventSource(url);
      backend.sources.push(source);
      return source;
    },
    append(count) {
      const start = (backend.journal.at(-1)?.seq ?? 0) + 1;
      for (let seq = start; seq < start + count; seq += 1) backend.journal.push(makeEvent(seq));
    },
  };
  return backend;
}
