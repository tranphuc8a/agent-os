import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  NODE_STATES,
  RUN_STATES,
  type NodeState,
  type RunState,
} from "../../src/shared/contracts/index.js";
import { NODE_TRANSITIONS, RUN_TRANSITIONS } from "../../src/server/domain/orchestration/stateMachine.js";
import { openDatabase } from "../../src/server/infrastructure/sqlite/database.js";
import { checksumOf, runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import {
  findRun,
  insertRun,
  insertRunNode,
  insertWorkflow,
  insertWorkflowArchival,
  insertWorkflowVersion,
  listRunNodes,
  listRunStateRecords,
  listRuns,
  listWorkflows,
  findWorkflow,
  lifecycleOf,
} from "../../src/server/infrastructure/sqlite/orchestrationRepository.js";
import {
  HASH,
  STAMP,
  journalEvent,
  nextNodeState,
  nextRunState,
  pendingEvidence,
  authorizeRetry,
  endAttempt,
  rawCompleteNode,
  rawConfirmedControl,
  rawFinishNode,
  rawPauseRun,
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

describe("migration 12 (workflows, snapshots, runs)", () => {
  it("is the next migration after 11, contiguous, and the database reaches it", async () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_m, i) => i + 1));
    expect(MIGRATIONS.find((m) => m.version === 12)?.name).toBe("orchestration_workflows_runs_snapshots");
    const env = await open();
    const tables = dbOf(env)
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN
         ('workflow_definitions','workflow_versions','workflow_archivals','run_snapshots','runs','run_nodes',
          'node_attempts','run_state_history','run_node_state_history')`,
      )
      .all();
    expect(tables).toHaveLength(9);
  });

  it("applies on top of a database that already holds version 11 data and leaves that data untouched", () => {
    const db = openDatabase(":memory:");
    try {
      expect(runMigrations(db, MIGRATIONS.slice(0, 11)).currentVersion).toBe(11);
      const projectId = randomUUID();
      const taskId = randomUUID();
      db.prepare(
        `INSERT INTO projects (project_id, name, workspace_path, metadata_json, lifecycle, accessibility,
           accessibility_checked_at, accessibility_evidence_json, search_text, created_at, updated_at)
         VALUES (?, 'P', '/p', '{}', 'active', 'available', ?, '[]', 'p', ?, ?)`,
      ).run(projectId, STAMP, STAMP, STAMP);
      db.prepare(
        `INSERT INTO tasks (task_id, project_id, title, priority, lifecycle, search_text, created_at, updated_at)
         VALUES (?, ?, 'T', 'low', 'pending', 't', ?, ?)`,
      ).run(taskId, projectId, STAMP, STAMP);
      db.prepare(
        `INSERT INTO messages (message_id, kind, origin, sender_id, sender_kind, recipient_id, recipient_kind, content,
           task_id, run_id, correlation_id, request_hash, created_event_id, created_at)
         VALUES (?, 'report', 'agent', ?, 'agent', ?, 'agent', 'hi', ?, ?, ?, ?, ?, ?)`,
      ).run(randomUUID(), randomUUID(), randomUUID(), taskId, randomUUID(), randomUUID(), HASH, randomUUID(), STAMP);
      const tables = ["projects", "tasks", "messages", "events"];
      const before = tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all());

      expect(runMigrations(db)).toEqual({ applied: MIGRATIONS.slice(11).map((m) => m.version), currentVersion: MIGRATIONS.length });
      expect(tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
      expect(db.prepare("SELECT COUNT(*) AS n FROM runs").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM workflow_definitions").get()).toEqual({ n: 0 });
      expect(runMigrations(db)).toEqual({ applied: [], currentVersion: MIGRATIONS.length });
    } finally {
      db.close();
    }
  });

  it("is checksum-protected like every migration", () => {
    const db = openDatabase(":memory:");
    try {
      runMigrations(db);
      const original = MIGRATIONS[11]!;
      const edited = MIGRATIONS.map((m) => (m.version === 12 ? { ...m, sql: `${m.sql}\n-- edited` } : m));
      expect(checksumOf(edited[11]!)).not.toBe(checksumOf(original));
      expect(() => runMigrations(db, edited)).toThrow(/checksum/i);
    } finally {
      db.close();
    }
  });
});

describe("immutability", () => {
  it("rejects UPDATE, DELETE and INSERT OR REPLACE on every orchestration table", async () => {
    const env = await open();
    seedRun(env);
    const db = dbOf(env);
    const archived = randomUUID();
    insertWorkflow(db, { workflowId: archived, projectId: env.projectId, createdAt: STAMP });
    insertWorkflowArchival(db, { workflowId: archived, correlationId: randomUUID(), archivedAt: STAMP });
    const tables = [
      "workflow_definitions",
      "workflow_versions",
      "workflow_archivals",
      "run_snapshots",
      "runs",
      "run_nodes",
      "run_state_history",
      "run_node_state_history",
    ];
    for (const table of tables) {
      expect(() => db.exec(`DELETE FROM ${table}`), `${table} delete`).toThrow(/rejected/);
      expect(() => db.exec(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`), `${table} replace`).toThrow();
    }
    expect(() => db.exec("UPDATE workflow_versions SET goal = 'x'")).toThrow(/append-only: UPDATE rejected/);
    expect(() => db.exec("UPDATE run_snapshots SET plan_hash = 'x'")).toThrow(/immutable: UPDATE rejected/);
    expect(() => db.exec("UPDATE runs SET goal = 'x'")).toThrow(/immutable: UPDATE rejected/);
    expect(() => db.exec("UPDATE run_nodes SET required = 0")).toThrow(/immutable: UPDATE rejected/);
    expect(() => db.exec("UPDATE run_state_history SET to_state = 'completed'")).toThrow(/append-only: UPDATE rejected/);
    expect(() => db.exec("UPDATE run_node_state_history SET to_state = 'completed'")).toThrow(/append-only: UPDATE rejected/);
  });

  it("stores no state column on a run, a node, a snapshot or a definition: nothing to overwrite", async () => {
    const env = await open();
    const columns = (table: string) =>
      (dbOf(env).prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    for (const table of ["workflow_definitions", "workflow_versions", "run_snapshots", "runs", "run_nodes", "node_attempts"]) {
      expect(columns(table).filter((name) => /state|status|lifecycle|archived|completed|finished/i.test(name)), table).toEqual([]);
    }
  });
});

describe("workflow definition and versions", () => {
  it("numbers versions 1, 2, 3 and refuses a gap, a repeat and a version of an archived workflow", async () => {
    const env = await open();
    const db = dbOf(env);
    const workflowId = randomUUID();
    insertWorkflow(db, { workflowId, projectId: env.projectId, createdAt: STAMP });
    const version = (n: number, extra: Record<string, unknown> = {}) =>
      insertWorkflowVersion(db, {
        workflowId,
        version: n,
        name: "W",
        description: null,
        goal: "g",
        nodes: [],
        edges: [],
        contentHash: HASH,
        correlationId: randomUUID(),
        createdAt: STAMP,
        ...extra,
      });
    expect(() => version(2)).toThrow(/next version/);
    expect(() => version(0)).toThrow();
    version(1);
    expect(() => version(1)).toThrow();
    expect(() => version(3)).toThrow(/next version/);
    version(2);
    expect(findWorkflow(db, workflowId)).toMatchObject({ latestVersion: 2, archivedAt: null });
    insertWorkflowArchival(db, { workflowId, correlationId: randomUUID(), archivedAt: STAMP });
    expect(() => version(3)).toThrow(/archived workflow gets no new version/);
    expect(() => insertWorkflowArchival(db, { workflowId, correlationId: randomUUID(), archivedAt: STAMP })).toThrow(/UNIQUE|PRIMARY/);
    const archived = findWorkflow(db, workflowId);
    expect(archived).toBeDefined();
    expect(lifecycleOf(archived!)).toBe("archived");
  });

  it("checks lengths, content shape and the project/workflow references", async () => {
    const env = await open();
    const db = dbOf(env);
    const workflowId = randomUUID();
    expect(() => insertWorkflow(db, { workflowId, projectId: randomUUID(), createdAt: STAMP })).toThrow(/FOREIGN KEY/);
    expect(() => insertWorkflow(db, { workflowId, projectId: env.projectId, createdAt: "yesterday" })).toThrow(/CHECK/);
    insertWorkflow(db, { workflowId, projectId: env.projectId, createdAt: STAMP });
    expect(() => insertWorkflow(db, { workflowId, projectId: env.projectId, createdAt: STAMP })).toThrow(/UNIQUE/);
    const base = {
      workflowId,
      version: 1,
      name: "W",
      description: null,
      goal: "g",
      nodes: [],
      edges: [],
      contentHash: HASH,
      correlationId: randomUUID(),
      createdAt: STAMP,
    };
    expect(() => insertWorkflowVersion(db, { ...base, name: "" })).toThrow(/CHECK/);
    expect(() => insertWorkflowVersion(db, { ...base, name: "x".repeat(201) })).toThrow(/CHECK/);
    expect(() => insertWorkflowVersion(db, { ...base, goal: "" })).toThrow(/CHECK/);
    expect(() => insertWorkflowVersion(db, { ...base, description: "x".repeat(2001) })).toThrow(/CHECK/);
    expect(() => insertWorkflowVersion(db, { ...base, contentHash: "short" })).toThrow(/CHECK/);
    expect(() => insertWorkflowVersion(db, { ...base, correlationId: "" })).toThrow(/CHECK/);
    expect(() => insertWorkflowVersion(db, { ...base, workflowId: randomUUID() })).toThrow(/FOREIGN KEY/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO workflow_versions (workflow_id, version, name, goal, content_json, content_hash, correlation_id, created_at)
           VALUES (?, 1, 'W', 'g', '[]', ?, 'c', ?)`,
        )
        .run(workflowId, HASH, STAMP),
    ).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO workflow_versions (workflow_id, version, name, goal, content_json, content_hash, correlation_id, created_at)
           VALUES (?, 1, 'W', 'g', 'not json', ?, 'c', ?)`,
        )
        .run(workflowId, HASH, STAMP),
    ).toThrow(/CHECK/);
    expect(() => insertWorkflowVersion(db, base)).not.toThrow();
  });

  it("lists with a cursor, newest first, filters by project and lifecycle", async () => {
    const env = await open();
    const db = dbOf(env);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const workflowId = randomUUID();
      ids.push(workflowId);
      insertWorkflow(db, {
        workflowId,
        projectId: i === 4 ? env.otherProjectId : env.projectId,
        createdAt: STAMP,
      });
      insertWorkflowVersion(db, {
        workflowId,
        version: 1,
        name: `W${i}`,
        description: null,
        goal: "g",
        nodes: [],
        edges: [],
        contentHash: HASH,
        correlationId: randomUUID(),
        createdAt: STAMP,
      });
    }
    insertWorkflowArchival(db, { workflowId: ids[1]!, correlationId: randomUUID(), archivedAt: STAMP });
    const first = listWorkflows(db, { projectId: env.projectId, limit: 2 });
    expect(first.map((w) => w.workflowId)).toEqual([ids[3], ids[2]]);
    const second = listWorkflows(db, { projectId: env.projectId, limit: 2, cursor: first[1]!.seq });
    expect(second.map((w) => w.workflowId)).toEqual([ids[1], ids[0]]);
    expect(listWorkflows(db, { projectId: env.projectId, limit: 10, lifecycle: "archived" }).map((w) => w.workflowId)).toEqual([ids[1]]);
    expect(listWorkflows(db, { limit: 10, lifecycle: "active" })).toHaveLength(4);
    expect(listWorkflows(db, { projectId: env.otherProjectId, limit: 10 }).map((w) => w.workflowId)).toEqual([ids[4]]);
  });
});

describe("snapshots, runs and nodes", () => {
  it("a snapshot belongs to its workflow version and to the project of its workflow", async () => {
    const env = await open();
    expect(() => seedRun(env, { snapshot: { projectId: env.otherProjectId } })).toThrow(/project of its workflow/);
    expect(() => seedRun(env, { snapshot: { workflowVersion: 2 } })).toThrow(/FOREIGN KEY/);
    expect(() => seedRun(env, { snapshot: { contentJson: "[]" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { snapshot: { contentJson: "nope" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { snapshot: { planHash: "short" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { snapshot: { contentHash: "short" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { snapshot: { projectId: randomUUID() } })).toThrow(/FOREIGN KEY|project of its workflow/);
  });

  it("a run belongs to the project, workflow version and plan of its snapshot, once", async () => {
    const env = await open();
    const ok = seedRun(env);
    const db = dbOf(env);
    const snapshot = db.prepare("SELECT * FROM run_snapshots WHERE snapshot_id = ?").get(ok.snapshotId) as {
      workflow_id: string;
    };
    const attempt = (run: Record<string, unknown>) =>
      insertRun(db, {
        runId: randomUUID(),
        workflowId: snapshot.workflow_id,
        workflowVersion: 1,
        projectId: env.projectId,
        snapshotId: ok.snapshotId,
        goal: "Goal",
        concurrencyLimit: 2,
        maxRetriesPerNode: 1,
        timeLimitMs: null,
        confirmedAt: STAMP,
        planHash: HASH,
        correlationId: randomUUID(),
        createdAt: STAMP,
        ...run,
      });
    expect(() => attempt({})).toThrow(/UNIQUE/);
    expect(() => seedRun(env, { run: { projectId: env.otherProjectId } })).toThrow(/belongs to the project/);
    expect(() => seedRun(env, { run: { planHash: "b".repeat(64) } })).toThrow(/belongs to the project, workflow version and plan/);
    expect(() => seedRun(env, { run: { snapshotId: randomUUID() } })).toThrow(/FOREIGN KEY|belongs to the project/);
    expect(() => seedRun(env, { run: { goal: "" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { run: { concurrencyLimit: 0 } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { run: { concurrencyLimit: 65 } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { run: { maxRetriesPerNode: -1 } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { run: { maxRetriesPerNode: 101 } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { run: { timeLimitMs: 999 } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { run: { confirmedAt: "now" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { run: { timeLimitMs: 60_000, concurrencyLimit: 64, maxRetriesPerNode: 100 } })).not.toThrow();
  });

  it("a node uses a task of the run project, an agent snapshot of its own agent, and unique keys", async () => {
    const env = await open();
    expect(() => seedRun(env, { nodeA: { taskId: env.taskOther } })).toThrow(/task of the run project/);
    expect(() => seedRun(env, { nodeA: { agentSnapshotId: env.snapshotB } })).toThrow(/snapshot of its own agent/);
    expect(() => seedRun(env, { nodeA: { taskId: randomUUID() } })).toThrow(/FOREIGN KEY|task of the run project/);
    expect(() => seedRun(env, { nodeA: { agentId: randomUUID() } })).toThrow(/FOREIGN KEY|snapshot of its own agent/);
    expect(() => seedRun(env, { nodeA: { agentRole: "boss" as never } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { nodeA: { nodeKey: "" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { nodeA: { position: -1 } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { nodeA: { title: "" } })).toThrow(/CHECK/);
    expect(() => seedRun(env, { nodeB: { nodeKey: "a" } })).toThrow(/UNIQUE/);
    expect(() => seedRun(env, { nodeB: { position: 0 } })).toThrow(/UNIQUE/);
    expect(() => seedRun(env, { nodeA: { taskId: env.taskA }, nodeB: { taskId: env.taskA, agentId: env.agentA, agentSnapshotId: env.snapshotA } })).toThrow(/UNIQUE/);
    const run = seedRun(env);
    expect(() =>
      insertRunNode(dbOf(env), {
        nodeId: run.nodeA,
        runId: run.runId,
        nodeKey: "c",
        position: 2,
        title: "C",
        taskId: env.taskA,
        agentId: env.agentA,
        agentSnapshotId: env.snapshotA,
        agentRole: "owner",
        required: false,
      }),
    ).toThrow(/before its first state/);
  });

  it("node_attempts: one dispatch per attempt, a retry links to the previous attempt of the same node, nothing is edited", async () => {
    const env = await open();
    const run = seedRun(env);
    const db = dbOf(env);
    const attempt = (nodeId: string, n: number, retryOf: string | null, sessionId: string = seedSession(env, nodeId)) =>
      db
        .prepare(
          "INSERT INTO node_attempts (attempt_id, node_id, attempt_number, retry_of_attempt_id, session_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(randomUUID(), nodeId, n, retryOf, sessionId, STAMP);
    expect(db.prepare("SELECT COUNT(*) AS n FROM node_attempts").get()).toEqual({ n: 0 });
    const first = seedAttempt(env, run.nodeA);
    expect(() => attempt(run.nodeA, 2, null)).toThrow(/CHECK/);
    expect(() => attempt(run.nodeA, 1, first.attemptId)).toThrow(/CHECK|previous attempt|retry attempt exists only after|more retries than/);
    expect(() => attempt(run.nodeA, 3, first.attemptId)).toThrow(/previous attempt|retry attempt exists only after|more retries than/);
    expect(() => attempt(run.nodeB, 2, first.attemptId)).toThrow(/previous attempt|retry attempt exists only after|more retries than/);
    expect(() => attempt(run.nodeA, 2, first.attemptId)).toThrow(/UNIQUE constraint failed: active_run_attempts.node_id|retry attempt exists only after/);
    endAttempt(env, first.attemptId, "failed");
    authorizeRetry(env, run.nodeA, first.attemptId);
    expect(() => attempt(run.nodeA, 2, first.attemptId, first.sessionId)).toThrow(/UNIQUE constraint failed: node_attempts.session_id/);
    expect(() => attempt(run.nodeA, 2, first.attemptId)).not.toThrow();
    expect(() => db.exec("DELETE FROM node_attempts")).toThrow(/rejected/);
    expect(() => db.exec("UPDATE node_attempts SET session_id = session_id")).toThrow(/rejected/);
  });

  it("reads a run with its derived state, its nodes in order, and lists with a cursor and a state filter", async () => {
    const env = await open();
    const first = seedRun(env);
    const second = seedRun(env);
    const db = dbOf(env);
    expect(findRun(db, first.runId)).toMatchObject({ status: "queued", projectId: env.projectId, concurrencyLimit: 2 });
    expect(listRunNodes(db, first.runId).map((n) => [n.nodeKey, n.state, n.required])).toEqual([
      ["a", "pending", true],
      ["b", "pending", true],
    ]);
    nextRunState(env, second.runId, "running");
    expect(findRun(db, second.runId)?.status).toBe("running");
    expect(findRun(db, first.runId)?.status).toBe("queued");
    expect(listRuns(db, { status: "running", limit: 10 }).map((r) => r.runId)).toEqual([second.runId]);
    expect(listRuns(db, { status: "queued", limit: 10 }).map((r) => r.runId)).toEqual([first.runId]);
    const page = listRuns(db, { projectId: env.projectId, limit: 1 });
    expect(page.map((r) => r.runId)).toEqual([second.runId]);
    expect(listRuns(db, { projectId: env.projectId, limit: 1, cursor: page[0]!.seq }).map((r) => r.runId)).toEqual([first.runId]);
    expect(listRuns(db, { projectId: env.otherProjectId, limit: 10 })).toEqual([]);
    expect(listRuns(db, { workflowId: first.workflowId, limit: 10 }).map((r) => r.runId)).toEqual([first.runId]);
    expect(listRunStateRecords(db, second.runId).map((r) => [r.step, r.from, r.to])).toEqual([
      [1, null, "queued"],
      [2, "queued", "running"],
    ]);
    seedAttempt(env, first.nodeA);
    nextNodeState(env, first.nodeA, "queued");
    expect(listRunNodes(db, first.runId)[0]?.state).toBe("queued");
  });
});

describe("state history chain", () => {
  it("starts at step 1 with queued/user (run) and pending/user (node), with evidence and a source", async () => {
    const env = await open();
    const { runId } = seedRun(env, { withQueued: false, withNodes: false });
    const db = dbOf(env);
    const insert = (over: Record<string, unknown>) => {
      const row = {
        run_id: runId,
        step: 1,
        from_state: null,
        to_state: "queued",
        source: "user",
        evidence_json: JSON.stringify([verified()]),
        event_id: journalEvent(env),
        correlation_id: randomUUID(),
        occurred_at: STAMP,
        ...over,
      };
      db.prepare(
        `INSERT INTO run_state_history (run_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
         VALUES (@run_id, @step, @from_state, @to_state, @source, @evidence_json, @event_id, @correlation_id, @occurred_at)`,
      ).run(row);
    };
    expect(() => insert({ to_state: "running" })).toThrow(/CHECK/);
    expect(() => insert({ source: "scheduler" })).toThrow(/CHECK/);
    expect(() => insert({ source: "browser" })).toThrow(/CHECK/);
    expect(() => insert({ evidence_json: "[]" })).toThrow(/CHECK/);
    expect(() => insert({ evidence_json: "{}" })).toThrow(/CHECK/);
    expect(() => insert({ evidence_json: "nope" })).toThrow(/CHECK/);
    expect(() => insert({ step: 2 })).toThrow(/CHECK|continues/);
    expect(() => insert({ step: 0 })).toThrow(/CHECK|continues/);
    expect(() => insert({ from_state: "queued" })).toThrow(/CHECK|continues/);
    expect(() => insert({ to_state: "unknown" })).toThrow(/CHECK/);
    expect(() => insert({ event_id: "" })).toThrow(/CHECK|names an event/);
    expect(() => insert({ correlation_id: "" })).toThrow(/CHECK/);
    expect(() => insert({ occurred_at: "now" })).toThrow(/CHECK/);
    insert({});
    expect(() => insert({})).toThrow(/UNIQUE|continues/);
  });

  it("each step continues the previous one: no gap, no repeat, from_state equals the previous to_state", async () => {
    const env = await open();
    const { runId, nodeA } = seedRun(env);
    const db = dbOf(env);
    seedAttempt(env, nodeA);
    const raw = (step: number, from: string | null, to: string) =>
      db
        .prepare(
          `INSERT INTO run_state_history (run_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, ?, ?, ?, 'scheduler', ?, ?, ?, ?)`,
        )
        .run(runId, step, from, to, JSON.stringify([pendingEvidence()]), journalEvent(env), randomUUID(), STAMP);
    expect(() => raw(3, "queued", "running")).toThrow(/continues the previous state/);
    expect(() => raw(2, "running", "waiting")).toThrow(/continues the previous state/);
    expect(() => raw(2, "planning", "running")).toThrow(/continues the previous state/);
    expect(() => raw(2, null, "running")).toThrow(/CHECK|continues/);
    raw(2, "queued", "running");
    expect(() => raw(2, "queued", "planning")).toThrow(/UNIQUE|continues/);
    const rawNode = (step: number, from: string | null, to: string) =>
      db
        .prepare(
          `INSERT INTO run_node_state_history (node_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, ?, ?, ?, 'scheduler', ?, ?, ?, ?)`,
        )
        .run(nodeA, step, from, to, JSON.stringify([pendingEvidence()]), journalEvent(env), randomUUID(), STAMP);
    expect(() => rawNode(3, "pending", "queued")).toThrow(/continues the previous state/);
    expect(() => rawNode(2, "queued", "running")).toThrow(/continues the previous state/);
    expect(() => rawNode(2, null, "queued")).toThrow(/CHECK|continues/);
    expect(() => rawNode(2, "pending", "queued")).not.toThrow();
  });

  it("refuses a history row for a run or node that does not exist", async () => {
    const env = await open();
    const db = dbOf(env);
    expect(() =>
      db
        .prepare(
          `INSERT INTO run_state_history (run_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, 1, NULL, 'queued', 'user', ?, ?, 'c', ?)`,
        )
        .run(randomUUID(), JSON.stringify([verified()]), journalEvent(env), STAMP),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO run_node_state_history (node_id, step, from_state, to_state, source, evidence_json, event_id, correlation_id, occurred_at)
           VALUES (?, 1, NULL, 'pending', 'user', ?, ?, 'c', ?)`,
        )
        .run(randomUUID(), JSON.stringify([verified()]), journalEvent(env), STAMP),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe("transition pairs agree with the TypeScript tables", () => {
  function reachRun(env: OrchEnv, runId: string, target: RunState): void {
    const path = shortestPath(RUN_TRANSITIONS, "queued", target);
    for (const step of path) {
      if (step === "paused") rawPauseRun(env, runId);
      else nextRunState(env, runId, step);
    }
  }

  function reachNode(env: OrchEnv, nodeId: string, target: NodeState): string {
    const { attemptId } = seedAttempt(env, nodeId);
    const path = shortestPath(NODE_TRANSITIONS, "pending", target);
    for (const step of path) nextNodeState(env, nodeId, step, { evidence: step === "completed" ? [verified()] : [pendingEvidence()] });
    return attemptId;
  }

  it("every run (from, to) pair other than completed is accepted by SQL exactly when the TS table allows it", async () => {
    const env = await open();
    const reachable = RUN_STATES.filter((s) => s !== "completed");
    let accepted = 0;
    let rejected = 0;
    for (const from of reachable) {
      for (const to of RUN_STATES.filter((s) => s !== "completed")) {
        const { runId } = seedRun(env, { withNodes: false });
        reachRun(env, runId, from);
        const allowed = RUN_TRANSITIONS[from].includes(to);
        let outcome: "accepted" | "rejected" = "accepted";
        try {
          if (to === "paused") rawConfirmedControl(env, runId, "pause");
          if (from === "paused" && to === "running") rawConfirmedControl(env, runId, "resume");
          nextRunState(env, runId, to);
        } catch {
          outcome = "rejected";
        }
        expect(outcome, `${from} -> ${to}`).toBe(allowed ? "accepted" : "rejected");
        if (allowed) accepted += 1;
        else rejected += 1;
      }
    }
    expect(accepted).toBeGreaterThan(20);
    expect(rejected).toBeGreaterThan(40);
  });

  it("every node (from, to) pair is accepted by SQL exactly when the TS table allows it (completed carries verified evidence)", async () => {
    const env = await open();
    let accepted = 0;
    for (const from of NODE_STATES.filter((s) => s !== "completed")) {
      for (const to of NODE_STATES) {
        const { nodeA } = seedRun(env);
        const attemptId = reachNode(env, nodeA, from);
        const allowed = NODE_TRANSITIONS[from].includes(to);
        let outcome: "accepted" | "rejected" = "accepted";
        try {
          if (to === "completed") {
            endAttempt(env, attemptId);
            rawVerifyCriteria(env, taskOfNode(env, nodeA));
          }
          nextNodeState(env, nodeA, to, { evidence: [verified()] });
        } catch {
          outcome = "rejected";
        }
        expect(outcome, `${from} -> ${to}`).toBe(allowed ? "accepted" : "rejected");
        if (allowed) accepted += 1;
      }
    }
    expect(accepted).toBeGreaterThan(20);
  });

  it("a terminal state has no successor", async () => {
    const env = await open();
    for (const terminal of ["failed", "cancelled"] as const) {
      const { runId, nodeA } = seedRun(env);
      endAttempt(env, reachNode(env, nodeA, terminal), "cancelled");
      reachRun(env, runId, terminal);
      for (const to of RUN_STATES) expect(() => nextRunState(env, runId, to), `run ${terminal} -> ${to}`).toThrow();
      for (const to of NODE_STATES) expect(() => nextNodeState(env, nodeA, to, { evidence: [verified()] }), `node ${terminal} -> ${to}`).toThrow();
    }
  });
});

describe("completion needs verified evidence", () => {
  it("a node completes only with at least one verified evidence item", async () => {
    const env = await open();
    const { nodeA } = seedRun(env);
    const { attemptId } = rawRunNode(env, nodeA);
    endAttempt(env, attemptId);
    rawVerifyCriteria(env, taskOfNode(env, nodeA));
    expect(() => nextNodeState(env, nodeA, "completed", { evidence: [pendingEvidence()] })).toThrow(/verified evidence/);
    expect(() =>
      nextNodeState(env, nodeA, "completed", { evidence: [{ source: "s", occurredAt: STAMP, status: "unknown" }] }),
    ).toThrow(/verified evidence/);
    nextNodeState(env, nodeA, "completed", { evidence: [pendingEvidence(), verified()] });
    expect(listRunNodes(dbOf(env), seedRunIdOf(env, nodeA))[0]?.state).toBe("completed");
  });

  it("a run completes only with verified evidence and every required node completed with verified evidence", async () => {
    const env = await open();
    const noNodes = seedRun(env, { withNodes: false });
    nextRunState(env, noNodes.runId, "running");
    expect(() => nextRunState(env, noNodes.runId, "completed", { evidence: [verified()] })).toThrow(/every required node completed/);

    const run = seedRun(env);
    nextRunState(env, run.runId, "running");
    expect(() => nextRunState(env, run.runId, "completed", { evidence: [verified()] })).toThrow(/every required node completed/);
    const attempts = [run.nodeA, run.nodeB].map((node) => rawRunNode(env, node));
    rawFinishNode(env, run.nodeA, attempts[0]!.attemptId);
    expect(() => nextRunState(env, run.runId, "completed", { evidence: [verified()] })).toThrow(/every required node completed/);
    nextNodeState(env, run.nodeB, "failed");
    expect(() => nextRunState(env, run.runId, "completed", { evidence: [verified()] })).toThrow(/every required node completed/);
    expect(findRun(dbOf(env), run.runId)?.status).toBe("running");

    const good = seedRun(env);
    nextRunState(env, good.runId, "running");
    for (const node of [good.nodeA, good.nodeB]) rawCompleteNode(env, node);
    expect(() => nextRunState(env, good.runId, "completed", { evidence: [pendingEvidence()] })).toThrow(/verified evidence/);
    nextRunState(env, good.runId, "completed", { evidence: [verified()] });
    expect(findRun(dbOf(env), good.runId)?.status).toBe("completed");
  });

  it("an optional node does not hold up completion but a required one must have completed", async () => {
    const env = await open();
    const run = seedRun(env, { nodeB: { required: false } });
    nextRunState(env, run.runId, "running");
    rawCompleteNode(env, run.nodeA);
    nextRunState(env, run.runId, "completed", { evidence: [verified()] });
    expect(findRun(dbOf(env), run.runId)?.status).toBe("completed");
  });
});

function taskOfNode(env: OrchEnv, nodeId: string): string {
  return (dbOf(env).prepare("SELECT task_id FROM run_nodes WHERE node_id = ?").get(nodeId) as { task_id: string }).task_id;
}

function seedRunIdOf(env: OrchEnv, nodeId: string): string {
  return (dbOf(env).prepare("SELECT run_id FROM run_nodes WHERE node_id = ?").get(nodeId) as { run_id: string }).run_id;
}

function shortestPath<S extends string>(table: Readonly<Record<S, readonly S[]>>, from: S, to: S): S[] {
  if (from === to) return [];
  const queue: S[][] = [[from]];
  const seen = new Set<S>([from]);
  while (queue.length > 0) {
    const path = queue.shift() as S[];
    const last = path[path.length - 1] as S;
    for (const next of table[last]) {
      if (seen.has(next)) continue;
      if (next === ("completed" as S) && to !== next) continue;
      const extended = [...path, next];
      if (next === to) return extended.slice(1);
      seen.add(next);
      queue.push(extended);
    }
  }
  throw new Error(`no path ${from} -> ${to}`);
}
