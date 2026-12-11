import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../../src/server/infrastructure/sqlite/database.js";
import { EventJournal } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import {
  appendAttemptTransition,
  appendControlOutcome,
  appendRunTransition,
  findAbandonment,
  hasStopControl,
  insertAbandonment,
  insertControl,
  type NewAbandonment,
} from "../../src/server/infrastructure/sqlite/orchestrationRepository.js";
import {
  STAMP,
  journalEvent,
  nextRunState,
  pendingEvidence,
  rawRunNode,
  seedRun,
  setupOrchestration,
  verified,
  type OrchEnv,
} from "./helpers/orchestrationKit.js";

const live: OrchEnv[] = [];
afterEach(async () => {
  for (const env of live.splice(0)) await env.close();
});
const later = (ms: number): string => new Date(Date.parse(STAMP) + ms).toISOString();
const WAIT = 120_000;
const dbOf = (env: OrchEnv) => env.h.container.db;

describe("migration 15 on a database that holds version 14", () => {
  it("is contiguous, keeps every v14 object and row, adds only the abandonment table and its three triggers, and is applied once", () => {
    expect(MIGRATIONS.map((migration) => migration.version)).toEqual(MIGRATIONS.map((_m, index) => index + 1));
    const db = openDatabase(":memory:");
    try {
      expect(runMigrations(db, MIGRATIONS.slice(0, 14)).currentVersion).toBe(14);
      const eventId = randomUUID();
      new EventJournal(db).append(db, { eventId, entityType: "run", entityId: randomUUID(), eventType: "T", occurredAt: STAMP, source: "orchestration", correlationId: randomUUID(), payload: {} });
      const objects = () => (db.prepare("SELECT type, name FROM sqlite_master ORDER BY type, name").all() as { type: string; name: string }[]).map((row) => `${row.type}:${row.name}`);
      const before = objects();
      const events = db.prepare("SELECT * FROM events").all();
      expect(runMigrations(db)).toEqual({ applied: [15], currentVersion: 15 });
      const added = objects().filter((name) => !before.includes(name));
      expect(before.every((name) => objects().includes(name))).toBe(true);
      expect(added.filter((name) => !name.startsWith("index:sqlite_autoindex"))).toEqual([
        "table:run_abandonments",
        "trigger:node_attempt_state_history_abandoned_reason",
        "trigger:run_abandonments_no_delete",
        "trigger:run_abandonments_no_update",
        "trigger:run_abandonments_valid",
        "trigger:run_state_history_abandoned_cause",
      ]);
      expect(db.prepare("SELECT * FROM events").all()).toEqual(events);
      expect(db.prepare("SELECT COUNT(*) AS n FROM run_abandonments").get()).toEqual({ n: 0 });
      expect(runMigrations(db)).toEqual({ applied: [], currentVersion: 15 });
    } finally {
      db.close();
    }
  });
});

/** A running run with one live attempt and a newest stop control at STAMP that is `unknown` (the user's). */
async function stuck(options: { outcome?: "pending" | "unknown" | "rejected"; operation?: "stop" | "pause" } = {}) {
  const env = await setupOrchestration();
  live.push(env);
  const run = seedRun(env);
  nextRunState(env, run.runId, "running");
  const attempt = rawRunNode(env, run.nodeA);
  const controlId = randomUUID();
  insertControl(
    dbOf(env),
    { controlId, runId: run.runId, operation: options.operation ?? "stop", eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: STAMP },
    { evidence: [pendingEvidence()], eventId: journalEvent(env) },
  );
  const outcome = options.outcome ?? "unknown";
  if (outcome !== "pending") {
    appendControlOutcome(dbOf(env), controlId, { outcome, evidence: [pendingEvidence()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
  }
  const abandon = (overrides: Partial<NewAbandonment> = {}): void =>
    insertAbandonment(dbOf(env), {
      abandonmentId: randomUUID(),
      runId: run.runId,
      controlId,
      unresolvedAttempts: 1,
      lostAttempts: 0,
      evidence: [verified()],
      eventId: journalEvent(env),
      correlationId: randomUUID(),
      abandonedAt: later(WAIT),
      ...overrides,
    });
  return { env, run, attempt, controlId, abandon };
}

describe("run_abandonments: the database refuses what the application would never write", () => {
  it("accepts the newest unsettled stop that waited the whole time, with an attempt alive, and is found afterwards", async () => {
    const { env, run, abandon, controlId } = await stuck();
    expect(hasStopControl(dbOf(env), run.runId)).toBe(true);
    expect(findAbandonment(dbOf(env), run.runId)).toBeUndefined();
    abandon();
    expect(findAbandonment(dbOf(env), run.runId)).toMatchObject({ runId: run.runId, controlId, unresolvedAttempts: 1, abandonedAt: later(WAIT) });
    expect(() => abandon()).toThrow();
  });

  it("accepts a pending stop too, and refuses a settled stop, a pause and a control that is not the newest", async () => {
    const pending = await stuck({ outcome: "pending" });
    expect(() => pending.abandon()).not.toThrow();
    const rejected = await stuck({ outcome: "rejected" });
    expect(() => rejected.abandon()).toThrow(/newest stop/);
    const pause = await stuck({ operation: "pause" });
    expect(() => pause.abandon()).toThrow(/newest stop/);
    expect(hasStopControl(dbOf(pause.env), pause.run.runId)).toBe(false);
    const newer = await stuck();
    appendControlOutcome(dbOf(newer.env), newer.controlId, { outcome: "rejected", evidence: [verified()], eventId: journalEvent(newer.env), correlationId: randomUUID(), occurredAt: STAMP });
    insertControl(
      dbOf(newer.env),
      { controlId: randomUUID(), runId: newer.run.runId, operation: "stop", eventId: journalEvent(newer.env), correlationId: randomUUID(), requestedAt: later(1) },
      { evidence: [pendingEvidence()], eventId: journalEvent(newer.env) },
    );
    expect(() => newer.abandon()).toThrow(/newest stop/);
  });

  it("refuses an old stop that still has no verdict once a newer stop exists", async () => {
    const stale = await stuck();
    insertControl(
      dbOf(stale.env),
      { controlId: randomUUID(), runId: stale.run.runId, operation: "stop", eventId: journalEvent(stale.env), correlationId: randomUUID(), requestedAt: later(1) },
      { evidence: [pendingEvidence()], eventId: journalEvent(stale.env) },
    );
    expect(() => stale.abandon()).toThrow(/newest stop/);
  });

  it("refuses an abandonment before the wait has passed (1 ms of rounding is let go, no more)", async () => {
    const { abandon } = await stuck();
    expect(() => abandon({ abandonedAt: later(WAIT - 1_000) })).toThrow(/newest stop/);
    expect(() => abandon({ abandonedAt: later(WAIT - 100) })).toThrow(/newest stop/);
    expect(() => abandon({ abandonedAt: later(WAIT) })).not.toThrow();
  });

  it("refuses without the acknowledgement, with a wrong count of live attempts, with no live attempt, for an ended run and for a run that has none of that", async () => {
    const { env, run, abandon, attempt } = await stuck();
    const raw = (acknowledged: number): void => {
      dbOf(env)
        .prepare(
          `INSERT INTO run_abandonments (abandonment_id, run_id, control_id, requested_by, acknowledged_unverified_stop, unresolved_attempts, lost_attempts, evidence_json, event_id, correlation_id, abandoned_at)
           VALUES (?, ?, (SELECT control_id FROM run_controls WHERE run_id = ?), 'user', ?, 1, 0, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), run.runId, run.runId, acknowledged, JSON.stringify([verified()]), journalEvent(env), randomUUID(), later(WAIT));
    };
    expect(() => raw(0)).toThrow(/CHECK/);
    expect(() => abandon({ unresolvedAttempts: 2 })).toThrow(/newest stop/);
    expect(() => abandon({ unresolvedAttempts: 0 })).toThrow(/newest stop/);
    expect(() => abandon({ evidence: [] })).toThrow();
    appendAttemptTransition(dbOf(env), attempt.attemptId, { to: "failed", source: "runtime", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
    expect(() => abandon()).toThrow(/newest stop/);
    const ended = await stuck();
    appendAttemptTransition(dbOf(ended.env), ended.attempt.attemptId, { to: "cancelled", source: "runtime", evidence: [verified()], eventId: journalEvent(ended.env), correlationId: randomUUID(), occurredAt: STAMP });
    nextRunState(ended.env, ended.run.runId, "cancelled");
    expect(() => ended.abandon({ unresolvedAttempts: 1 })).toThrow(/newest stop/);
  });

  it("is append-only", async () => {
    const { env, abandon } = await stuck();
    abandon();
    expect(() => dbOf(env).prepare("UPDATE run_abandonments SET reason = 'x'").run()).toThrow(/append-only/);
    expect(() => dbOf(env).prepare("DELETE FROM run_abandonments").run()).toThrow(/append-only/);
  });
});

const RESTARTED = "SESSION_BACKEND_RESTARTED";

/**
 * A run whose only attempt was lost on a restart (`failed`, the restart code) and whose newest control is a `pause` that has
 * no verdict (or, with `stop`, an unsettled stop): the case of an abandonment that no stop justifies.
 */
async function lostAttempt(options: { newest?: "pause" | "stop" } = {}) {
  const base = await stuck({ operation: options.newest ?? "pause" });
  appendAttemptTransition(dbOf(base.env), base.attempt.attemptId, {
    to: "failed",
    source: "runtime",
    evidence: [pendingEvidence()],
    reason: RESTARTED,
    eventId: journalEvent(base.env),
    correlationId: randomUUID(),
    occurredAt: STAMP,
  });
  const insert = (overrides: Partial<NewAbandonment> = {}): void =>
    insertAbandonment(dbOf(base.env), {
      abandonmentId: randomUUID(),
      runId: base.run.runId,
      unresolvedAttempts: 0,
      lostAttempts: 1,
      evidence: [verified()],
      eventId: journalEvent(base.env),
      correlationId: randomUUID(),
      abandonedAt: later(1),
      ...overrides,
    });
  return { ...base, insert };
}

describe("run_abandonments for an attempt lost on a restart (no stop justifies it)", () => {
  it("accepts it with no control and no wait when nothing is alive, the lost count is right and the newest control is not an unsettled stop", async () => {
    const { env, run, insert } = await lostAttempt();
    insert();
    expect(findAbandonment(dbOf(env), run.runId)).toMatchObject({ runId: run.runId, unresolvedAttempts: 0, lostAttempts: 1 });
    expect(findAbandonment(dbOf(env), run.runId)?.controlId).toBeUndefined();
  });

  it("refuses a wrong count of lost attempts, a claimed live one, and a row that claims nothing", async () => {
    const { insert } = await lostAttempt();
    expect(() => insert({ lostAttempts: 0 })).toThrow(/newest stop/);
    expect(() => insert({ lostAttempts: 2 })).toThrow(/newest stop/);
    expect(() => insert({ unresolvedAttempts: 1 })).toThrow(/newest stop/);
  });

  it("refuses it with no control while the newest control is a stop that has no verdict: that stop is what it must name, and wait for", async () => {
    const { insert, controlId } = await lostAttempt({ newest: "stop" });
    expect(() => insert()).toThrow(/newest stop/);
    expect(() => insert({ controlId, abandonedAt: later(WAIT - 1_000) })).toThrow(/newest stop/);
    expect(() => insert({ controlId, abandonedAt: later(WAIT) })).not.toThrow();
  });

  it("refuses it with no control while an attempt of the run is alive, even beside a lost one", async () => {
    const base = await lostAttempt();
    rawRunNode(base.env, base.run.nodeB);
    expect(() => base.insert({ unresolvedAttempts: 1 })).toThrow(/newest stop/);
    expect(() => base.insert({ unresolvedAttempts: 0 })).toThrow(/newest stop/);
  });

  it("refuses an abandonment that is not a date, which julianday turns into NULL and a NULL never makes a comparison refuse", async () => {
    const { insert } = await lostAttempt();
    expect(() => insert({ abandonedAt: "2026-13-45T25:61:61Z" })).toThrow(/newest stop/);
    expect(() => insert({ abandonedAt: "2026-12-06T09:00:01.000Z" })).not.toThrow();
  });

  it("refuses a stop whose own request time is not a date: the wait cannot be measured, so it is not met", async () => {
    const base = await stuck({ operation: "stop" });
    dbOf(base.env).exec("DROP TRIGGER run_controls_no_update");
    dbOf(base.env).prepare("UPDATE run_controls SET requested_at = '2026-13-45T25:61:61Z' WHERE control_id = ?").run(base.controlId);
    expect(() => base.abandon()).toThrow(/newest stop/);
  });

  it("counts only the LATEST attempt of a node: a lost attempt that was retried is no longer lost", async () => {
    const base = await lostAttempt();
    // a newer attempt of the same node supersedes the lost one
    const { seedAttempt } = await import("./helpers/orchestrationKit.js");
    const second = seedAttempt(base.env, base.run.nodeA);
    appendAttemptTransition(dbOf(base.env), second.attemptId, { to: "cancelled", source: "runtime", evidence: [verified()], eventId: journalEvent(base.env), correlationId: randomUUID(), occurredAt: STAMP });
    expect(() => base.insert()).toThrow(/newest stop/);
  });
});

describe("the marks of an abandonment exist only with its record", () => {
  const cancelWith = (env: OrchEnv, runId: string, kind: string, to: "cancelled" | "failed" = "cancelled") =>
    appendRunTransition(dbOf(env), runId, {
      to,
      source: "user",
      evidence: [verified()],
      cause: { kind } as never,
      eventId: journalEvent(env),
      correlationId: randomUUID(),
      occurredAt: STAMP,
    });
  const endAbandoned = (env: OrchEnv, attemptId: string, to: "cancelled" | "failed", reason = "abandoned_unverified") =>
    appendAttemptTransition(dbOf(env), attemptId, { to, source: "user", evidence: [pendingEvidence()], reason, eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });

  it("an attempt reason abandoned_unverified needs the record of its run and the state cancelled", async () => {
    const { env, attempt, abandon } = await stuck();
    expect(() => endAbandoned(env, attempt.attemptId, "cancelled")).toThrow(/abandonment the user recorded/);
    abandon();
    expect(() => endAbandoned(env, attempt.attemptId, "failed")).toThrow(/only as cancelled/);
    expect(() => endAbandoned(env, attempt.attemptId, "cancelled")).not.toThrow();
  });

  it("the run cause abandoned_unverified needs the record, and only a cancelled run carries it", async () => {
    const { env, run, attempt, abandon } = await stuck();
    appendAttemptTransition(dbOf(env), attempt.attemptId, { to: "cancelled", source: "runtime", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
    expect(() => cancelWith(env, run.runId, "abandoned_unverified")).toThrow(/abandonment/);
    expect(() => cancelWith(env, run.runId, "abandoned_unverified", "failed")).toThrow();
    expect(() => cancelWith(env, run.runId, "stopped_by_user")).not.toThrow();
    expect(abandon).toBeDefined();
  });

  it("even with the record, the cause abandoned_unverified is refused on a run that ends failed", async () => {
    const { env, run, attempt, abandon } = await stuck();
    abandon();
    endAbandoned(env, attempt.attemptId, "cancelled");
    expect(() => cancelWith(env, run.runId, "abandoned_unverified", "failed")).toThrow(/cancelled run/);
    expect(() => cancelWith(env, run.runId, "abandoned_unverified")).not.toThrow();
  });

  it("with the record and the attempts ended, the run closes as cancelled with the cause", async () => {
    const { env, run, attempt, abandon } = await stuck();
    abandon();
    endAbandoned(env, attempt.attemptId, "cancelled");
    expect(() => cancelWith(env, run.runId, "abandoned_unverified")).not.toThrow();
    expect(dbOf(env).prepare("SELECT COUNT(*) AS n FROM active_run_tasks WHERE run_id = ?").get(run.runId)).toEqual({ n: 0 });
  });
});
