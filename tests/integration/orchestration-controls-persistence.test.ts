import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { EventJournal } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { openDatabase } from "../../src/server/infrastructure/sqlite/database.js";
import { runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import {
  findLatestControl,
  insertControl,
  insertInstruction,
  insertRetryAuthorization,
  listLiveAttempts,
  listRetryAuthorizedAttemptIds,
  listUnsettledControls,
  appendControlOutcome,
  appendGateChange,
} from "../../src/server/infrastructure/sqlite/orchestrationRepository.js";
import {
  HASH,
  STAMP,
  endAttempt,
  journalEvent,
  nextRunState,
  pendingEvidence,
  rawRunNode,
  seedAttempt,
  seedRun,
  setupOrchestration,
  verified,
  type OrchEnv,
} from "./helpers/orchestrationKit.js";

const live: OrchEnv[] = [];
afterEach(async () => {
  for (const env of live.splice(0)) await env.close();
});

async function open(): Promise<OrchEnv> {
  const env = await setupOrchestration();
  live.push(env);
  return env;
}

const dbOf = (env: OrchEnv) => env.h.container.db;
const later = (ms: number): string => new Date(Date.parse(STAMP) + ms).toISOString();

describe("migration 14 on a database that holds version 13 data", () => {
  it("is contiguous and named for what it adds", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_m, i) => i + 1));
    expect(MIGRATIONS.find((m) => m.version === 14)).toBeDefined();
  });

  it("keeps a v13 run with its pending pause, defaults the origin of old controls to the user and opens the new tables empty", () => {
    const db = openDatabase(":memory:");
    try {
      expect(runMigrations(db, MIGRATIONS.slice(0, 12)).currentVersion).toBe(12);
      const journal = new EventJournal(db);
      const event = (): string => {
        const eventId = randomUUID();
        journal.append(db, { eventId, entityType: "run", entityId: randomUUID(), eventType: "T", occurredAt: STAMP, source: "orchestration", correlationId: randomUUID(), payload: {} });
        return eventId;
      };
      const projectId = randomUUID();
      const agentId = randomUUID();
      const snapshotId = randomUUID();
      const taskId = randomUUID();
      const workflowId = randomUUID();
      const runId = randomUUID();
      const nodeId = randomUUID();
      const snapshotRef = randomUUID();
      db.prepare(
        `INSERT INTO projects (project_id, name, workspace_path, metadata_json, lifecycle, accessibility,
           accessibility_checked_at, accessibility_evidence_json, search_text, created_at, updated_at)
         VALUES (?, 'P', '/p', '{}', 'active', 'available', ?, '[]', 'p', ?, ?)`,
      ).run(projectId, STAMP, STAMP, STAMP);
      db.prepare(
        `INSERT INTO agents (agent_id, name, name_key, role_description, instructions, runtime_id, lifecycle, created_at, updated_at)
         VALUES (?, 'A', 'a', 'r', 'i', 'rt', 'active', ?, ?)`,
      ).run(agentId, STAMP, STAMP);
      db.prepare(
        `INSERT INTO agent_snapshots (snapshot_id, agent_id, created_at, lifecycle, name, role_description, instructions, runtime_id, runtime_evidence_json)
         VALUES (?, ?, ?, 'immutable', 'A', 'r', 'i', 'rt', '[]')`,
      ).run(snapshotId, agentId, STAMP);
      db.prepare(
        `INSERT INTO tasks (task_id, project_id, title, priority, lifecycle, search_text, created_at, updated_at)
         VALUES (?, ?, 'T', 'low', 'pending', 't', ?, ?)`,
      ).run(taskId, projectId, STAMP, STAMP);
      db.prepare("INSERT INTO workflow_definitions (workflow_id, project_id, created_at) VALUES (?, ?, ?)").run(workflowId, projectId, STAMP);
      db.prepare(
        `INSERT INTO workflow_versions (workflow_id, version, name, description, goal, content_json, content_hash, correlation_id, created_at)
         VALUES (?, 1, 'W', NULL, 'G', '{}', ?, ?, ?)`,
      ).run(workflowId, HASH, randomUUID(), STAMP);
      db.prepare(
        `INSERT INTO run_snapshots (snapshot_id, workflow_id, workflow_version, project_id, content_json, content_hash, plan_hash, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
      ).run(
        snapshotRef,
        workflowId,
        projectId,
        JSON.stringify({ runGoal: "Goal", policy: { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 }, timeLimitMs: 60000 }, confirmation: { confirmed: true, confirmedAt: STAMP, planHash: HASH } }),
        HASH,
        HASH,
        STAMP,
      );
      db.prepare(
        `INSERT INTO runs (run_id, workflow_id, workflow_version, project_id, snapshot_id, goal, concurrency_limit, max_retries_per_node, time_limit_ms, confirmed_at, plan_hash, correlation_id, created_at)
         VALUES (?, ?, 1, ?, ?, 'Goal', 1, 1, 60000, ?, ?, ?, ?)`,
      ).run(runId, workflowId, projectId, snapshotRef, STAMP, HASH, randomUUID(), STAMP);
      db.prepare(
        `INSERT INTO run_nodes (node_id, run_id, node_key, position, title, task_id, agent_id, agent_snapshot_id, agent_role, required)
         VALUES (?, ?, 'a', 0, 'A', ?, ?, ?, 'owner', 1)`,
      ).run(nodeId, runId, taskId, agentId, snapshotId);
      const evidence = JSON.stringify([verified()]);
      for (const [step, from, to, source] of [[1, null, "queued", "user"], [2, "queued", "running", "scheduler"]] as const) {
        db.prepare(
          `INSERT INTO run_state_history (run_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(runId, step, from, to, source, evidence, event(), randomUUID(), STAMP);
      }
      db.prepare(
        `INSERT INTO run_node_state_history (node_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
         VALUES (?, 1, NULL, 'pending', 'user', ?, ?, ?, ?)`,
      ).run(nodeId, evidence, event(), randomUUID(), STAMP);

      expect(runMigrations(db, MIGRATIONS.slice(0, 13)).currentVersion).toBe(13);
      const controlId = randomUUID();
      db.prepare(
        `INSERT INTO run_controls (control_id, run_id, operation, requested_by, event_id, correlation_id, requested_at)
         VALUES (?, ?, 'pause', 'user', ?, ?, ?)`,
      ).run(controlId, runId, event(), randomUUID(), STAMP);
      db.prepare(
        `INSERT INTO run_control_outcomes (control_id, step, from_outcome, outcome, evidence_json, event_id, correlation_id, occurred_at)
         VALUES (?, 1, NULL, 'pending', ?, ?, ?, ?)`,
      ).run(controlId, JSON.stringify([pendingEvidence()]), event(), randomUUID(), STAMP);

      const tables = ["runs", "run_nodes", "run_state_history", "run_node_state_history", "run_control_outcomes", "events"];
      const before = tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());

      expect(runMigrations(db, MIGRATIONS.slice(0, 14))).toEqual({ applied: [14], currentVersion: 14 });

      expect(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all())).toEqual(before);
      expect(db.prepare("SELECT control_id, operation, requested_by, origin FROM run_controls").all()).toEqual([
        { control_id: controlId, operation: "pause", requested_by: "user", origin: "user" },
      ]);
      expect(findLatestControl(db, runId)).toMatchObject({ controlId, origin: "user", outcome: "pending" });
      expect(listUnsettledControls(db).map((control) => control.controlId)).toEqual([controlId]);
      for (const table of ["node_retry_authorizations", "node_instructions"]) {
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
      }
      const triggers = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]).map((row) => row.name);
      expect(triggers).toEqual(
        expect.arrayContaining([
          "run_controls_origin_valid",
          "run_control_outcomes_confirmed",
          "run_state_history_failed_without_live_attempt",
          "node_retry_authorizations_valid",
          "node_attempts_retry_authorized",
          "node_attempts_retry_within_policy",
          "node_instructions_valid",
        ]),
      );

      expect(() =>
        db.prepare("INSERT INTO run_controls (control_id, run_id, operation, origin, requested_by, event_id, correlation_id, requested_at) VALUES (?, ?, 'stop', 'time_limit', 'user', ?, ?, ?)").run(
          randomUUID(), runId, event(), randomUUID(), STAMP,
        ),
      ).toThrow(/time-limit control/);
      expect(runMigrations(db, MIGRATIONS.slice(0, 14))).toEqual({ applied: [], currentVersion: 14 });
    } finally {
      db.close();
    }
  });
});

describe("retry authorizations (WO-010)", () => {
  async function failedAttempt(maxRetriesPerNode = 1) {
    const env = await open();
    const run = seedRun(env, { run: { maxRetriesPerNode } });
    nextRunState(env, run.runId, "running");
    const first = rawRunNode(env, run.nodeA);
    endAttempt(env, first.attemptId, "failed");
    return { env, run, first };
  }
  const authorize = (env: OrchEnv, runId: string, nodeId: string, previousAttemptId: string, retryId: string = randomUUID()) =>
    insertRetryAuthorization(dbOf(env), { retryId, runId, nodeId, previousAttemptId, eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: STAMP });

  it("records the confirmed retry of the latest failed or cancelled attempt, once, and lists it as authorized", async () => {
    const { env, run, first } = await failedAttempt();
    expect(listRetryAuthorizedAttemptIds(dbOf(env), run.runId).size).toBe(0);
    authorize(env, run.runId, run.nodeA, first.attemptId);
    expect([...listRetryAuthorizedAttemptIds(dbOf(env), run.runId)]).toEqual([first.attemptId]);
    expect(listRetryAuthorizedAttemptIds(dbOf(env), randomUUID()).size).toBe(0);
    expect(() => authorize(env, run.runId, run.nodeA, first.attemptId)).toThrow();
  });

  it("is refused for an attempt that is not the latest, not ended badly, in another node or run, an ended run or beyond the policy", async () => {
    const { env, run, first } = await failedAttempt(1);
    expect(() => authorize(env, run.runId, run.nodeB, first.attemptId), "wrong node").toThrow(/retry is confirmed once/);
    expect(() => authorize(env, randomUUID(), run.nodeA, first.attemptId), "wrong run").toThrow();
    authorize(env, run.runId, run.nodeA, first.attemptId);
    const second = seedAttempt(env, run.nodeA);
    expect(() => authorize(env, run.runId, run.nodeA, first.attemptId), "no longer the latest").toThrow();
    expect(() => authorize(env, run.runId, run.nodeA, second.attemptId), "still alive").toThrow(/retry is confirmed once/);
    endAttempt(env, second.attemptId, "failed");
    expect(() => authorize(env, run.runId, run.nodeA, second.attemptId), "beyond the policy").toThrow(/retry is confirmed once/);
  });

  it("is refused for a run that ended, and a retry attempt cannot exist without it or beyond the policy", async () => {
    const { env, run, first } = await failedAttempt(2);
    expect(() => seedRetryWithoutAuthorization(env, run.nodeA, first.attemptId)).toThrow(/user confirmed that retry/);
    nextRunState(env, run.runId, "cancelled");
    expect(() => authorize(env, run.runId, run.nodeA, first.attemptId)).toThrow(/retry is confirmed once/);
  });

  it("is append-only", async () => {
    const { env, run, first } = await failedAttempt();
    authorize(env, run.runId, run.nodeA, first.attemptId);
    expect(() => dbOf(env).prepare("UPDATE node_retry_authorizations SET reason = 'x'").run()).toThrow(/append-only/);
    expect(() => dbOf(env).prepare("DELETE FROM node_retry_authorizations").run()).toThrow(/append-only/);
  });

  it("the policy trigger stops an attempt beyond maxRetriesPerNode even with an authorization row", async () => {
    const { env, run, first } = await failedAttempt(1);
    authorize(env, run.runId, run.nodeA, first.attemptId);
    const second = seedAttempt(env, run.nodeA);
    endAttempt(env, second.attemptId, "failed");
    dbOf(env).exec("DROP TRIGGER node_retry_authorizations_valid");
    dbOf(env)
      .prepare("INSERT INTO node_retry_authorizations (retry_id, run_id, node_id, previous_attempt_id, requested_by, event_id, correlation_id, requested_at) VALUES (?, ?, ?, ?, 'user', ?, ?, ?)")
      .run(randomUUID(), run.runId, run.nodeA, second.attemptId, journalEvent(env), randomUUID(), STAMP);
    expect(() => seedAttempt(env, run.nodeA)).toThrow(/more retries than the retry policy/);
  });
});

function seedRetryWithoutAuthorization(env: OrchEnv, nodeId: string, previousAttemptId: string): void {
  const db = dbOf(env);
  const sessionId = randomUUID();
  db.prepare("INSERT INTO node_attempts (attempt_id, node_id, attempt_number, retry_of_attempt_id, session_id, created_at) VALUES (?, ?, 2, ?, ?, ?)").run(
    randomUUID(),
    nodeId,
    previousAttemptId,
    sessionId,
    STAMP,
  );
}

describe("run controls: origin, stop confirmation, failing a run", () => {
  it("stores the origin of a control: the user's by default, the time limit's only for a stop after the confirmed limit", async () => {
    const env = await open();
    const run = seedRun(env, { run: { timeLimitMs: 1000, confirmedAt: STAMP } });
    nextRunState(env, run.runId, "running");
    const make = (operation: "stop" | "pause", origin: "user" | "time_limit", at: string) =>
      insertControl(
        dbOf(env),
        { controlId: randomUUID(), runId: run.runId, operation, origin, eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: at },
        { evidence: [pendingEvidence()], eventId: journalEvent(env) },
      );
    expect(() => make("stop", "time_limit", later(500))).toThrow(/time-limit control/);
    expect(() => make("pause", "time_limit", later(2000))).toThrow(/time-limit control/);
    expect(() => make("stop", "time_limit", later(1000))).not.toThrow();
    expect(findLatestControl(dbOf(env), run.runId)).toMatchObject({ operation: "stop", origin: "time_limit" });
    const noLimit = seedRun(env);
    nextRunState(env, noLimit.runId, "running");
    expect(() =>
      insertControl(
        dbOf(env),
        { controlId: randomUUID(), runId: noLimit.runId, operation: "stop", origin: "time_limit", eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: later(10 ** 9) },
        { evidence: [pendingEvidence()], eventId: journalEvent(env) },
      ),
    ).toThrow(/time-limit control/);
  });

  it("confirms a stop only with the gate closed by the latest gate row and no live attempt", async () => {
    const env = await open();
    const run = seedRun(env);
    nextRunState(env, run.runId, "running");
    const live = rawRunNode(env, run.nodeA);
    const controlId = randomUUID();
    insertControl(
      dbOf(env),
      { controlId, runId: run.runId, operation: "stop", eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: STAMP },
      { evidence: [pendingEvidence()], eventId: journalEvent(env) },
    );
    const confirm = (gateStep: number | undefined) =>
      appendControlOutcome(dbOf(env), controlId, {
        outcome: "confirmed",
        ...(gateStep === undefined ? {} : { gateStep }),
        evidence: [verified()],
        eventId: journalEvent(env),
        correlationId: randomUUID(),
        occurredAt: STAMP,
      });
    expect(() => confirm(undefined)).toThrow();
    const step = appendGateChange(dbOf(env), run.runId, { to: "closed", controlId, source: "user", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
    expect(() => confirm(step), "an attempt still lives").toThrow(/no attempt of the run is alive/);
    expect(listLiveAttempts(dbOf(env), run.runId).map((attempt) => attempt.attemptId)).toEqual([live.attemptId]);
    endAttempt(env, live.attemptId, "cancelled");
    expect(listLiveAttempts(dbOf(env), run.runId)).toEqual([]);
    expect(() => confirm(step)).not.toThrow();
  });

  it("refuses to fail a run while an attempt of it lives, and allows it once none does", async () => {
    const env = await open();
    const run = seedRun(env);
    nextRunState(env, run.runId, "running");
    const live = rawRunNode(env, run.nodeA);
    expect(() => nextRunState(env, run.runId, "failed")).toThrow(/fails only when none of its attempts is alive/);
    endAttempt(env, live.attemptId, "failed");
    expect(() => nextRunState(env, run.runId, "failed")).not.toThrow();
  });
});

describe("instruction records", () => {
  it("insertInstruction needs evidence and keeps only a hash and a length", async () => {
    const env = await open();
    const run = seedRun(env);
    nextRunState(env, run.runId, "running");
    const live = rawRunNode(env, run.nodeA);
    const record = {
      instructionId: randomUUID(),
      runId: run.runId,
      nodeId: run.nodeA,
      attemptId: live.attemptId,
      sessionId: live.sessionId,
      delivery: "sent" as const,
      contentSha256: HASH,
      length: 12,
      eventId: journalEvent(env),
      correlationId: randomUUID(),
      recordedAt: STAMP,
    };
    expect(() => insertInstruction(dbOf(env), { ...record, evidence: [] })).toThrow(/needs evidence/);
    expect(() => insertInstruction(dbOf(env), { ...record, evidence: [pendingEvidence()] })).toThrow(/verified evidence/);
    expect(() => insertInstruction(dbOf(env), { ...record, evidence: [verified()] })).not.toThrow();
    expect(Object.keys(dbOf(env).prepare("SELECT * FROM node_instructions").get() as object)).not.toContain("content");
    expect(() => insertInstruction(dbOf(env), { ...record, instructionId: randomUUID(), contentSha256: "short", evidence: [verified()] })).toThrow();
    expect(() => insertInstruction(dbOf(env), { ...record, instructionId: randomUUID(), length: 4001, evidence: [verified()] })).toThrow();
  });
});
