import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { EventJournal } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { openDatabase } from "../../src/server/infrastructure/sqlite/database.js";
import { runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import {
  appendAttemptTransition,
  appendControlOutcome,
  appendGateChange,
  countActiveAttempts,
  findAttemptBySession,
  findControl,
  findLatestControl,
  insertControl,
  listActiveRunIds,
  listControls,
  listRunAttempts,
  listRunIdsWithActiveAttempts,
  listRunNodes,
  listRunStateRecords,
  listUnsettledControls,
  readGate,
  TransitionRejectedError,
} from "../../src/server/infrastructure/sqlite/orchestrationRepository.js";
import {
  HASH,
  STAMP,
  endAttempt,
  journalEvent,
  nextNodeState,
  nextRunState,
  pendingEvidence,
  rawCompleteNode,
  rawConfirmedControl,
  rawFinishNode,
  rawRunNode,
  rawVerifyCriteria,
  seedAttempt,
  seedRun,
  seedSession,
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
const verifiedJson = () => JSON.stringify([verified()]);

describe("migration 13 on a database that holds version 12 data", () => {
  it("is contiguous and named for what it adds", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_m, i) => i + 1));
    expect(MIGRATIONS.find((m) => m.version === 13)?.name).toBe("orchestration_scheduler_attempts_gates_controls");
  });

  it("keeps every row of version 12 (a run with history and an attempt that had no session) and opens the new tables empty", () => {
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
        JSON.stringify({ runGoal: "Goal", policy: { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 }, timeLimitMs: null }, confirmation: { confirmed: true, confirmedAt: STAMP, planHash: HASH } }),
        HASH,
        HASH,
        STAMP,
      );
      db.prepare(
        `INSERT INTO runs (run_id, workflow_id, workflow_version, project_id, snapshot_id, goal, concurrency_limit, max_retries_per_node, time_limit_ms, confirmed_at, plan_hash, correlation_id, created_at)
         VALUES (?, ?, 1, ?, ?, 'Goal', 1, 1, NULL, ?, ?, ?, ?)`,
      ).run(runId, workflowId, projectId, snapshotRef, STAMP, HASH, randomUUID(), STAMP);
      db.prepare(
        `INSERT INTO run_nodes (node_id, run_id, node_key, position, title, task_id, agent_id, agent_snapshot_id, agent_role, required)
         VALUES (?, ?, 'a', 0, 'A', ?, ?, ?, 'owner', 1)`,
      ).run(nodeId, runId, taskId, agentId, snapshotId);
      const history = (table: string, idColumn: string, id: string, rows: [number, string | null, string, string][]) => {
        for (const [step, from, to, source] of rows) {
          db.prepare(
            `INSERT INTO ${table} (${idColumn}, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(id, step, from, to, source, verifiedJson(), event(), randomUUID(), STAMP);
        }
      };
      history("run_state_history", "run_id", runId, [[1, null, "queued", "user"], [2, "queued", "running", "scheduler"]]);
      history("run_node_state_history", "node_id", nodeId, [[1, null, "pending", "user"]]);
      db.prepare("INSERT INTO node_attempts (attempt_id, node_id, attempt_number, retry_of_attempt_id, session_id, created_at) VALUES (?, ?, 1, NULL, NULL, ?)").run(randomUUID(), nodeId, STAMP);

      const tables = ["projects", "agents", "agent_snapshots", "tasks", "workflow_definitions", "workflow_versions", "run_snapshots", "runs", "run_nodes", "node_attempts", "events"];
      const before = tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
      const historyBefore = (db.prepare("SELECT run_id, step, from_state, to_state, source, evidence_json, event_id FROM run_state_history").all()).concat(
        db.prepare("SELECT node_id, step, from_state, to_state, source, evidence_json, event_id FROM run_node_state_history").all(),
      );

      expect(runMigrations(db)).toEqual({ applied: [13, 14, 15], currentVersion: 15 });

      expect(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all())).toEqual(before);
      expect(
        (db.prepare("SELECT run_id, step, from_state, to_state, source, evidence_json, event_id FROM run_state_history").all()).concat(
          db.prepare("SELECT node_id, step, from_state, to_state, source, evidence_json, event_id FROM run_node_state_history").all(),
        ),
      ).toEqual(historyBefore);
      for (const table of ["node_attempt_state_history", "active_run_attempts", "run_controls", "run_control_outcomes", "run_dispatch_gate_history"]) {
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
      }
      expect(db.prepare("SELECT cause_json FROM run_state_history").all()).toEqual([{ cause_json: null }, { cause_json: null }]);
      expect(readGate(db, runId)).toEqual({ state: "open", step: 0, evidence: [] });
      expect(listRunStateRecords(db, runId).map((record) => record.to)).toEqual(["queued", "running"]);
      expect(listRunNodes(db, runId)).toHaveLength(1);
      expect(listActiveRunIds(db)).toEqual([runId]);

      expect(() =>
        db.prepare("INSERT INTO node_attempts (attempt_id, node_id, attempt_number, retry_of_attempt_id, session_id, created_at) VALUES (?, ?, 2, ?, NULL, ?)").run(randomUUID(), nodeId, randomUUID(), STAMP),
      ).toThrow();
      expect(runMigrations(db)).toEqual({ applied: [], currentVersion: 15 });
    } finally {
      db.close();
    }
  });
});

describe("an attempt is one dispatch of a node by a live run", () => {
  it("names the session it started: no NULL, no session of another node, and a session belongs to one attempt", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    const db = dbOf(env);
    expect(() =>
      db.prepare("INSERT INTO node_attempts (attempt_id, node_id, attempt_number, retry_of_attempt_id, session_id, created_at) VALUES (?, ?, 1, NULL, NULL, ?)").run(randomUUID(), run.nodeA, STAMP),
    ).toThrow(/session/);
    expect(() => seedAttempt(env, run.nodeA, seedSession(env, run.nodeB))).toThrow(/carries the run, task, agent and agent snapshot/);
    expect(() => seedAttempt(env, run.nodeA, randomUUID())).toThrow();
    const { sessionId } = seedAttempt(env, run.nodeA);
    expect(() => seedAttempt(env, run.nodeB, sessionId)).toThrow();
    expect(findAttemptBySession(db, sessionId)?.nodeId).toBe(run.nodeA);
    expect(findAttemptBySession(db, randomUUID())).toBeUndefined();
    const orphanSession = seedSession(env, run.nodeB);
    db.prepare("UPDATE sessions SET agent_snapshot_id = ? WHERE session_id = ?").run(env.snapshotA, orphanSession);
    expect(() => seedAttempt(env, run.nodeB, orphanSession)).toThrow();
  });

  it("is refused for a run that is not queued or running, whatever the node says", async () => {
    const env = await open();
    for (const to of ["cancelled", "failed"] as const) {
      const run = seedRun(env);
      nextRunState(env, run.runId, to);
      expect(() => seedAttempt(env, run.nodeA), to).toThrow(/queued or running run/);
    }
    const waiting = seedRun(env);
    nextRunState(env, waiting.runId, "running");
    nextRunState(env, waiting.runId, "waiting");
    expect(() => seedAttempt(env, waiting.nodeA)).toThrow(/queued or running run/);
    const running = seedRun(env);
    nextRunState(env, running.runId, "running");
    expect(() => seedAttempt(env, running.nodeA)).not.toThrow();
  });

  it("is refused while the dispatch gate is closed and allowed again once it is open", async () => {
    const env = await open();
    const run = seedRun(env);
    rawConfirmedControl(env, run.runId, "pause");
    expect(readGate(dbOf(env), run.runId).state).toBe("closed");
    expect(() => seedAttempt(env, run.nodeA)).toThrow(/gate is open/);
    rawConfirmedControl(env, run.runId, "resume");
    expect(readGate(dbOf(env), run.runId).state).toBe("open");
    expect(() => seedAttempt(env, run.nodeA)).not.toThrow();
  });

  it("is refused for a node that has ended and for a node that already has a live attempt", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    nextNodeState(env, run.nodeA, "cancelled");
    expect(() => seedAttempt(env, run.nodeA)).toThrow(/has not ended/);
    const { attemptId } = seedAttempt(env, run.nodeB);
    expect(() => seedAttempt(env, run.nodeB)).toThrow();
    expect(countActiveAttempts(dbOf(env), run.runId)).toBe(1);
    expect(listRunAttempts(dbOf(env), run.runId).map((attempt) => [attempt.attemptId, attempt.state])).toEqual([[attemptId, "pending"]]);
  });

  it("never passes the run's confirmed concurrency limit, and an ended attempt frees its slot", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 1 } });
    const first = seedAttempt(env, run.nodeA);
    expect(() => seedAttempt(env, run.nodeB)).toThrow(/concurrency limit/);
    expect(countActiveAttempts(dbOf(env), run.runId)).toBe(1);
    expect(listRunIdsWithActiveAttempts(dbOf(env))).toEqual([run.runId]);
    endAttempt(env, first.attemptId, "failed");
    expect(countActiveAttempts(dbOf(env), run.runId)).toBe(0);
    expect(() => seedAttempt(env, run.nodeB)).not.toThrow();
    expect(() => seedAttempt(env, run.nodeA)).toThrow(/concurrency limit/);
    const wide = seedRun(env, { run: { concurrencyLimit: 2 } });
    expect(() => seedAttempt(env, wide.nodeA)).not.toThrow();
    expect(() => seedAttempt(env, wide.nodeB)).not.toThrow();
  });

  it("the claim table is kept by triggers only: no edit, no early release, no claim of its own", async () => {
    const env = await open();
    const run = seedRun(env);
    const { attemptId } = seedAttempt(env, run.nodeA);
    const db = dbOf(env);
    expect(() => db.prepare("UPDATE active_run_attempts SET run_id = ? WHERE attempt_id = ?").run(randomUUID(), attemptId)).toThrow(/cannot be updated/);
    expect(() => db.prepare("DELETE FROM active_run_attempts WHERE attempt_id = ?").run(attemptId)).toThrow(/released only when it has ended/);
    expect(() => db.prepare("INSERT INTO active_run_attempts (attempt_id, node_id, run_id) VALUES (?, ?, ?)").run(randomUUID(), run.nodeB, run.runId)).toThrow();
    expect(countActiveAttempts(db, run.runId)).toBe(1);
  });
});

describe("the state history of an attempt", () => {
  it("starts at pending by the scheduler, continues without a gap, ends in a terminal state and completes only with verified evidence", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    const { attemptId } = seedAttempt(env, run.nodeA);
    const db = dbOf(env);
    const raw = (step: number, from: string | null, to: string, evidence: string = verifiedJson(), eventId: string = journalEvent(env)) =>
      db
        .prepare(
          `INSERT INTO node_attempt_state_history (attempt_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, ?, ?, ?, 'runtime', ?, ?, ?, ?)`,
        )
        .run(attemptId, step, from, to, evidence, eventId, randomUUID(), STAMP);
    expect(() => raw(3, "pending", "running")).toThrow(/continues the previous state/);
    expect(() => raw(2, "running", "completed")).toThrow(/continues the previous state/);
    expect(() => raw(2, "pending", "pending")).toThrow();
    expect(() => raw(2, "pending", "running", "[]")).toThrow();
    expect(() => raw(2, "pending", "running", JSON.stringify([{ source: "x" }]))).toThrow(/well-formed/);
    expect(() => raw(2, "pending", "running", verifiedJson(), randomUUID())).toThrow(/event of the journal/);
    expect(() => raw(2, "pending", "completed", JSON.stringify([pendingEvidence()]))).toThrow(/verified evidence/);
    raw(2, "pending", "running");
    expect(() => raw(3, "running", "pending")).toThrow();
    raw(3, "running", "completed");
    expect(() => raw(4, "completed", "failed")).toThrow();
    expect(() => raw(4, "completed", "running")).toThrow();
    expect(() => db.prepare("UPDATE node_attempt_state_history SET to_state = 'failed' WHERE attempt_id = ?").run(attemptId)).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM node_attempt_state_history WHERE attempt_id = ?").run(attemptId)).toThrow(/append-only/);
    expect(listRunAttempts(db, run.runId)[0]?.state).toBe("completed");
    expect(countActiveAttempts(db, run.runId)).toBe(0);
  });

  it("the repository applies the attempt table before writing and refuses what it forbids", async () => {
    const env = await open();
    const run = seedRun(env);
    const { attemptId } = seedAttempt(env, run.nodeA);
    const base = { source: "runtime" as const, eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP };
    expect(() => appendAttemptTransition(dbOf(env), attemptId, { ...base, to: "completed", evidence: [pendingEvidence()] })).toThrow(TransitionRejectedError);
    expect(() => appendAttemptTransition(dbOf(env), attemptId, { ...base, to: "running", evidence: [] })).toThrow(TransitionRejectedError);
    appendAttemptTransition(dbOf(env), attemptId, { ...base, to: "running", evidence: [verified()] });
    appendAttemptTransition(dbOf(env), attemptId, { ...base, eventId: journalEvent(env), to: "failed", evidence: [verified()], reason: "boom" });
    expect(() => appendAttemptTransition(dbOf(env), attemptId, { ...base, eventId: journalEvent(env), to: "running", evidence: [verified()] })).toThrow(TransitionRejectedError);
    const [attempt] = listRunAttempts(dbOf(env), run.runId);
    expect(attempt).toMatchObject({ attemptId, state: "failed", attemptNumber: 1 });
  });
});

describe("a node moves only as its attempts and criteria allow", () => {
  it("queued needs a live attempt, a live run and an open gate", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    expect(() => nextNodeState(env, run.nodeA, "queued")).toThrow(/live attempt/);
    seedAttempt(env, run.nodeA);
    nextNodeState(env, run.nodeA, "queued");

    const closed = seedRun(env, { run: { concurrencyLimit: 2 } });
    seedAttempt(env, closed.nodeA);
    rawConfirmedControl(env, closed.runId, "pause");
    expect(() => nextNodeState(env, closed.nodeA, "queued")).toThrow(/gate is open/);

    const waiting = seedRun(env, { run: { concurrencyLimit: 2 } });
    seedAttempt(env, waiting.nodeA);
    nextRunState(env, waiting.runId, "running");
    nextRunState(env, waiting.runId, "waiting");
    expect(() => nextNodeState(env, waiting.nodeA, "queued")).toThrow(/queued or running run/);
  });

  it("running needs a live attempt, except on the way to completed after the attempt completed", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    const { attemptId } = seedAttempt(env, run.nodeA);
    nextNodeState(env, run.nodeA, "queued");
    nextNodeState(env, run.nodeA, "running");
    endAttempt(env, attemptId, "completed");
    nextNodeState(env, run.nodeA, "waiting");
    expect(() => nextNodeState(env, run.nodeA, "running")).not.toThrow();

    const failed = seedRun(env, { run: { concurrencyLimit: 2 } });
    const second = seedAttempt(env, failed.nodeA);
    nextNodeState(env, failed.nodeA, "queued");
    nextNodeState(env, failed.nodeA, "running");
    endAttempt(env, second.attemptId, "failed");
    nextNodeState(env, failed.nodeA, "waiting");
    expect(() => nextNodeState(env, failed.nodeA, "running")).toThrow(/runs only with a live attempt/);
    const third = seedRun(env);
    expect(() => nextNodeState(env, third.nodeA, "running")).toThrow();
  });

  it("completed needs the latest attempt completed AND every required criterion verified, at least one existing", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    const { attemptId } = seedAttempt(env, run.nodeA);
    nextNodeState(env, run.nodeA, "queued");
    nextNodeState(env, run.nodeA, "running");
    const taskId = (dbOf(env).prepare("SELECT task_id FROM run_nodes WHERE node_id = ?").get(run.nodeA) as { task_id: string }).task_id;
    // Every required criterion is verified here, so the live attempt is the only thing that can refuse the completion.
    dbOf(env)
      .prepare(
        `INSERT INTO acceptance_criteria (criterion_id, task_id, position, description, required, lifecycle, evidence_json, verified_at, created_at, updated_at)
         VALUES (?, ?, 0, 'Done', 1, 'verified', ?, ?, ?, ?)`,
      )
      .run(randomUUID(), taskId, JSON.stringify([verified()]), STAMP, STAMP, STAMP);
    expect(() => nextNodeState(env, run.nodeA, "completed", { evidence: [verified()] })).toThrow(/latest attempt completed/);
    for (const to of ["failed", "cancelled"] as const) {
      const other = seedRun(env, { run: { concurrencyLimit: 2 } });
      const ended = seedAttempt(env, other.nodeA);
      const otherTask = (dbOf(env).prepare("SELECT task_id FROM run_nodes WHERE node_id = ?").get(other.nodeA) as { task_id: string }).task_id;
      rawVerifyCriteria(env, otherTask);
      nextNodeState(env, other.nodeA, "queued");
      nextNodeState(env, other.nodeA, "running");
      endAttempt(env, ended.attemptId, to);
      expect(() => nextNodeState(env, other.nodeA, "completed", { evidence: [verified()] }), to).toThrow(/latest attempt completed/);
    }
    endAttempt(env, attemptId, "completed");
    dbOf(env).prepare("UPDATE acceptance_criteria SET lifecycle = 'pending', verified_at = NULL WHERE task_id = ?").run(taskId);
    expect(() => nextNodeState(env, run.nodeA, "completed", { evidence: [verified()] })).toThrow(/acceptance criterion/);
    dbOf(env)
      .prepare(
        `INSERT INTO acceptance_criteria (criterion_id, task_id, position, description, required, lifecycle, evidence_json, verified_at, created_at, updated_at)
         VALUES (?, ?, 0, 'Open', 1, 'pending', '[]', NULL, ?, ?)`,
      )
      .run(randomUUID(), taskId, STAMP, STAMP);
    expect(() => nextNodeState(env, run.nodeA, "completed", { evidence: [verified()] })).toThrow(/acceptance criterion/);
    rawVerifyCriteria(env, taskId);
    nextNodeState(env, run.nodeA, "completed", { evidence: [verified()] });
    expect(listRunNodes(dbOf(env), run.runId).find((node) => node.nodeId === run.nodeA)?.state).toBe("completed");
  });

  it("an optional criterion does not hold a node back, a required one that failed does", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    const { attemptId } = seedAttempt(env, run.nodeA);
    nextNodeState(env, run.nodeA, "queued");
    nextNodeState(env, run.nodeA, "running");
    endAttempt(env, attemptId, "completed");
    const taskId = (dbOf(env).prepare("SELECT task_id FROM run_nodes WHERE node_id = ?").get(run.nodeA) as { task_id: string }).task_id;
    const insert = (position: number, required: number, lifecycle: string) =>
      dbOf(env)
        .prepare(
          `INSERT INTO acceptance_criteria (criterion_id, task_id, position, description, required, lifecycle, evidence_json, verified_at, created_at, updated_at)
           VALUES (?, ?, ?, 'c', ?, ?, '[]', NULL, ?, ?)`,
        )
        .run(randomUUID(), taskId, position, required, lifecycle, STAMP, STAMP);
    insert(0, 1, "failed");
    insert(1, 0, "pending");
    expect(() => nextNodeState(env, run.nodeA, "completed", { evidence: [verified()] })).toThrow(/acceptance criterion/);
    dbOf(env).prepare("UPDATE acceptance_criteria SET lifecycle = 'verified', verified_at = ? WHERE task_id = ? AND required = 1").run(STAMP, taskId);
    expect(() => nextNodeState(env, run.nodeA, "completed", { evidence: [verified()] })).not.toThrow();
  });

  it("the helper path through every step (attempt, running, finish) leaves a consistent run", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    rawCompleteNode(env, run.nodeA);
    const { attemptId } = rawRunNode(env, run.nodeB);
    expect(countActiveAttempts(dbOf(env), run.runId)).toBe(1);
    rawFinishNode(env, run.nodeB, attemptId);
    expect(countActiveAttempts(dbOf(env), run.runId)).toBe(0);
    expect(listRunNodes(dbOf(env), run.runId).map((node) => node.state)).toEqual(["completed", "completed"]);
  });
});

describe("the dispatch gate is the last row of an append-only history", () => {
  const gateRow = (env: OrchEnv, runId: string, fields: { step: number; from: string | null; to: string; controlId: string; evidence?: string; eventId?: string }) =>
    dbOf(env)
      .prepare(
        `INSERT INTO run_dispatch_gate_history (run_id, step, from_state, to_state, control_id, source, evidence_json, event_id, correlation_id, occurred_at)
         VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?, ?)`,
      )
      .run(runId, fields.step, fields.from, fields.to, fields.controlId, fields.evidence ?? verifiedJson(), fields.eventId ?? journalEvent(env), randomUUID(), STAMP);

  const control = (env: OrchEnv, runId: string, operation: "pause" | "resume" | "stop"): string => {
    const controlId = randomUUID();
    insertControl(dbOf(env), { controlId, runId, operation, eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: STAMP }, { evidence: [pendingEvidence()], eventId: journalEvent(env) });
    return controlId;
  };

  it("is open without a row, closed by a pause of its own run, open again by a resume, each with evidence", async () => {
    const env = await open();
    const run = seedRun(env);
    expect(readGate(dbOf(env), run.runId)).toEqual({ state: "open", step: 0, evidence: [] });
    const pause = control(env, run.runId, "pause");
    appendGateChange(dbOf(env), run.runId, { to: "closed", controlId: pause, source: "user", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
    const closed = readGate(dbOf(env), run.runId);
    expect(closed).toMatchObject({ state: "closed", step: 1, controlId: pause, since: STAMP });
    expect(closed.evidence).toHaveLength(1);
    expect(() => appendGateChange(dbOf(env), run.runId, { to: "closed", controlId: pause, source: "user", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP })).toThrow(TransitionRejectedError);
    const resume = control(env, run.runId, "resume");
    appendGateChange(dbOf(env), run.runId, { to: "open", controlId: resume, source: "user", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
    expect(readGate(dbOf(env), run.runId)).toMatchObject({ state: "open", step: 2, controlId: resume });
    expect(() => appendGateChange(dbOf(env), run.runId, { to: "closed", controlId: pause, source: "user", evidence: [], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP })).toThrow(TransitionRejectedError);
  });

  it("the database refuses what the repository would not write: a first open, a gap, a control of another run or operation, no event, bad evidence", async () => {
    const env = await open();
    const run = seedRun(env);
    const other = seedRun(env);
    const pause = control(env, run.runId, "pause");
    const resume = control(env, run.runId, "resume");
    const foreign = control(env, other.runId, "pause");
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "open", controlId: resume })).toThrow();
    expect(() => gateRow(env, run.runId, { step: 2, from: "closed", to: "open", controlId: resume })).toThrow(/continues the previous state/);
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: foreign })).toThrow(/caused by a control of its run/);
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: resume })).toThrow(/caused by a control of its run/);
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: randomUUID() })).toThrow();
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: pause, eventId: randomUUID() })).toThrow(/event of the journal/);
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: pause, evidence: "[]" })).toThrow();
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: pause, evidence: JSON.stringify([{ source: "s", occurredAt: STAMP, status: "invented" }]) })).toThrow(/well-formed/);
    gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: pause });
    expect(() => gateRow(env, run.runId, { step: 2, from: "closed", to: "closed", controlId: pause })).toThrow();
    expect(() => dbOf(env).prepare("UPDATE run_dispatch_gate_history SET to_state = 'open'").run()).toThrow(/append-only/);
    expect(() => dbOf(env).prepare("DELETE FROM run_dispatch_gate_history").run()).toThrow(/append-only/);
    expect(() => dbOf(env).prepare("INSERT OR REPLACE INTO run_dispatch_gate_history (seq, run_id, step, from_state, to_state, control_id, source, evidence_json, event_id, correlation_id, occurred_at) VALUES (1, ?, 1, NULL, 'closed', ?, 'user', ?, ?, 'c', ?)").run(run.runId, pause, verifiedJson(), journalEvent(env), STAMP)).toThrow();
  });

  it("a run that has ended no longer takes a gate change or a control", async () => {
    const env = await open();
    const run = seedRun(env);
    const pause = control(env, run.runId, "pause");
    nextRunState(env, run.runId, "cancelled");
    expect(() => gateRow(env, run.runId, { step: 1, from: null, to: "closed", controlId: pause })).toThrow(/has not ended/);
    expect(() => control(env, run.runId, "pause")).toThrow(/has not ended/);
  });
});

describe("a control is requested once and reaches one verdict", () => {
  const request = (env: OrchEnv, runId: string, operation: "pause" | "resume" = "pause"): string => {
    const controlId = randomUUID();
    insertControl(dbOf(env), { controlId, runId, operation, eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: STAMP }, { evidence: [pendingEvidence()], eventId: journalEvent(env) });
    return controlId;
  };
  const outcomeRow = (env: OrchEnv, controlId: string, f: { step: number; from: string | null; to: string; gateStep?: number | null; evidence?: string }) =>
    dbOf(env)
      .prepare(
        `INSERT INTO run_control_outcomes (control_id, step, from_outcome, outcome, gate_step, evidence_json, event_id, correlation_id, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(controlId, f.step, f.from, f.to, f.gateStep ?? null, f.evidence ?? verifiedJson(), journalEvent(env), randomUUID(), STAMP);
  const close = (env: OrchEnv, runId: string, controlId: string): number =>
    appendGateChange(dbOf(env), runId, { to: "closed", controlId, source: "user", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
  const verdict = (env: OrchEnv, controlId: string, outcome: "unknown" | "rejected") =>
    appendControlOutcome(dbOf(env), controlId, { outcome, evidence: [outcome === "unknown" ? { source: "s", occurredAt: STAMP, status: "unknown" } : verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });

  it("starts pending; pending -> confirmed | unknown | rejected; unknown -> confirmed | rejected; nothing leaves confirmed or rejected", async () => {
    const env = await open();
    const run = seedRun(env);
    const a = request(env, run.runId);
    expect(findControl(dbOf(env), a)).toMatchObject({ operation: "pause", outcome: "pending", outcomeStep: 1 });
    expect(listUnsettledControls(dbOf(env)).map((control) => control.controlId)).toEqual([a]);
    verdict(env, a, "unknown");
    expect(findControl(dbOf(env), a)?.outcome).toBe("unknown");
    expect(listUnsettledControls(dbOf(env)).map((control) => control.controlId)).toEqual([a]);
    verdict(env, a, "rejected");
    expect(findControl(dbOf(env), a)?.outcome).toBe("rejected");
    expect(listUnsettledControls(dbOf(env))).toEqual([]);
    expect(() => verdict(env, a, "unknown")).toThrow(TransitionRejectedError);
    expect(() => outcomeRow(env, a, { step: 4, from: "rejected", to: "pending" })).toThrow();
    expect(() => outcomeRow(env, a, { step: 4, from: "rejected", to: "confirmed", gateStep: 1 })).toThrow();
    const b = request(env, run.runId);
    expect(() => verdict(env, b, "unknown")).not.toThrow();
    expect(() => outcomeRow(env, b, { step: 3, from: "unknown", to: "unknown" })).toThrow();
    expect(() => outcomeRow(env, b, { step: 3, from: "unknown", to: "pending" })).toThrow();
    expect(() => outcomeRow(env, b, { step: 4, from: "unknown", to: "rejected" })).toThrow(/continues the previous outcome/);
    expect(() => outcomeRow(env, b, { step: 1, from: null, to: "confirmed", gateStep: 1 })).toThrow();
  });

  it("confirmed needs the gate row of this very control in the state the operation asks for, and verified evidence", async () => {
    const env = await open();
    const run = seedRun(env);
    const pause = request(env, run.runId);
    expect(() => outcomeRow(env, pause, { step: 2, from: "pending", to: "confirmed", gateStep: 1 })).toThrow(/dispatch gate/);
    const gateStep = close(env, run.runId, pause);
    expect(() => outcomeRow(env, pause, { step: 2, from: "pending", to: "confirmed", gateStep: gateStep + 1 })).toThrow(/dispatch gate/);
    expect(() => outcomeRow(env, pause, { step: 2, from: "pending", to: "confirmed", gateStep: gateStep, evidence: JSON.stringify([pendingEvidence()]) })).toThrow(/verified evidence/);
    expect(() => outcomeRow(env, pause, { step: 2, from: "pending", to: "confirmed", gateStep: null })).toThrow();
    expect(() => outcomeRow(env, pause, { step: 2, from: "pending", to: "rejected", gateStep })).toThrow();
    expect(() => appendControlOutcome(dbOf(env), pause, { outcome: "rejected", gateStep, evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP })).toThrow(TransitionRejectedError);
    outcomeRow(env, pause, { step: 2, from: "pending", to: "confirmed", gateStep });
    expect(findControl(dbOf(env), pause)).toMatchObject({ outcome: "confirmed", gateStep });

    const other = request(env, run.runId, "resume");
    expect(() => outcomeRow(env, other, { step: 2, from: "pending", to: "confirmed", gateStep })).toThrow(/dispatch gate/);
  });

  it("is immutable and append-only; evidence and event are checked; the list is newest first with a stable cursor", async () => {
    const env = await open();
    const run = seedRun(env);
    const ids = [request(env, run.runId), request(env, run.runId), request(env, run.runId)];
    const db = dbOf(env);
    expect(() => db.prepare("UPDATE run_controls SET operation = 'resume'").run()).toThrow(/immutable/);
    expect(() => db.prepare("DELETE FROM run_controls").run()).toThrow(/immutable/);
    expect(() => db.prepare("UPDATE run_control_outcomes SET outcome = 'confirmed'").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM run_control_outcomes").run()).toThrow(/append-only/);
    expect(() => db.prepare("INSERT INTO run_controls (control_id, run_id, operation, requested_by, event_id, correlation_id, requested_at) VALUES (?, ?, 'pause', 'agent', ?, 'c', ?)").run(randomUUID(), run.runId, journalEvent(env), STAMP)).toThrow();
    expect(() => db.prepare("INSERT INTO run_controls (control_id, run_id, operation, requested_by, event_id, correlation_id, requested_at) VALUES (?, ?, 'pause', 'user', ?, 'c', ?)").run(randomUUID(), run.runId, randomUUID(), STAMP)).toThrow(/event of the journal/);
    expect(() => db.prepare("INSERT INTO run_controls (control_id, run_id, operation, requested_by, event_id, correlation_id, requested_at) VALUES (?, ?, 'kill', 'user', ?, 'c', ?)").run(randomUUID(), run.runId, journalEvent(env), STAMP)).toThrow();
    expect(() => outcomeRow(env, ids[0]!, { step: 2, from: "pending", to: "unknown", evidence: JSON.stringify([{ source: "s" }]) })).toThrow(/well-formed/);
    expect(findLatestControl(db, run.runId)?.controlId).toBe(ids[2]);
    const first = listControls(db, run.runId, { limit: 2 });
    expect(first.map((control) => control.controlId)).toEqual([ids[2], ids[1]]);
    const second = listControls(db, run.runId, { limit: 2, cursor: first[1]!.seq });
    expect(second.map((control) => control.controlId)).toEqual([ids[0]]);
    expect(findControl(db, randomUUID())).toBeUndefined();
    expect(findLatestControl(db, randomUUID())).toBeUndefined();
  });
});

describe("a run is paused and resumed only on the evidence of a confirmed control", () => {
  it("paused needs the last control to be a confirmed pause that closed the gate; resumed the same for a resume that opened it", async () => {
    const env = await open();
    const run = seedRun(env);
    nextRunState(env, run.runId, "running");
    expect(() => nextRunState(env, run.runId, "paused", { source: "user" })).toThrow(/confirmed pause/);
    const pendingId = randomUUID();
    insertControl(dbOf(env), { controlId: pendingId, runId: run.runId, operation: "pause", eventId: journalEvent(env), correlationId: randomUUID(), requestedAt: STAMP }, { evidence: [pendingEvidence()], eventId: journalEvent(env) });
    expect(() => nextRunState(env, run.runId, "paused", { source: "user" })).toThrow(/confirmed pause/);
    appendControlOutcome(dbOf(env), pendingId, { outcome: "unknown", evidence: [{ source: "s", occurredAt: STAMP, status: "unknown" }], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
    expect(() => nextRunState(env, run.runId, "paused", { source: "user" })).toThrow(/confirmed pause/);

    const settled = rawConfirmedControl(env, run.runId, "pause");
    expect(settled).toBeDefined();
    nextRunState(env, run.runId, "paused", { source: "user" });
    expect(() => nextRunState(env, run.runId, "running", { source: "user" })).toThrow(/confirmed resume/);
    rawConfirmedControl(env, run.runId, "resume");
    nextRunState(env, run.runId, "running", { source: "user" });
    expect(() => nextRunState(env, run.runId, "paused", { source: "user" })).toThrow(/confirmed pause/);
  });

  it("a stale confirmed pause does not pause the run again after a later control", async () => {
    const env = await open();
    const run = seedRun(env);
    nextRunState(env, run.runId, "running");
    rawConfirmedControl(env, run.runId, "pause");
    nextRunState(env, run.runId, "paused", { source: "user" });
    rawConfirmedControl(env, run.runId, "resume");
    nextRunState(env, run.runId, "running", { source: "user" });
    nextRunState(env, run.runId, "waiting");
    expect(() => nextRunState(env, run.runId, "paused", { source: "user" })).toThrow();
  });
});

describe("the cause of a step is an object or nothing", () => {
  it("accepts a JSON object, refuses a scalar and a list, in both histories", async () => {
    const env = await open();
    const run = seedRun(env, { run: { concurrencyLimit: 2 } });
    const db = dbOf(env);
    const write = (table: "run_state_history" | "run_node_state_history", cause: string) => {
      const [idColumn, id, from, to] = table === "run_state_history" ? ["run_id", run.runId, "queued", "running"] : ["node_id", run.nodeA, "pending", "blocked"];
      const step = (db.prepare(`SELECT MAX(step) AS s FROM ${table} WHERE ${idColumn} = ?`).get(id) as { s: number }).s + 1;
      db.prepare(
        `INSERT INTO ${table} (${idColumn}, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at, cause_json)
         VALUES (?, ?, ?, ?, 'scheduler', ?, ?, ?, ?, ?)`,
      ).run(id, step, from, to, verifiedJson(), journalEvent(env), randomUUID(), STAMP, cause);
    };
    for (const table of ["run_state_history", "run_node_state_history"] as const) {
      expect(() => write(table, "[]"), table).toThrow();
      expect(() => write(table, '"text"'), table).toThrow();
      expect(() => write(table, "not json"), table).toThrow();
      expect(() => write(table, '{"kind":"bridge"}'), table).not.toThrow();
    }
  });
});
