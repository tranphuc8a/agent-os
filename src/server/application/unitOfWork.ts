import type { Db } from "../infrastructure/sqlite/database.js";
import type { EventJournal, NewDomainEvent, StoredEvent } from "../infrastructure/sqlite/eventJournal.js";
import type { EventBus } from "./eventBus.js";

export type DomainEventBus = EventBus<StoredEvent>;

export type UnitOfWorkDeps = { db: Db; journal: EventJournal; bus: DomainEventBus };

/** Handle passed to the unit-of-work callback. Valid only while the callback runs. */
export type Tx = {
  /** The connection owning the open transaction; pass it to repositories. */
  readonly db: Db;
  /** Appends to the journal inside this transaction; published only after commit. */
  appendEvent<T>(event: NewDomainEvent<T>): StoredEvent<T>;
};

/**
 * Runs `fn` in one BEGIN IMMEDIATE transaction (state + events commit together), then, only after
 * a successful commit, publishes the events appended through `tx.appendEvent` in append order.
 * If `fn` throws, nothing is committed and nothing is published. `fn` must be synchronous.
 */
export function withTransaction<T>(deps: UnitOfWorkDeps, fn: (tx: Tx) => T): T {
  const { db, journal, bus } = deps;
  if (db.inTransaction) throw new Error("withTransaction cannot be nested");
  const pending: StoredEvent[] = [];
  let open = true;
  const tx: Tx = {
    db,
    appendEvent: (event) => {
      if (!open) throw new Error("tx used after its transaction ended");
      const stored = journal.append(db, event);
      pending.push(stored);
      return stored;
    },
  };
  let result: T;
  try {
    result = db
      .transaction(() => {
        const value = fn(tx);
        if (value instanceof Promise) {
          // Async work cannot hold a SQLite transaction open; roll back rather than commit early.
          throw new TypeError("withTransaction callback must be synchronous");
        }
        return value;
      })
      .immediate();
  } finally {
    open = false;
  }
  // Committed. Publication cannot fail the outcome: the bus isolates listener errors.
  for (const event of pending) bus.publish(event);
  return result;
}
