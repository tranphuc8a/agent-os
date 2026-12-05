import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "../../src/server/application/eventBus.js";
import { withTransaction, type UnitOfWorkDeps } from "../../src/server/application/unitOfWork.js";
import { ensureDataDir, loadConfig } from "../../src/server/bootstrap/config.js";
import { createContainer } from "../../src/server/bootstrap/container.js";
import { findCommand, saveCommand } from "../../src/server/infrastructure/sqlite/commandRepository.js";
import { openDatabase, type Db } from "../../src/server/infrastructure/sqlite/database.js";
import {
  DuplicateEventError,
  EventJournal,
  InvalidEventError,
  type NewDomainEvent,
  type StoredEvent,
} from "../../src/server/infrastructure/sqlite/eventJournal.js";
import {
  MigrationError,
  currentSchemaVersion,
  runMigrations,
} from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS, type Migration } from "../../src/server/infrastructure/sqlite/migrations.js";

let tmp: string;
const opened: Db[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-test-"));
});

afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function open(file: string): Db {
  const db = openDatabase(file);
  opened.push(db);
  return db;
}

function memoryDb(): Db {
  const db = open(":memory:");
  runMigrations(db);
  return db;
}

function newEvent(overrides: Partial<NewDomainEvent> = {}): NewDomainEvent {
  return {
    entityType: "run",
    entityId: randomUUID(),
    eventType: "run.created",
    occurredAt: new Date().toISOString(),
    source: "test",
    correlationId: randomUUID(),
    payload: { hello: "world" },
    ...overrides,
  };
}

function setup(): UnitOfWorkDeps & { onError: ReturnType<typeof vi.fn> } {
  const db = memoryDb();
  const onError = vi.fn();
  return { db, journal: new EventJournal(db), bus: new EventBus<StoredEvent>(onError), onError };
}

function count(db: Db, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe("openDatabase", () => {
  it("applies the required pragmas on a file database", () => {
    const db = open(path.join(tmp, "a.db"));
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
    expect(db.pragma("synchronous", { simple: true })).toBe(1); // NORMAL
  });

  it("supports :memory:", () => {
    const db = open(":memory:");
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db.prepare("SELECT 1 AS x").get()).toEqual({ x: 1 });
  });
});

// Mechanics tests below add migrations on top of whatever the build ships.
const SHIPPED = MIGRATIONS.length;
const NEXT = SHIPPED + 1;

describe("migrations", () => {
  it("applies once and is idempotent across reopen", () => {
    const file = path.join(tmp, "m.db");
    const first = open(file);
    expect(runMigrations(first)).toEqual({
      applied: MIGRATIONS.map((m) => m.version),
      currentVersion: SHIPPED,
    });
    const appliedAt = first.prepare("SELECT applied_at FROM schema_migrations").get();
    first.close();

    const second = open(file);
    expect(runMigrations(second)).toEqual({ applied: [], currentVersion: SHIPPED });
    expect(count(second, "schema_migrations")).toBe(SHIPPED);
    expect(second.prepare("SELECT applied_at FROM schema_migrations").get()).toEqual(appliedAt);
    expect(currentSchemaVersion(second)).toBe(SHIPPED);
  });

  it("creates events and commands tables", () => {
    const db = memoryDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toEqual(expect.arrayContaining(["commands", "events", "schema_migrations"]));
  });

  it("applies later migrations incrementally, each recorded with a checksum", () => {
    const db = open(":memory:");
    const v2: Migration = { version: NEXT, name: "extra", sql: "CREATE TABLE extra (id INTEGER PRIMARY KEY);" };
    runMigrations(db);
    expect(runMigrations(db, [...MIGRATIONS, v2])).toEqual({ applied: [NEXT], currentVersion: NEXT });
    const rows = db.prepare("SELECT version, checksum FROM schema_migrations ORDER BY version").all() as {
      version: number;
      checksum: string;
    }[];
    expect(rows.map((r) => r.version)).toEqual([...MIGRATIONS.map((m) => m.version), NEXT]);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.checksum))).toBe(true);
  });

  it("rolls back a failing migration without recording it", () => {
    const db = open(":memory:");
    runMigrations(db);
    const bad: Migration = {
      version: NEXT,
      name: "bad",
      sql: "CREATE TABLE half_done (id INTEGER); THIS IS NOT SQL;",
    };
    expect(() => runMigrations(db, [...MIGRATIONS, bad])).toThrow();
    expect(currentSchemaVersion(db)).toBe(SHIPPED);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'half_done'").get()).toBeUndefined();
  });

  it("refuses when an applied migration's checksum changed", () => {
    const db = open(":memory:");
    runMigrations(db);
    const tampered = MIGRATIONS.map((m) => ({ ...m, sql: `${m.sql}\n-- edited` }));
    expect(() => runMigrations(db, tampered)).toThrow(MigrationError);
    expect(() => runMigrations(db, tampered)).toThrow(/checksum mismatch/);
  });

  it("refuses a database tampered in schema_migrations", () => {
    const db = open(":memory:");
    runMigrations(db);
    db.prepare("UPDATE schema_migrations SET checksum = 'deadbeef' WHERE version = 1").run();
    expect(() => runMigrations(db)).toThrow(/checksum mismatch/);
  });

  it("refuses a database newer than the build", () => {
    const file = path.join(tmp, "n.db");
    const db = open(file);
    const v2: Migration = { version: NEXT, name: "extra", sql: "CREATE TABLE extra (id INTEGER);" };
    runMigrations(db, [...MIGRATIONS, v2]);
    db.close();
    const reopened = open(file);
    expect(() => runMigrations(reopened)).toThrow(/newer than this build/);
  });

  it("refuses duplicate or gapped migration definitions", () => {
    const db = open(":memory:");
    const m = (version: number): Migration => ({ version, name: `m${version}`, sql: "SELECT 1;" });
    expect(() => runMigrations(db, [m(1), m(1)])).toThrow(/duplicate/);
    expect(() => runMigrations(db, [m(1), m(3)])).toThrow(/contiguous/);
    expect(() => runMigrations(db, [m(2)])).toThrow(/contiguous/);
    expect(currentSchemaVersion(db)).toBe(0);
  });

  it("refuses applied versions with a gap", () => {
    const db = open(":memory:");
    runMigrations(db);
    db.prepare(`INSERT INTO schema_migrations VALUES (${NEXT + 1}, 'x', 'y', 'z')`).run();
    const defs: Migration[] = [
      ...MIGRATIONS,
      { version: NEXT, name: "two", sql: "SELECT 1;" },
      { version: NEXT + 1, name: "three", sql: "SELECT 1;" },
    ];
    expect(() => runMigrations(db, defs)).toThrow(/gap/);
  });
});

describe("events table", () => {
  it("rejects UPDATE and DELETE via triggers", () => {
    const db = memoryDb();
    new EventJournal(db).append(db, newEvent());
    expect(() => db.prepare("UPDATE events SET source = 'x'").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM events").run()).toThrow(/append-only/);
    expect(count(db, "events")).toBe(1);
  });

  it("rejects INSERT OR REPLACE / REPLACE INTO over an existing event (recursive_triggers)", () => {
    const db = memoryDb();
    const stored = new EventJournal(db).append(db, newEvent());
    const insert = (verb: string, conflict: "event_id" | "seq"): void => {
      db.prepare(
        `${verb} INTO events (seq, event_id, entity_type, entity_id, event_type, occurred_at, source, correlation_id, payload_json)
         VALUES (?, ?, 'x', 'x', 'Forged', '2026-12-01T10:00:00.000Z', 'x', 'x', '{}')`,
      ).run(conflict === "seq" ? stored.seq : 999, conflict === "event_id" ? stored.eventId : randomUUID());
    };
    for (const verb of ["INSERT OR REPLACE", "REPLACE"]) {
      expect(() => insert(verb, "event_id")).toThrow(/append-only/);
      expect(() => insert(verb, "seq")).toThrow(/append-only/);
    }
    expect(db.pragma("recursive_triggers", { simple: true })).toBe(1);
    const rows = db.prepare("SELECT event_type, event_id FROM events").all() as { event_type: string; event_id: string }[];
    expect(rows).toEqual([{ event_type: stored.eventType, event_id: stored.eventId }]);
  });
});

describe("EventJournal", () => {
  it("assigns increasing seq and generates eventId when omitted", () => {
    const db = memoryDb();
    const journal = new EventJournal(db);
    const a = journal.append(db, newEvent());
    const b = journal.append(db, newEvent({ eventId: "fixed-id" }));
    expect(b.seq).toBe(a.seq + 1);
    expect(a.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(b.eventId).toBe("fixed-id");
    expect(journal.latestSeq()).toBe(b.seq);
  });

  it("latestSeq is 0 on an empty journal", () => {
    const db = memoryDb();
    expect(new EventJournal(db).latestSeq()).toBe(0);
  });

  it("readAfter returns events in order with cursor semantics", () => {
    const db = memoryDb();
    const journal = new EventJournal(db);
    const stored = [1, 2, 3, 4, 5].map((n) => journal.append(db, newEvent({ payload: { n }, sequence: n })));
    const all = journal.readAfter(0, 100);
    expect(all.map((e) => e.seq)).toEqual(stored.map((e) => e.seq));
    expect(all[2]).toMatchObject({ payload: { n: 3 }, sequence: 3, eventId: stored[2]?.eventId });

    const page1 = journal.readAfter(0, 2);
    expect(page1.map((e) => e.seq)).toEqual([1, 2]);
    const page2 = journal.readAfter(page1.at(-1)?.seq ?? 0, 2);
    expect(page2.map((e) => e.seq)).toEqual([3, 4]);
    expect(journal.readAfter(5, 10)).toEqual([]);
    expect(journal.readAfter(999, 10)).toEqual([]);
  });

  it("omits sequence when not supplied and round-trips payload JSON", () => {
    const db = memoryDb();
    const journal = new EventJournal(db);
    journal.append(db, newEvent({ payload: { nested: [1, { a: null }], s: "é" } }));
    const [event] = journal.readAfter(0, 1);
    expect(event).toBeDefined();
    expect("sequence" in (event ?? {})).toBe(false);
    expect(event?.payload).toEqual({ nested: [1, { a: null }], s: "é" });
  });

  it("rejects a duplicate eventId", () => {
    const db = memoryDb();
    const journal = new EventJournal(db);
    journal.append(db, newEvent({ eventId: "dup" }));
    expect(() => journal.append(db, newEvent({ eventId: "dup" }))).toThrow(DuplicateEventError);
    expect(count(db, "events")).toBe(1);
  });

  it("rejects events failing the shared schema", () => {
    const db = memoryDb();
    const journal = new EventJournal(db);
    expect(() => journal.append(db, newEvent({ entityId: "not-a-uuid" }))).toThrow(InvalidEventError);
    expect(() => journal.append(db, newEvent({ occurredAt: "yesterday" }))).toThrow(InvalidEventError);
    expect(() => journal.append(db, newEvent({ sequence: -1 }))).toThrow(InvalidEventError);
    expect(count(db, "events")).toBe(0);
  });

  it("validates readAfter arguments", () => {
    const journal = new EventJournal(memoryDb());
    expect(() => journal.readAfter(-1, 10)).toThrow(RangeError);
    expect(() => journal.readAfter(0, 0)).toThrow(RangeError);
    expect(() => journal.readAfter(1.5, 10)).toThrow(RangeError);
  });
});

describe("withTransaction (publish-after-commit)", () => {
  it("publishes exactly once, after commit, with seq", () => {
    const deps = setup();
    const seen: { event: StoredEvent; visibleInDb: boolean; inTransaction: boolean }[] = [];
    deps.bus.subscribe((event) => {
      seen.push({
        event,
        inTransaction: deps.db.inTransaction,
        visibleInDb: deps.journal.readAfter(0, 10).some((e) => e.eventId === event.eventId),
      });
    });
    const result = withTransaction(deps, (tx) => {
      tx.appendEvent(newEvent({ eventType: "a" }));
      tx.appendEvent(newEvent({ eventType: "b" }));
      expect(seen).toHaveLength(0); // nothing published while the transaction is open
      return "done";
    });
    expect(result).toBe("done");
    expect(seen.map((s) => s.event.eventType)).toEqual(["a", "b"]);
    expect(seen.every((s) => !s.inTransaction && s.visibleInDb)).toBe(true);
    expect(seen.map((s) => s.event.seq)).toEqual([1, 2]);
    expect(count(deps.db, "events")).toBe(2);
  });

  it("rolls back state and events and publishes nothing when fn throws", () => {
    const deps = setup();
    deps.db.exec("CREATE TABLE state (v TEXT)");
    const listener = vi.fn();
    deps.bus.subscribe(listener);
    expect(() =>
      withTransaction(deps, (tx) => {
        tx.db.prepare("INSERT INTO state VALUES ('x')").run();
        tx.appendEvent(newEvent());
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(count(deps.db, "events")).toBe(0);
    expect(count(deps.db, "state")).toBe(0);
    expect(listener).not.toHaveBeenCalled();
    expect(deps.db.inTransaction).toBe(false);
  });

  it("rolls back and publishes nothing when a later append fails", () => {
    const deps = setup();
    const listener = vi.fn();
    deps.bus.subscribe(listener);
    expect(() =>
      withTransaction(deps, (tx) => {
        tx.appendEvent(newEvent({ eventId: "same" }));
        tx.appendEvent(newEvent({ eventId: "same" }));
      }),
    ).toThrow(DuplicateEventError);
    expect(count(deps.db, "events")).toBe(0);
    expect(listener).not.toHaveBeenCalled();
  });

  it("isolates a failing listener from others and from the committed outcome", () => {
    const deps = setup();
    const good = vi.fn();
    deps.bus.subscribe(() => {
      throw new Error("sync listener failure");
    });
    deps.bus.subscribe(() => Promise.reject(new Error("async listener failure")));
    deps.bus.subscribe(good);
    expect(withTransaction(deps, (tx) => tx.appendEvent(newEvent()).seq)).toBe(1);
    expect(good).toHaveBeenCalledTimes(1);
    expect(count(deps.db, "events")).toBe(1);
  });

  it("reports listener errors to the handler", async () => {
    const deps = setup();
    deps.bus.subscribe(() => {
      throw new Error("sync");
    });
    deps.bus.subscribe(() => Promise.reject(new Error("async")));
    withTransaction(deps, (tx) => tx.appendEvent(newEvent()));
    await new Promise((resolve) => setImmediate(resolve));
    expect(deps.onError).toHaveBeenCalledTimes(2);
  });

  it("rejects nested transactions and async callbacks", () => {
    const deps = setup();
    const listener = vi.fn();
    deps.bus.subscribe(listener);
    expect(() =>
      withTransaction(deps, () => withTransaction(deps, (tx) => tx.appendEvent(newEvent()))),
    ).toThrow(/nested/);
    expect(() =>
      withTransaction(deps, (tx) => {
        tx.appendEvent(newEvent());
        return Promise.resolve(1) as unknown as number;
      }),
    ).toThrow(/synchronous/);
    expect(count(deps.db, "events")).toBe(0);
    expect(listener).not.toHaveBeenCalled();
  });

  it("refuses tx use after the transaction ended", () => {
    const deps = setup();
    let leaked: ((e: NewDomainEvent) => unknown) | undefined;
    withTransaction(deps, (tx) => {
      leaked = (e) => tx.appendEvent(e);
    });
    expect(() => leaked?.(newEvent())).toThrow(/after its transaction ended/);
  });

  it("allows a listener to start a new transaction", () => {
    const deps = setup();
    let chained = false;
    deps.bus.subscribe((event) => {
      if (event.eventType === "first" && !chained) {
        chained = true;
        withTransaction(deps, (tx) => tx.appendEvent(newEvent({ eventType: "second" })));
      }
    });
    withTransaction(deps, (tx) => tx.appendEvent(newEvent({ eventType: "first" })));
    expect(deps.journal.readAfter(0, 10).map((e) => e.eventType)).toEqual(["first", "second"]);
  });
});

describe("EventBus", () => {
  it("unsubscribe stops delivery", () => {
    const bus = new EventBus<number>();
    const listener = vi.fn();
    const off = bus.subscribe(listener);
    bus.publish(1);
    off();
    bus.publish(2);
    expect(listener.mock.calls).toEqual([[1]]);
  });
});

describe("commandRepository", () => {
  const record = (id: string) => ({
    commandId: id,
    operation: "run.start",
    correlationId: randomUUID(),
    status: "completed" as const,
    payloadHash: "a".repeat(64),
    result: { ok: true, data: { runId: "r" } },
    createdAt: new Date().toISOString(),
  });

  it("saves and finds a command, undefined when absent", () => {
    const db = memoryDb();
    const id = randomUUID();
    expect(findCommand(db, id)).toBeUndefined();
    const r = record(id);
    saveCommand(db, r);
    expect(findCommand(db, id)).toEqual(r);
  });

  it("never overwrites an existing commandId and enforces status", () => {
    const db = memoryDb();
    const id = randomUUID();
    saveCommand(db, record(id));
    expect(() => saveCommand(db, record(id))).toThrow();
    expect(() => saveCommand(db, { ...record(randomUUID()), status: "pending" as never })).toThrow();
  });

  it("is atomic with events inside withTransaction", () => {
    const deps = setup();
    const id = randomUUID();
    expect(() =>
      withTransaction(deps, (tx) => {
        saveCommand(tx.db, record(id));
        tx.appendEvent(newEvent());
        throw new Error("fail");
      }),
    ).toThrow("fail");
    expect(findCommand(deps.db, id)).toBeUndefined();
  });
});

describe("createContainer", () => {
  it("creates the data dir, opens the DB, migrates, and survives reopen", () => {
    const dataDir = path.join(tmp, "nested", "agent-os");
    const config = loadConfig({ AGENT_OS_DATA_DIR: dataDir });
    const first = createContainer(config);
    expect(first.schemaVersion).toBe(MIGRATIONS.length);
    expect(fs.existsSync(path.join(dataDir, "agent-os.db"))).toBe(true);
    if (process.platform !== "win32") expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700);
    withTransaction(first, (tx) => tx.appendEvent(newEvent()));
    first.close();
    expect(first.db.open).toBe(false);
    first.close(); // idempotent

    const second = createContainer(config);
    expect(second.journal.latestSeq()).toBe(1);
    second.close();
  });

  it("refuses to start on a newer database and closes it", () => {
    const dataDir = path.join(tmp, "newer");
    ensureDataDir(dataDir);
    const dbPath = path.join(dataDir, "agent-os.db");
    const db = open(dbPath);
    runMigrations(db, [...MIGRATIONS, { version: MIGRATIONS.length + 1, name: "future", sql: "SELECT 1;" }]);
    db.close();
    expect(() => createContainer(loadConfig({ AGENT_OS_DATA_DIR: dataDir }))).toThrow(/newer than this build/);
  });
});
