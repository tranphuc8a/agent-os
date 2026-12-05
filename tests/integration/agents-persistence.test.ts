import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { createAgentSnapshot } from "../../src/server/application/agents/agentSnapshots.js";
import { openDatabase, type Db } from "../../src/server/infrastructure/sqlite/database.js";
import { findSnapshot, insertAgent, insertSnapshot } from "../../src/server/infrastructure/sqlite/agentRepository.js";
import { currentSchemaVersion, runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import type { AgentConfig, AgentSnapshot } from "../../src/shared/contracts/index.js";
import { startHarness, type Harness } from "./helpers/harness.js";
import {
  agentListResult,
  agentResult,
  command,
  createAgent,
  envelope,
  get,
  snapshotListResult,
  snapshotNow,
  validInput,
} from "./helpers/agentsKit.js";

let tmp: string;
const live: Harness[] = [];
const dbs: Db[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-agents-"));
});

afterEach(async () => {
  for (const h of live.splice(0)) await h.close();
  for (const db of dbs.splice(0)) if (db.open) db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function memoryDb(): Db {
  const db = openDatabase(":memory:");
  dbs.push(db);
  runMigrations(db);
  return db;
}

const sampleAgent = (overrides: Partial<AgentConfig> = {}): AgentConfig => ({
  agentId: randomUUID(),
  name: "Sample",
  roleDescription: "role",
  instructions: "instructions",
  runtimeId: "runtime-a",
  lifecycle: "active",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

const sampleSnapshot = (agentId: string): AgentSnapshot => ({
  snapshotId: randomUUID(),
  agentId,
  createdAt: "2026-12-01T10:00:00.000Z",
  lifecycle: "immutable",
  name: "Sample",
  roleDescription: "role",
  instructions: "instructions",
  runtimeId: "runtime-a",
  runtimeEvidence: [],
});

describe("migration 4 (agents, agent_snapshots)", () => {
  it("is appended after the shipped migrations and the schema reaches the latest version", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_m, i) => i + 1));
    expect(MIGRATIONS.find((m) => m.version === 4)?.name).toBe("agents_and_snapshots");
    const db = memoryDb();
    expect(currentSchemaVersion(db)).toBe(MIGRATIONS.length);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agents', 'agent_snapshots')")
      .all();
    expect(tables).toHaveLength(2);
  });

  it("does not reference a projects table (defaultProjectId is a plain TEXT column)", () => {
    const sql = MIGRATIONS.find((m) => m.version === 4)?.sql ?? "";
    expect(sql).not.toMatch(/REFERENCES\s+projects/i);
  });

  it("makes agent_snapshots immutable: UPDATE and DELETE are rejected by triggers", () => {
    const db = memoryDb();
    const agent = sampleAgent();
    insertAgent(db, agent);
    const snapshot = sampleSnapshot(agent.agentId);
    insertSnapshot(db, snapshot);
    expect(() => db.prepare("UPDATE agent_snapshots SET name = 'x' WHERE snapshot_id = ?").run(snapshot.snapshotId)).toThrow(
      /immutable: UPDATE rejected/,
    );
    expect(() => db.prepare("UPDATE agent_snapshots SET instructions = 'x'").run()).toThrow(/immutable/);
    expect(() => db.prepare("DELETE FROM agent_snapshots WHERE snapshot_id = ?").run(snapshot.snapshotId)).toThrow(
      /immutable: DELETE rejected/,
    );
    expect(() => db.prepare("DELETE FROM agent_snapshots").run()).toThrow(/immutable/);
    expect(findSnapshot(db, snapshot.snapshotId)).toEqual(snapshot);
  });

  it("rejects INSERT OR REPLACE / REPLACE INTO over an existing agent snapshot (recursive_triggers)", () => {
    const db = memoryDb();
    const agent = sampleAgent();
    insertAgent(db, agent);
    const snapshot = sampleSnapshot(agent.agentId);
    insertSnapshot(db, snapshot);
    for (const verb of ["INSERT OR REPLACE", "REPLACE"]) {
      expect(() =>
        db
          .prepare(
            `${verb} INTO agent_snapshots (snapshot_id, agent_id, created_at, lifecycle, name, role_description, instructions, runtime_id, runtime_evidence_json)
             VALUES (?, ?, '2026-12-02T10:00:00.000Z', 'immutable', 'Forged', 'r', 'i', 'runtime-a', '[]')`,
          )
          .run(snapshot.snapshotId, agent.agentId),
      ).toThrow(/immutable/);
    }
    expect(findSnapshot(db, snapshot.snapshotId)).toEqual(snapshot);
  });

  it("never physically deletes agents and enforces name uniqueness only among live agents", () => {
    const db = memoryDb();
    const first = sampleAgent({ name: "Same" });
    insertAgent(db, first);
    expect(() => db.prepare("DELETE FROM agents WHERE agent_id = ?").run(first.agentId)).toThrow(/logically deleted/);
    expect(() => insertAgent(db, sampleAgent({ name: "SAME" }))).toThrow(/UNIQUE/);
    db.prepare("UPDATE agents SET lifecycle = 'deleted' WHERE agent_id = ?").run(first.agentId);
    expect(() => insertAgent(db, sampleAgent({ name: "same" }))).not.toThrow();
  });

  it("rejects an unknown lifecycle value and a snapshot of a missing agent", () => {
    const db = memoryDb();
    const agent = sampleAgent();
    insertAgent(db, agent);
    expect(() => db.prepare("UPDATE agents SET lifecycle = 'enabled' WHERE agent_id = ?").run(agent.agentId)).toThrow(
      /CHECK/,
    );
    expect(() => insertSnapshot(db, sampleSnapshot(randomUUID()))).toThrow(/FOREIGN KEY/);
  });
});

describe("transactional snapshot capture", () => {
  it("commits the snapshot and its event together, and rolls both back on failure", async () => {
    const h = await startHarness();
    live.push(h);
    const auth = await h.login();
    const agent = await createAgent(h, auth);
    const eventsBefore = h.container.journal.latestSeq();
    const published: string[] = [];
    h.container.bus.subscribe((event) => {
      published.push(event.eventType);
    });

    expect(() =>
      withTransaction(h.container, (tx) => {
        createAgentSnapshot(
          tx,
          { agentId: agent.agentId, runtimeEvidence: [] },
          { now: () => new Date().toISOString(), correlationId: randomUUID() },
        );
        throw new Error("start of the run failed");
      }),
    ).toThrow(/start of the run failed/);
    expect(h.container.journal.latestSeq()).toBe(eventsBefore);
    expect(published).toEqual([]);
    const none = snapshotListResult.parse((await get(h, auth, `/api/agents/${agent.agentId}/snapshots`)).body);
    expect(none.ok && none.data.snapshots).toHaveLength(0);

    const ok = snapshotNow(h, agent.agentId);
    expect(ok.ok).toBe(true);
    expect(h.container.journal.latestSeq()).toBe(eventsBefore + 1);
    expect(published).toEqual(["AgentSnapshotCreated"]);
  });

  it("rejects malformed runtime evidence instead of storing it", async () => {
    const h = await startHarness();
    live.push(h);
    const auth = await h.login();
    const agent = await createAgent(h, auth);
    expect(() => snapshotNow(h, agent.agentId, [{ source: "x", status: "maybe" }])).toThrow();
    const none = snapshotListResult.parse((await get(h, auth, `/api/agents/${agent.agentId}/snapshots`)).body);
    expect(none.ok && none.data.snapshots).toHaveLength(0);
  });
});

describe("restart durability", () => {
  it("keeps agents, snapshots, events, lifecycle and idempotent replay after reopening the database", async () => {
    const dbPath = path.join(tmp, "agent-os.db");
    const first = await startHarness({ dbPath, dataDir: tmp });
    live.push(first);
    const auth = await first.login();
    const createId = randomUUID();
    const created = await command(first, auth, "agent.create", validInput({ model: "m-1" }), createId);
    const agent = agentResult.parse(created.body);
    if (!agent.ok) throw new Error("create failed");
    const other = await createAgent(first, auth, { name: "To delete", lifecycle: "draft" });
    await command(first, auth, "agent.delete", { agentId: other.agentId });
    const snap = snapshotNow(first, agent.data.agentId, [
      { source: "runtime.capabilities", occurredAt: "2026-12-01T10:00:00.000Z", status: "verified", eventId: "e-1" },
    ]);
    if (!snap.ok) throw new Error("snapshot failed");
    await command(first, auth, "agent.update", {
      agentId: agent.data.agentId,
      expectedUpdatedAt: agent.data.updatedAt,
      changes: { name: "Renamed" },
    });
    const seq = first.container.journal.latestSeq();
    await first.close();

    const second = await startHarness({ dbPath, dataDir: tmp });
    live.push(second);
    const auth2 = await second.login();
    expect(second.container.journal.latestSeq()).toBe(seq);

    const listed = agentListResult.parse((await get(second, auth2, "/api/agents")).body);
    expect(listed.ok && listed.data.agents.map((a) => [a.name, a.lifecycle])).toEqual([["Renamed", "active"]]);
    const deleted = agentListResult.parse((await get(second, auth2, "/api/agents?lifecycle=deleted")).body);
    expect(deleted.ok && deleted.data.agents.map((a) => a.agentId)).toEqual([other.agentId]);

    const snapshots = snapshotListResult.parse((await get(second, auth2, `/api/agents/${agent.data.agentId}/snapshots`)).body);
    if (!snapshots.ok) throw new Error("expected ok");
    expect(snapshots.data.snapshots).toEqual([snap.data]);
    expect(snapshots.data.snapshots[0]?.name).toBe("Reviewer");

    const replay = await second.post(auth2, "agent.create", envelope(validInput({ model: "m-1" }), createId));
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.json()).toEqual(created.body);
    const afterReplay = agentListResult.parse((await get(second, auth2, "/api/agents")).body);
    expect(afterReplay.ok && afterReplay.data.agents).toHaveLength(1);
  });
});
