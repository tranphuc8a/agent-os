export type Listener<E> = (event: E) => void | Promise<void>;
export type ListenerErrorHandler = (error: unknown) => void;

/**
 * In-process typed pub/sub. A failing listener (sync throw or rejected promise) is reported to
 * `onListenerError` and never affects other listeners or the caller of `publish`.
 */
export class EventBus<E> {
  private readonly listeners = new Set<Listener<E>>();

  constructor(
    private readonly onListenerError: ListenerErrorHandler = (error) => {
      console.error("agent-os: event listener failed:", error instanceof Error ? error.message : error);
    },
  ) {}

  subscribe(listener: Listener<E>): () => void {
    // Wrap so the same function subscribed twice yields two independent subscriptions.
    const entry: Listener<E> = (event) => listener(event);
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  }

  publish(event: E): void {
    for (const listener of [...this.listeners]) {
      try {
        const result = listener(event);
        if (result instanceof Promise) result.catch(this.onListenerError);
      } catch (error) {
        this.onListenerError(error);
      }
    }
  }
}
