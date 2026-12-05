import { randomUUID } from "node:crypto";
import type {
  EvidenceRef,
  RuntimeOutputEvent,
  RuntimeSessionHandle,
  RuntimeStopResult,
  SessionLifecycle,
  StopSessionInput,
} from "../../../shared/contracts/index.js";
import {
  SessionPortError,
  type SessionRuntimePort,
  type SessionStartRequest,
  type SessionStartResult,
} from "../../application/sessions/runtimePort.js";

/** Async queue the test pushes runtime events into; the consumer pulls them with back-pressure. */
class EventQueue implements AsyncIterable<RuntimeOutputEvent> {
  private readonly items: RuntimeOutputEvent[] = [];
  private waiter: ((result: IteratorResult<RuntimeOutputEvent>) => void) | undefined;
  private rejecter: ((error: Error) => void) | undefined;
  private finished = false;
  private failure: Error | undefined;
  pulled = 0;

  push(event: RuntimeOutputEvent): void {
    if (this.finished) return;
    if (this.waiter !== undefined) {
      const resolve = this.waiter;
      this.waiter = undefined;
      this.rejecter = undefined;
      this.pulled += 1;
      resolve({ value: event, done: false });
    } else {
      this.items.push(event);
    }
  }

  end(): void {
    this.finished = true;
    if (this.waiter !== undefined) {
      const resolve = this.waiter;
      this.waiter = undefined;
      this.rejecter = undefined;
      resolve({ value: undefined, done: true });
    }
  }

  fail(error: Error): void {
    this.finished = true;
    this.failure = error;
    if (this.rejecter !== undefined) {
      const reject = this.rejecter;
      this.waiter = undefined;
      this.rejecter = undefined;
      reject(error);
    }
  }

  get isFinished(): boolean {
    return this.finished;
  }

  [Symbol.asyncIterator](): AsyncIterator<RuntimeOutputEvent> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) {
          this.pulled += 1;
          return Promise.resolve({ value: item, done: false });
        }
        if (this.failure !== undefined) return Promise.reject(this.failure);
        if (this.finished) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve, reject) => {
          this.waiter = resolve;
          this.rejecter = reject;
        });
      },
      return: () => {
        this.end();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

export type FakeStopMode = "stopped" | "failed" | "unknown" | "stopped_without_evidence";

export type FakeEmit = {
  outputType?: RuntimeOutputEvent["outputType"];
  text?: string;
  state?: SessionLifecycle;
  errorCode?: string;
  eventId?: string;
  sequence?: number;
  occurredAt?: string;
};

type FakeSession = {
  request: SessionStartRequest;
  handle: RuntimeSessionHandle;
  queue: EventQueue;
  alive: boolean;
};

const verified = (): EvidenceRef[] => [
  { source: "fake.runtime", occurredAt: new Date().toISOString(), status: "verified" },
];

/**
 * Scriptable SessionRuntimePort for tests: nothing is spawned. The test drives the runtime's output
 * (`stdout`, `state`, `emit`), its death (`crash`), and how `stop`/`send`/`start` answer. `calls` records
 * every request the supervisor made, so a test can assert that a refused start never reached the runtime.
 */
export class FakeSessionRuntime implements SessionRuntimePort {
  unavailable: SessionRuntimePort["unavailable"];
  readonly calls = {
    start: [] as SessionStartRequest[],
    send: [] as { handle: RuntimeSessionHandle; text: string }[],
    stop: [] as StopSessionInput[],
  };
  /** How the next starts answer: resolve with a handle, reject, or resolve with a handle that proves nothing. */
  startMode: "ok" | "reject" | "unverified_handle" | "wrong_session" = "ok";
  rejectWith: Error = new SessionPortError("SESSION_START_FAILED", "fake start failure");
  stopMode: FakeStopMode = "stopped";
  sendMode: "ok" | "reject" = "ok";
  /** Reported as the process identity of every started session (server-internal). */
  processIdentity: { pid: number; startedAt: string } | undefined;
  private startGate: Promise<void> | undefined;
  private stopGate: Promise<void> | undefined;
  private readonly sessions = new Map<string, FakeSession>();
  private counter = 0;

  /** Holds every `start` until the returned function is called (a slow start). */
  holdStart(): () => void {
    let release: () => void = () => undefined;
    this.startGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  /** Holds every `stop` until the returned function is called (a slow stop). */
  holdStop(): () => void {
    let release: () => void = () => undefined;
    this.stopGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  async start(request: SessionStartRequest): Promise<SessionStartResult> {
    this.calls.start.push(request);
    if (this.startGate !== undefined) await this.startGate;
    if (this.startMode === "reject") throw this.rejectWith;
    const sessionId = request.session.sessionId;
    const handle: RuntimeSessionHandle = {
      sessionId: this.startMode === "wrong_session" ? randomUUID() : sessionId,
      runtimeId: request.session.runtimeId,
      nativeHandleId: `fake-${String(++this.counter)}`,
      createdAt: new Date().toISOString(),
      evidence: this.startMode === "unverified_handle" ? [{ source: "fake.runtime", occurredAt: new Date().toISOString(), status: "unknown" }] : verified(),
    };
    const queue = new EventQueue();
    this.sessions.set(sessionId, { request, handle, queue, alive: true });
    return { handle, output: queue, ...(this.processIdentity === undefined ? {} : { process: this.processIdentity }) };
  }

  send(handle: RuntimeSessionHandle, text: string): Promise<void> {
    this.calls.send.push({ handle, text });
    if (this.sendMode === "reject") {
      return Promise.reject(new SessionPortError("SESSION_RESUME_UNAVAILABLE", "fake send refused"));
    }
    return Promise.resolve();
  }

  async stop(input: StopSessionInput): Promise<RuntimeStopResult> {
    this.calls.stop.push(input);
    if (this.stopGate !== undefined) await this.stopGate;
    const session = this.sessions.get(input.handle.sessionId);
    const base = { handle: input.handle, stoppedAt: new Date().toISOString() };
    switch (this.stopMode) {
      case "stopped":
        if (session !== undefined) this.finish(session);
        return { ...base, lifecycle: "stopped", evidence: verified() };
      case "stopped_without_evidence":
        return { ...base, lifecycle: "stopped", evidence: [] };
      case "failed":
        return { handle: input.handle, lifecycle: "failed", evidence: verified() };
      case "unknown":
        return { handle: input.handle, lifecycle: "unknown", evidence: [] };
    }
  }

  private finish(session: FakeSession): void {
    session.alive = false;
    session.queue.end();
  }

  private sessionOf(sessionId: string): FakeSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined) throw new Error(`fake runtime has no session ${sessionId}`);
    return session;
  }

  /** Pushes one runtime event; ids default to unique values. */
  emit(sessionId: string, event: FakeEmit): RuntimeOutputEvent {
    const session = this.sessionOf(sessionId);
    const full: RuntimeOutputEvent = {
      sessionId,
      eventId: event.eventId ?? `evt-${randomUUID()}`,
      occurredAt: event.occurredAt ?? new Date().toISOString(),
      outputType: event.outputType ?? (event.state === undefined ? "stdout" : "state"),
      ...(event.sequence === undefined ? {} : { sequence: event.sequence }),
      payload: {
        ...(event.text === undefined ? {} : { text: event.text }),
        ...(event.state === undefined ? {} : { state: event.state }),
        ...(event.errorCode === undefined ? {} : { errorCode: event.errorCode }),
      },
    };
    session.queue.push(full);
    return full;
  }

  stdout(sessionId: string, text: string): RuntimeOutputEvent {
    return this.emit(sessionId, { outputType: "stdout", text });
  }

  state(sessionId: string, state: SessionLifecycle, errorCode?: string): RuntimeOutputEvent {
    return this.emit(sessionId, { outputType: "state", state, ...(errorCode === undefined ? {} : { errorCode }) });
  }

  /** The process died without a final state event: the stream just ends. */
  crash(sessionId: string): void {
    this.finish(this.sessionOf(sessionId));
  }

  /** The stream breaks with an error instead of ending. */
  breakStream(sessionId: string, error: Error = new Error("fake stream broke")): void {
    const session = this.sessionOf(sessionId);
    session.alive = false;
    session.queue.fail(error);
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  requestOf(sessionId: string): SessionStartRequest {
    return this.sessionOf(sessionId).request;
  }

  /** Ids of sessions whose "process" was started and not stopped/crashed: what would be orphaned. */
  aliveSessionIds(): string[] {
    return [...this.sessions.entries()].filter(([, session]) => session.alive).map(([id]) => id);
  }
}
