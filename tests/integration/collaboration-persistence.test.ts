import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordTransportEvidence } from "../../src/server/application/collaboration/index.js";
import { COLLABORATION_USER_ID } from "../../src/shared/contracts/index.js";
import { openDatabase } from "../../src/server/infrastructure/sqlite/database.js";
import { checksumOf, currentSchemaVersion, runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import { setupCollaboration, unwrap, type CollabEnv } from "./helpers/collaborationKit.js";
import { HOST_HEADER, startHarness } from "./helpers/harness.js";

let tmp: string;
const live: CollabEnv[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-collab-"));
});

afterEach(async () => {
  for (const env of live.splice(0)) await env.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function open(dbPath?: string): Promise<CollabEnv> {
  const env = await setupCollaboration(dbPath === undefined ? {} : { dbPath, dataDir: tmp });
  live.push(env);
  return env;
}

const now = () => new Date().toISOString();
const hash = "a".repeat(64);

function insertMessageRow(env: CollabEnv, overrides: Record<string, unknown> = {}): string {
  const row = {
    message_id: randomUUID(),
    kind: "report",
    origin: "agent",
    sender_id: env.contributor,
    sender_kind: "agent",
    recipient_id: env.owner,
    recipient_kind: "agent",
    content: "x",
    correlation_id: randomUUID(),
    request_hash: hash,
    created_event_id: randomUUID(),
    created_at: now(),
    ...overrides,
  };
  const columns = Object.keys(row);
  env.h.container.db
    .prepare(`INSERT INTO messages (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...Object.values(row));
  return row.message_id;
}

describe("migration 11 (messages, handoffs, attempts, transport evidence)", () => {
  it("is the next migration after 10, contiguous, and the database reaches it", async () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_m, i) => i + 1));
    expect(MIGRATIONS.find((m) => m.version === 11)?.name).toBe("collaboration_messages_handoffs_transport_evidence");
    expect(MIGRATIONS.length).toBeGreaterThanOrEqual(11);
    const env = await open();
    expect(currentSchemaVersion(env.h.container.db)).toBe(MIGRATIONS.length);
    const tables = env.h.container.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('messages','handoffs','message_attempts','message_transport_events')")
      .all();
    expect(tables).toHaveLength(4);
  });

  it("applies on top of a database that already holds version 10 data and leaves that data untouched", () => {
    const db = openDatabase(":memory:");
    try {
      expect(runMigrations(db, MIGRATIONS.slice(0, 10))).toEqual({ applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], currentVersion: 10 });
      const stamp = "2026-12-05T10:00:00.000Z";
      const projectId = randomUUID();
      const taskId = randomUUID();
      db.prepare(
        `INSERT INTO projects (project_id, name, workspace_path, metadata_json, lifecycle, accessibility,
           accessibility_checked_at, accessibility_evidence_json, search_text, created_at, updated_at)
         VALUES (?, 'P', '/p', '{}', 'active', 'available', ?, '[]', 'p', ?, ?)`,
      ).run(projectId, stamp, stamp, stamp);
      db.prepare(
        `INSERT INTO tasks (task_id, project_id, title, priority, lifecycle, search_text, created_at, updated_at)
         VALUES (?, ?, 'T', 'low', 'pending', 't', ?, ?)`,
      ).run(taskId, projectId, stamp, stamp);
      db.prepare(
        `INSERT INTO events (event_id, entity_type, entity_id, event_type, occurred_at, source, correlation_id, payload_json)
         VALUES (?, 'task', ?, 'TaskCreated', ?, 'task-management', ?, '{}')`,
      ).run(randomUUID(), taskId, stamp, randomUUID());
      const tasksBefore = db.prepare("SELECT * FROM tasks").all();
      const eventsBefore = db.prepare("SELECT * FROM events").all();

      expect(runMigrations(db)).toEqual({ applied: MIGRATIONS.slice(10).map((m) => m.version), currentVersion: MIGRATIONS.length });
      expect(db.prepare("SELECT * FROM tasks").all()).toEqual(tasksBefore);
      expect(db.prepare("SELECT * FROM events").all()).toEqual(eventsBefore);
      expect(db.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });

      const messageId = randomUUID();
      db.prepare(
        `INSERT INTO messages (message_id, kind, origin, sender_id, sender_kind, recipient_id, recipient_kind, content,
           task_id, correlation_id, request_hash, created_event_id, created_at)
         VALUES (?, 'report', 'browser', ?, 'user', ?, 'agent', 'hi', ?, ?, ?, ?, ?)`,
      ).run(messageId, COLLABORATION_USER_ID, randomUUID(), taskId, randomUUID(), hash, randomUUID(), stamp);
      expect(db.prepare("SELECT task_id FROM messages WHERE message_id = ?").get(messageId)).toEqual({ task_id: taskId });
      expect(runMigrations(db)).toEqual({ applied: [], currentVersion: MIGRATIONS.length });
    } finally {
      db.close();
    }
  });

  it("is checksum-protected like every migration: a changed definition is refused at startup", () => {
    const db = openDatabase(":memory:");
    try {
      runMigrations(db);
      const original = MIGRATIONS[10];
      expect(original).toBeDefined();
      const edited = MIGRATIONS.map((m) => (m.version === 11 ? { ...m, sql: `${m.sql}\n-- edited` } : m));
      expect(checksumOf(edited[10]!)).not.toBe(checksumOf(original!));
      expect(() => runMigrations(db, edited)).toThrow(/checksum/i);
    } finally {
      db.close();
    }
  });
});

describe("append-only and integrity rules in the database", () => {
  async function seeded() {
    const env = await open();
    const message = unwrap((await env.send({ kind: "report", recipientId: env.owner, content: "hello" })).body);
    const handoff = unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "s" })).body);
    return { env, message, handoff };
  }

  it("rejects UPDATE, DELETE and INSERT OR REPLACE on messages, handoffs, attempts and transport evidence", async () => {
    const { env } = await seeded();
    const { db } = env.h.container;
    for (const table of ["messages", "handoffs", "message_attempts", "message_transport_events"]) {
      expect(() => db.exec(`DELETE FROM ${table}`), `${table} delete`).toThrow(/rejected/);
      expect(() => db.exec(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`), `${table} replace`).toThrow(/rejected/);
    }
    expect(() => db.exec("UPDATE messages SET content = 'rewritten'")).toThrow(/immutable: UPDATE rejected/);
    expect(() => db.exec("UPDATE handoffs SET summary = 'rewritten'")).toThrow(/immutable: UPDATE rejected/);
    expect(() => db.exec("UPDATE message_attempts SET requested_by = 'x'")).toThrow(/append-only: UPDATE rejected/);
    expect(() => db.exec("UPDATE message_transport_events SET outcome = 'received'")).toThrow(/append-only: UPDATE rejected/);
  });

  it("has no column that stores a transport state or a handoff state: nothing to overwrite", async () => {
    const { env } = await seeded();
    const { db } = env.h.container;
    const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    for (const table of ["messages", "handoffs", "message_attempts"]) {
      expect(columns(table).filter((name) => /state|status|lifecycle|delivered|received/i.test(name)), table).toEqual([]);
    }
  });

  it("enforces the sender rules of the browser and of the user id", async () => {
    const { env } = await seeded();
    expect(() => insertMessageRow(env, { origin: "browser" })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { sender_kind: "user" })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { sender_id: COLLABORATION_USER_ID })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { recipient_kind: "user" })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { recipient_id: env.contributor })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { kind: "gossip" })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { origin: "other" })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { request_hash: "short" })).toThrow(/CHECK/);
    expect(() => insertMessageRow(env, { task_id: randomUUID() })).toThrow(/FOREIGN KEY/);
    expect(() => insertMessageRow(env, { session_id: randomUUID() })).toThrow(/FOREIGN KEY/);
    expect(() => insertMessageRow(env, { related_message_id: randomUUID() })).toThrow(/FOREIGN KEY/);
    expect(() => insertMessageRow(env, { sender_role: "boss" })).toThrow(/CHECK/);
    expect(() =>
      insertMessageRow(env, { origin: "browser", sender_id: COLLABORATION_USER_ID, sender_kind: "user" }),
    ).not.toThrow();
  });

  it("an idempotency key is unique per sender", async () => {
    const { env } = await seeded();
    insertMessageRow(env, { idempotency_key: "k" });
    expect(() => insertMessageRow(env, { idempotency_key: "k" })).toThrow(/UNIQUE/);
    expect(() => insertMessageRow(env, { idempotency_key: "k", sender_id: env.owner, recipient_id: env.contributor })).not.toThrow();
  });

  it("a handoff row needs a message of kind handoff, one handoff per message and one superseding handoff", async () => {
    const { env, message, handoff } = await seeded();
    const { db } = env.h.container;
    const insertHandoff = (messageId: string, supersedes: string | null) =>
      db
        .prepare(
          `INSERT INTO handoffs (handoff_id, message_id, artifact_refs_json, decisions_json, open_issues_json,
             missing_fields_json, supersedes_handoff_id, created_at)
           VALUES (?, ?, '[]', '[]', '[]', '[]', ?, ?)`,
        )
        .run(randomUUID(), messageId, supersedes, now());
    expect(() => insertHandoff(message.messageId, null)).toThrow(/kind handoff/);
    expect(() => insertHandoff(handoff.message.messageId, null)).toThrow(/UNIQUE/);
    const other = insertMessageRow(env, { kind: "handoff" });
    expect(() => insertHandoff(other, handoff.handoff.handoffId)).not.toThrow();
    const another = insertMessageRow(env, { kind: "handoff" });
    expect(() => insertHandoff(another, handoff.handoff.handoffId)).toThrow(/UNIQUE/);
  });

  it("attempts form a chain and evidence needs an existing attempt and a unique id per message", async () => {
    const { env, message } = await seeded();
    const { db } = env.h.container;
    const attempt = (n: number, retryOf: number | null) =>
      db
        .prepare("INSERT INTO message_attempts (message_id, attempt, retry_of_attempt, requested_by, correlation_id, created_at) VALUES (?, ?, ?, 'u', 'c', ?)")
        .run(message.messageId, n, retryOf, now());
    expect(() => attempt(3, 2)).toThrow(/FOREIGN KEY|CHECK/);
    expect(() => attempt(2, null)).toThrow(/CHECK/);
    expect(() => attempt(2, 2)).toThrow(/CHECK/);
    expect(() => attempt(2, 1)).not.toThrow();
    const evidence = (n: number, id: string, outcome = "sent") =>
      db
        .prepare(
          `INSERT INTO message_transport_events (message_id, attempt, evidence_id, outcome, source, observed_at, recorded_at, journal_event_id, correlation_id)
           VALUES (?, ?, ?, ?, 's', ?, ?, 'e', 'c')`,
        )
        .run(message.messageId, n, id, outcome, now(), now());
    expect(() => evidence(5, "x")).toThrow(/FOREIGN KEY/);
    expect(() => evidence(1, "x", "delivered")).toThrow(/CHECK/);
    expect(() => evidence(1, "x")).not.toThrow();
    expect(() => evidence(1, "x")).toThrow(/UNIQUE/);
    expect(() => evidence(2, "x")).toThrow(/UNIQUE/);
  });

  it("messages are never physically removed with their task or session either (foreign keys restrict)", async () => {
    const { env } = await seeded();
    expect(() => env.h.container.db.prepare("DELETE FROM tasks WHERE task_id = ?").run(env.taskId)).toThrow();
  });
});

describe("persistence across a restart", () => {
  it("reads the same messages, attempts and derived states after reopening the database file", async () => {
    const dbPath = path.join(tmp, "agent-os.db");
    const first = await open(dbPath);
    const handoff = unwrap((await first.handoff({ recipientId: first.owner, taskId: first.taskId, summary: "s" })).body);
    const message = unwrap((await first.send({ kind: "question", recipientId: first.reviewer, content: "q?", taskId: first.taskId })).body);
    first.inTx((tx, ctx) =>
      recordTransportEvidence(tx, ctx, {
        messageId: handoff.message.messageId,
        attempt: 1,
        evidenceId: "f1",
        outcome: "failed",
        source: "transport.test",
        observedAt: now(),
      }),
    );
    const snapshot = {
      handoff: unwrap((await first.handoffDetail(handoff.handoff.handoffId)).body),
      message: unwrap((await first.message(message.messageId)).body),
      list: unwrap((await first.list(`taskId=${first.taskId}&order=asc`)).body),
    };
    expect(snapshot.handoff.handoff.state).toBe("failed");
    await first.close();
    live.splice(live.indexOf(first), 1);

    const h = await startHarness({ dbPath, dataDir: tmp });
    try {
      const auth = await h.login();
      expect(currentSchemaVersion(h.container.db)).toBe(MIGRATIONS.length);
      const get = async (url: string) => {
        const res = await h.app.inject({ method: "GET", url, headers: { host: HOST_HEADER, cookie: auth.cookie } });
        return res.json<{ data: unknown }>().data;
      };
      expect(await get(`/api/collaboration/handoffs/${handoff.handoff.handoffId}`)).toEqual(snapshot.handoff);
      expect(await get(`/api/collaboration/messages/${message.messageId}`)).toEqual(snapshot.message);
      expect(await get(`/api/collaboration/messages?taskId=${first.taskId}&order=asc`)).toEqual(snapshot.list);
    } finally {
      await h.close();
    }
  });
});
