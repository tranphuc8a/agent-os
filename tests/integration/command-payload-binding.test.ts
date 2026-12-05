import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canonicalJson, payloadHashOf } from "../../src/server/application/canonicalJson.js";
import { CommandRegistry, defineCommand, executeCommand } from "../../src/server/application/commands.js";
import { pingCommand } from "../../src/server/application/systemCommands.js";
import { createContainer } from "../../src/server/bootstrap/container.js";
import { findCommand } from "../../src/server/infrastructure/sqlite/commandRepository.js";
import { openDatabase, type Db } from "../../src/server/infrastructure/sqlite/database.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import {
  MigrationError,
  checksumOf,
  currentSchemaVersion,
  runMigrations,
} from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import type { ApiResult } from "../../src/shared/contracts/index.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";

let harness: Harness | undefined;
let tmp: string;
const opened: Db[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-binding-"));
});

afterEach(async () => {
  await harness?.close();
  harness = undefined;
  for (const db of opened.splice(0)) if (db.open) db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const objectCommand = defineCommand({
  name: "test.object",
  payloadSchema: z.strictObject({ a: z.number().optional(), b: z.object({ x: z.string(), y: z.array(z.number()) }).optional() }),
  handler: (tx, _payload, ctx) => {
    tx.appendEvent({
      entityType: "test",
      entityId: randomUUID(),
      eventType: "TestObject",
      occurredAt: ctx.now(),
      source: "test.owner",
      correlationId: ctx.correlationId,
      payload: {},
    });
    return { data: {} };
  },
});

function counts(h: Harness): { events: number; commands: number } {
  const n = (table: string) => (h.container.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { events: n("events"), commands: n("commands") };
}

describe("canonical JSON", () => {
  it("is independent of key order, nested too, but sensitive to array order and values", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } })).toBe(
      canonicalJson({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 }),
    );
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: "1" }));
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
    expect(canonicalJson({})).toBe("{}");
    expect(payloadHashOf({ note: "x" })).toMatch(/^[0-9a-f]{64}$/);
    expect(payloadHashOf({ note: "x" })).not.toBe(payloadHashOf({ note: "y" }));
  });

  it("keeps an own __proto__ key as data and rejects cycles", () => {
    const withProto = JSON.parse('{"__proto__":{"x":1},"a":1}') as unknown;
    expect(canonicalJson(withProto)).toBe('{"__proto__":{"x":1},"a":1}');
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    expect(() => canonicalJson(cyclic)).toThrow(/cyclic/);
  });
});

describe("payload binding over HTTP", () => {
  async function setup(): Promise<{ h: Harness; auth: Auth }> {
    const h = await startHarness({ commands: new CommandRegistry([pingCommand, objectCommand]) });
    harness = h;
    return { h, auth: await h.login() };
  }
  const body = (commandId: string, payload: unknown) => ({ commandId, correlationId: randomUUID(), payload });
  const error = (json: unknown) => {
    const parsed = json as ApiResult<unknown>;
    if (parsed.ok) throw new Error("expected error");
    return parsed.error;
  };

  it("replays the stored result for the same commandId and the same payload", async () => {
    const { h, auth } = await setup();
    const id = randomUUID();
    const first = await h.post(auth, "system.ping", body(id, { note: "same" }));
    const second = await h.post(auth, "system.ping", body(id, { note: "same" }));
    expect(second.statusCode).toBe(200);
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    expect(second.json()).toEqual(first.json());
    expect(counts(h)).toEqual({ events: 1, commands: 1 });
  });

  it("answers 409 COMMAND_ID_REUSED for the same commandId with different content and stores nothing", async () => {
    const { h, auth } = await setup();
    const id = randomUUID();
    await h.post(auth, "system.ping", body(id, { note: "one" }));
    const before = counts(h);
    const stored = findCommand(h.container.db, id);

    const res = await h.post(auth, "system.ping", body(id, { note: "two" }));
    expect(res.statusCode).toBe(409);
    expect(res.headers["x-idempotent-replay"]).toBeUndefined();
    const err = error(res.json());
    expect(err).toMatchObject({ code: "COMMAND_ID_REUSED", retryable: false, source: "commands" });
    expect(err.message).toMatch(/already used with different content/);
    // Missing optional field is different content too.
    const missing = await h.post(auth, "system.ping", body(id, {}));
    expect(missing.statusCode).toBe(409);
    expect(counts(h)).toEqual(before);
    expect(findCommand(h.container.db, id)).toEqual(stored);
  });

  it("treats payloads that differ only in key order as the same content", async () => {
    const { h, auth } = await setup();
    const id = randomUUID();
    const first = await h.post(auth, "test.object", body(id, { a: 1, b: { x: "s", y: [1, 2] } }));
    expect(first.statusCode).toBe(200);
    const second = await h.post(auth, "test.object", body(id, { b: { y: [1, 2], x: "s" }, a: 1 }));
    expect(second.statusCode).toBe(200);
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    const reordered = await h.post(auth, "test.object", body(id, { a: 1, b: { x: "s", y: [2, 1] } }));
    expect(reordered.statusCode).toBe(409);
    expect(counts(h)).toEqual({ events: 1, commands: 1 });
  });

  it("keeps the different-operation message for a reused id on another operation", async () => {
    const { h, auth } = await setup();
    const id = randomUUID();
    await h.post(auth, "system.ping", body(id, {}));
    const res = await h.post(auth, "test.object", body(id, {}));
    expect(res.statusCode).toBe(409);
    expect(error(res.json()).message).toMatch(/different operation/);
  });

  it("stores a 64-hex payload hash with each new command", async () => {
    const { h, auth } = await setup();
    const id = randomUUID();
    await h.post(auth, "system.ping", body(id, { note: "hash me" }));
    expect(findCommand(h.container.db, id)?.payloadHash).toBe(payloadHashOf({ note: "hash me" }));
  });
});

describe("migration 2 (commands.payload_hash)", () => {
  it("is defined after migration 1 and does not change migration 1", () => {
    expect(MIGRATIONS.slice(0, 2).map((m) => [m.version, m.name])).toEqual([
      [1, "events_and_commands"],
      [2, "commands_payload_hash"],
    ]);
    // Migration 1 must stay byte-identical: pin its recorded checksum.
    expect(checksumOf(MIGRATIONS[0] as (typeof MIGRATIONS)[number])).toBe(
      "6d5e16944c52d9db754609274be9698ccb30354b071d46bab79a49d589e6e1ee",
    );
  });

  it("applies on a database already at version 1, keeps old rows, and old rows skip the payload check", () => {
    const file = path.join(tmp, "legacy.db");
    const db = openDatabase(file);
    opened.push(db);
    const v1 = MIGRATIONS.slice(0, 1);
    expect(runMigrations(db, v1)).toEqual({ applied: [1], currentVersion: 1 });
    expect(() => db.prepare("SELECT payload_hash FROM commands").all()).toThrow(/no such column/);

    const legacyId = randomUUID();
    const legacyCorrelation = randomUUID();
    const legacyResult = { ok: true, data: { legacy: true }, evidence: [] };
    db.prepare(
      "INSERT INTO commands (command_id, operation, correlation_id, status, result_json, created_at) VALUES (?, ?, ?, 'completed', ?, ?)",
    ).run(legacyId, "system.ping", legacyCorrelation, JSON.stringify(legacyResult), "2026-01-01T00:00:00.000Z");

    // Reopen and run the full list: every migration after 1 is applied.
    db.close();
    const reopened = openDatabase(file);
    opened.push(reopened);
    expect(runMigrations(reopened)).toEqual({
      applied: MIGRATIONS.slice(1).map((m) => m.version),
      currentVersion: MIGRATIONS.length,
    });
    expect(currentSchemaVersion(reopened)).toBe(MIGRATIONS.length);
    const row = reopened.prepare("SELECT payload_hash FROM commands WHERE command_id = ?").get(legacyId) as {
      payload_hash: string;
    };
    expect(row.payload_hash).toBe("");
    expect(findCommand(reopened, legacyId)?.payloadHash).toBe("");

    // Through the executor (needs a container on the same file).
    reopened.close();
    const container = createContainer({ host: "127.0.0.1", port: 1, dataDir: tmp, dbPath: file });
    try {
      const replay = executeCommand(container, pingCommand, {
        commandId: legacyId,
        correlationId: randomUUID(),
        payload: { note: "anything at all" },
      });
      expect(replay.replayed).toBe(true);
      expect(replay.result).toEqual(legacyResult);
      expect(replay.correlationId).toBe(legacyCorrelation);
      // Still operation-bound for legacy rows.
      const otherOp = executeCommand(container, objectCommand, {
        commandId: legacyId,
        correlationId: randomUUID(),
        payload: {},
      });
      expect(otherOp.result).toMatchObject({ ok: false, error: { code: "COMMAND_ID_REUSED" } });
      // New commands get a real hash and are protected.
      const freshId = randomUUID();
      const request = { commandId: freshId, correlationId: randomUUID(), payload: { note: "a" } };
      expect(executeCommand(container, pingCommand, request).replayed).toBe(false);
      expect(findCommand(container.db, freshId)?.payloadHash).toMatch(/^[0-9a-f]{64}$/);
      const clash = executeCommand(container, pingCommand, { ...request, payload: { note: "b" } });
      expect(clash.result).toMatchObject({ ok: false, error: { code: "COMMAND_ID_REUSED" } });
    } finally {
      container.close();
    }
  });

  it("keeps protecting shipped migrations: editing migration 1 or 2 is refused at startup", () => {
    const db = openDatabase(":memory:");
    opened.push(db);
    runMigrations(db);
    const editFirst = MIGRATIONS.map((m) => (m.version === 1 ? { ...m, sql: `${m.sql}\n-- edited` } : m));
    expect(() => runMigrations(db, editFirst)).toThrow(MigrationError);
    expect(() => runMigrations(db, editFirst)).toThrow(/checksum mismatch for applied migration 1/);
    const editSecond = MIGRATIONS.map((m) => (m.version === 2 ? { ...m, sql: `${m.sql}\n-- edited` } : m));
    expect(() => runMigrations(db, editSecond)).toThrow(/checksum mismatch for applied migration 2/);
    // Nothing was changed by the refused runs.
    expect(currentSchemaVersion(db)).toBe(MIGRATIONS.length);
  });

  it("refuses a version-1 database whose migration 1 row was tampered, before applying migration 2", () => {
    const db = openDatabase(":memory:");
    opened.push(db);
    runMigrations(db, MIGRATIONS.slice(0, 1));
    db.prepare("UPDATE schema_migrations SET checksum = 'deadbeef' WHERE version = 1").run();
    expect(() => runMigrations(db)).toThrow(/checksum mismatch/);
    expect(currentSchemaVersion(db)).toBe(1);
    expect(() => db.prepare("SELECT payload_hash FROM commands").all()).toThrow(/no such column/);
  });
});
