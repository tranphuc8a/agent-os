import { useEffect, useState } from "react";
import { createEventsApi } from "./eventsApi.js";
import {
  createEventStreamController,
  INITIAL_SNAPSHOT,
  type EventSourceLike,
  type EventStreamDeps,
  type EventStreamSnapshot,
} from "./eventStreamController.js";

/** Wraps the browser EventSource in the narrow interface the controller uses. */
export function createBrowserEventSource(url: string): EventSourceLike {
  // Same origin: the session cookie is sent automatically.
  const native = new EventSource(url);
  return {
    get readyState() {
      return native.readyState;
    },
    close: () => {
      native.close();
    },
    addEventListener: (type, listener) => {
      native.addEventListener(type, (event) => {
        listener({ data: event instanceof MessageEvent ? (event.data as unknown) : undefined });
      });
    },
  };
}

const defaultDeps: EventStreamDeps = {
  createSource: createBrowserEventSource,
  api: createEventsApi(),
};

/**
 * Runs the single application-wide event stream. Call it once (AppLayout) and pass the snapshot
 * down; a second call would open a second connection. `deps` is injectable for tests.
 */
export function useEventStream(deps: EventStreamDeps = defaultDeps): EventStreamSnapshot {
  const [snapshot, setSnapshot] = useState<EventStreamSnapshot>(INITIAL_SNAPSHOT);

  useEffect(() => {
    const controller = createEventStreamController(deps);
    const unsubscribe = controller.subscribe(setSnapshot);
    controller.start();
    return () => {
      unsubscribe();
      controller.stop();
    };
  }, [deps]);

  return snapshot;
}
