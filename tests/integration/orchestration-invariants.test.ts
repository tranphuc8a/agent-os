import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { verifyCompletion, verifyNodeCompletion, type VerifiedCompletion } from "../../src/server/domain/orchestration/stateMachine.js";
import {
  appendNodeTransition,
  appendRunTransition,
  findActiveRunOfTask,
  findRun,
  listActiveRunIds,
  listRunNodes,
  TransitionRejectedError,
} from "../../src/server/infrastructure/sqlite/orchestrationRepository.js";
import {
  STAMP,
  journalEvent,
  nextNodeState,
  nextRunState,
  pendingEvidence,
  endAttempt,
  rawCompleteNode,
  rawHistoryRow,
  rawPauseRun,
  rawRunNode,
  rawVerifyCriteria,
  seedAttempt,
  seedRun,
  setupOrchestration,
  snapshotContent,
  startRun,
  verified,
  type OrchEnv,
} from "./helpers/orchestrationKit.js";
import { createTask } from "./helpers/tasksKit.js";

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

describe("run_nodes are written once, when the run is created", () => {
  it("refuses a node after the run has a state, a terminal run included", async () => {
    const env = await open();
    const run = await startRun(env);
    const taskId = (await createTask(env.h, env.auth, env.projectId, { ownerAgentId: env.agentA })).task.taskId;
    const insert = () =>
      dbOf(env)
        .prepare(
          `INSERT INTO run_nodes (node_id, run_id, node_key, position, title, task_id, agent_id, agent_snapshot_id, agent_role, required)
           VALUES (?, ?, 'late', 99, 'late', ?, ?, ?, 'owner', 1)`,
        )
        .run(randomUUID(), run.run.runId, taskId, env.agentA, env.snapshotA);
    expect(insert).toThrow(/before its first state/);
    nextRunState(env, run.run.runId, "cancelled", { source: "user" });
    expect(insert).toThrow(/before its first state/);
    expect(listRunNodes(dbOf(env), run.run.runId)).toHaveLength(2);
  });
});

describe("a node of an ended run", () => {
  it("can still be cancelled or failed but never moves on or completes", async () => {
    const env = await open();
    const run = await startRun(env);
    const [first, second] = run.nodes.map((node) => node.nodeId);
    nextRunState(env, run.run.runId, "running");
    const attempts = [first, second].map((node) => rawRunNode(env, node!));
    endAttempt(env, attempts[0]!.attemptId);
    endAttempt(env, attempts[1]!.attemptId, "cancelled");
    rawVerifyCriteria(env, run.nodes[0]!.taskId);
    nextRunState(env, run.run.runId, "cancelled", { source: "user" });
    expect(() => nextNodeState(env, first!, "completed", { evidence: [verified()] })).toThrow(/ended run can only be cancelled or failed/);
    expect(() => nextNodeState(env, first!, "waiting")).toThrow(/ended run can only be cancelled or failed/);
    expect(() => nextNodeState(env, first!, "paused")).toThrow(/ended run can only be cancelled or failed/);
    nextNodeState(env, first!, "cancelled");
    nextNodeState(env, second!, "failed");
    expect(listRunNodes(dbOf(env), run.run.runId).map((node) => node.state)).toEqual(["cancelled", "failed"]);
  });
});

describe("a state change names a real event and well-formed evidence", () => {
  it("refuses an event id that is not in the journal and evidence items that are not references", async () => {
    const env = await open();
    const run = await startRun(env);
    const raw = (over: { evidence?: unknown; eventId?: string }) =>
      rawHistoryRow(env, "run", run.run.runId, { to: "running", ...over });
    expect(() => raw({ eventId: "no-such-event" })).toThrow(/names an event of the journal/);
    for (const evidence of [
      [1],
      ["text"],
      [null],
      [[]],
      [{}],
      [{ source: "s", occurredAt: STAMP }],
      [{ source: "s", occurredAt: STAMP, status: "bogus" }],
      [{ source: "", occurredAt: STAMP, status: "verified" }],
      [{ source: 7, occurredAt: STAMP, status: "verified" }],
      [{ source: "s", occurredAt: 5, status: "verified" }],
      [pendingEvidence(), 2],
    ]) {
      expect(() => raw({ evidence }), JSON.stringify(evidence)).toThrow(/well-formed evidence|CHECK/);
    }
    expect(() => raw({ evidence: [pendingEvidence()] })).not.toThrow();
    expect(findRun(dbOf(env), run.run.runId)?.status).toBe("running");
  });

  it("applies the same rules to a node", async () => {
    const env = await open();
    const run = await startRun(env);
    const node = run.nodes[0]!.nodeId;
    seedAttempt(env, node);
    expect(() => rawHistoryRow(env, "node", node, { to: "queued", eventId: "no-such-event" })).toThrow(/names an event of the journal/);
    expect(() => rawHistoryRow(env, "node", node, { to: "queued", evidence: [1] })).toThrow(/well-formed evidence/);
    expect(() => rawHistoryRow(env, "node", node, { to: "queued", evidence: [{ source: "s", occurredAt: STAMP, status: "x" }] })).toThrow(/well-formed evidence/);
    expect(() => rawHistoryRow(env, "node", node, { to: "queued" })).not.toThrow();
  });
});

describe("a run states what its snapshot states", () => {
  it("refuses a goal, concurrency, retry, time limit, confirmation time or plan hash that differs from the snapshot", async () => {
    const env = await open();
    const base = { goal: "Goal", concurrencyLimit: 2, maxRetriesPerNode: 1, timeLimitMs: null, confirmedAt: STAMP, planHash: "a".repeat(64) };
    const differing: Record<string, Record<string, unknown>> = {
      goal: { goal: "Another goal" },
      concurrency: { concurrencyLimit: 3 },
      retries: { maxRetriesPerNode: 2 },
      timeLimit: { timeLimitMs: 90_000 },
      confirmedAt: { confirmedAt: "2026-12-06T10:00:00.000Z" },
    };
    for (const [name, over] of Object.entries(differing)) {
      const content = snapshotContent({ ...base, ...(over as Partial<typeof base>) });
      expect(() => seedRun(env, { snapshot: { contentJson: content } }), name).toThrow(/goal, limits and confirmation of its snapshot/);
    }
    const planHashOnly = JSON.parse(snapshotContent(base)) as { confirmation: { planHash: string } };
    planHashOnly.confirmation.planHash = "b".repeat(64);
    expect(() => seedRun(env, { snapshot: { contentJson: JSON.stringify(planHashOnly) } })).toThrow(/goal, limits and confirmation of its snapshot/);
    expect(() => seedRun(env, { snapshot: { contentJson: JSON.stringify({}) } })).toThrow(/goal, limits and confirmation of its snapshot/);
    expect(() => seedRun(env, { run: { timeLimitMs: 90_000 } })).not.toThrow();
  });

  it("a started run's columns equal its stored snapshot, and a null time limit stays null on both sides", async () => {
    const env = await open();
    const run = await startRun(env);
    const row = dbOf(env)
      .prepare(
        `SELECT r.goal = json_extract(s.content_json, '$.runGoal') AS goal,
                r.concurrency_limit = json_extract(s.content_json, '$.policy.concurrencyLimit') AS concurrency,
                r.time_limit_ms IS json_extract(s.content_json, '$.policy.timeLimitMs') AS limit_ok
           FROM runs r JOIN run_snapshots s ON s.snapshot_id = r.snapshot_id WHERE r.run_id = ?`,
      )
      .get(run.run.runId);
    expect(row).toEqual({ goal: 1, concurrency: 1, limit_ok: 1 });
  });
});

describe("a task is held by at most one run that has not ended", () => {
  it("claims the tasks of a started run, refuses a second holder and releases them when the run ends", async () => {
    const env = await open();
    expect(listActiveRunIds(dbOf(env))).toEqual([]);
    const run = await startRun(env);
    expect(findActiveRunOfTask(dbOf(env), env.taskA)).toBe(run.run.runId);
    expect(findActiveRunOfTask(dbOf(env), env.taskB)).toBe(run.run.runId);
    expect(listActiveRunIds(dbOf(env))).toEqual([run.run.runId]);
    expect(() => seedRun(env, { freshTasks: false })).toThrow(/UNIQUE constraint failed: active_run_tasks.task_id/);
    expect(listActiveRunIds(dbOf(env))).toEqual([run.run.runId]);
    nextRunState(env, run.run.runId, "cancelled", { source: "user" });
    expect(findActiveRunOfTask(dbOf(env), env.taskA)).toBeUndefined();
    expect(listActiveRunIds(dbOf(env))).toEqual([]);
    expect(() => seedRun(env, { freshTasks: false })).not.toThrow();
  });

  it("releases on every way a run ends and keeps the claim through every state that has not ended", async () => {
    const env = await open();
    for (const state of ["running", "waiting", "paused", "blocked", "awaiting_approval"] as const) {
      const seeded = seedRun(env);
      nextRunState(env, seeded.runId, "running");
      if (state === "paused") rawPauseRun(env, seeded.runId);
      else if (state !== "running") nextRunState(env, seeded.runId, state);
      expect(listActiveRunIds(dbOf(env)), state).toContain(seeded.runId);
    }
    for (const terminal of ["failed", "cancelled"] as const) {
      const seeded = seedRun(env);
      nextRunState(env, seeded.runId, terminal);
      expect(listActiveRunIds(dbOf(env)), terminal).not.toContain(seeded.runId);
    }
    const done = seedRun(env, { nodeB: { required: false } });
    nextRunState(env, done.runId, "running");
    rawCompleteNode(env, done.nodeA);
    nextRunState(env, done.runId, "completed", { evidence: [verified()] });
    expect(listActiveRunIds(dbOf(env))).not.toContain(done.runId);
  });

  it("cannot be edited by hand: no update, no delete of a live claim, no claim for a task the run does not have", async () => {
    const env = await open();
    const run = await startRun(env);
    const db = dbOf(env);
    expect(() => db.prepare("UPDATE active_run_tasks SET run_id = ?").run(run.run.runId)).toThrow(/cannot be updated/);
    expect(() => db.prepare("DELETE FROM active_run_tasks WHERE task_id = ?").run(env.taskA)).toThrow(/released only when its run has ended/);
    const other = seedRun(env, { withNodes: false });
    expect(() => db.prepare("INSERT INTO active_run_tasks (task_id, run_id) VALUES (?, ?)").run(env.taskOther, other.runId)).toThrow(/claimed only by a node/);
    nextRunState(env, other.runId, "cancelled", { source: "user" });
    expect(() => db.prepare("INSERT INTO active_run_tasks (task_id, run_id) VALUES (?, ?)").run(env.taskOther, other.runId)).toThrow(/claimed only by a node/);
    expect(listActiveRunIds(db)).toEqual([run.run.runId]);
  });

  it("answers from the claim table, not by scanning the state history", async () => {
    const env = await open();
    const plan = dbOf(env).prepare("EXPLAIN QUERY PLAN SELECT run_id FROM active_run_tasks WHERE task_id = ?").all(env.taskA) as { detail: string }[];
    expect(plan.map((row) => row.detail).join(" ")).toMatch(/USING (COVERING )?INDEX|PRIMARY KEY|autoindex/i);
    expect(plan.map((row) => row.detail).join(" ")).not.toMatch(/run_state_history/);
  });
});

describe("appendRunTransition and appendNodeTransition apply the state machine before writing", () => {
  const evidence = () => [verified()];
  const step = (env: OrchEnv, to: "running" | "cancelled" | "paused" | "completed", completion?: VerifiedCompletion, ev = evidence()) => {
    const runId = lastRunId(env);
    return () =>
      appendRunTransition(dbOf(env), runId, { to, source: "scheduler", evidence: ev, eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP }, completion);
  };
  const lastRunId = (env: OrchEnv) => (dbOf(env).prepare("SELECT run_id FROM runs ORDER BY seq DESC LIMIT 1").get() as { run_id: string }).run_id;

  it("derives step and from, and refuses a move the table does not allow, a move without evidence and any move out of a terminal state", async () => {
    const env = await open();
    await startRun(env);
    expect(step(env, "paused")).toThrow(TransitionRejectedError);
    expect(step(env, "paused")).toThrow(/queued -> paused/);
    expect(step(env, "running", undefined, [])).toThrow(/needs evidence/);
    step(env, "running")();
    step(env, "cancelled")();
    expect(step(env, "running")).toThrow(/cancelled run never changes state/);
    const runId = lastRunId(env);
    expect(dbOf(env).prepare("SELECT step, from_state, to_state FROM run_state_history WHERE run_id = ? ORDER BY step").all(runId)).toEqual([
      { step: 1, from_state: null, to_state: "queued" },
      { step: 2, from_state: "queued", to_state: "running" },
      { step: 3, from_state: "running", to_state: "cancelled" },
    ]);
  });

  it("completes a run only with a proof of verified completion that names exactly its required nodes", async () => {
    const env = await open();
    const run = await startRun(env);
    step(env, "running")();
    expect(step(env, "completed")).toThrow(/needs verified completion/);
    const nodeFacts = (keys: string[]) => keys.map((key) => ({ key, required: true, state: "completed" as const, evidence: [verified()], acceptanceVerified: true }));
    const wrong = verifyCompletion(nodeFacts(["build"]));
    if (!wrong.ok) throw new Error("fixture");
    expect(step(env, "completed", wrong.proof)).toThrow(/does not name exactly the required nodes/);
    const right = verifyCompletion(nodeFacts(["build", "review"]));
    if (!right.ok) throw new Error("fixture");
    expect(step(env, "completed", right.proof)).toThrow(/every required node completed/);
    for (const node of run.nodes) {
      const { attemptId } = seedAttempt(env, node.nodeId);
      for (const to of ["queued", "running"] as const) {
        appendNodeTransition(dbOf(env), node.nodeId, { to, source: "scheduler", evidence: [verified()], eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
      }
      endAttempt(env, attemptId);
      rawVerifyCriteria(env, node.taskId);
      const proof = verifyNodeCompletion({ attemptState: "completed", acceptanceVerified: true, acceptanceEvidence: [verified()] });
      if (!proof.ok) throw new Error("fixture");
      const complete = (evidence: ReturnType<typeof verified>[], completion?: typeof proof.proof) => () =>
        appendNodeTransition(dbOf(env), node.nodeId, { to: "completed", source: "runtime", evidence, eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP }, completion);
      expect(complete([pendingEvidence()], proof.proof)).toThrow(/completed needs verified evidence/);
      expect(complete([verified()])).toThrow(/needs verified completion of the node/);
      complete([verified()], proof.proof)();
    }
    step(env, "completed", right.proof)();
    expect(findRun(dbOf(env), run.run.runId)?.status).toBe("completed");
    expect(listActiveRunIds(dbOf(env))).toEqual([]);
  });

  it("refuses a node move the machine does not allow, with no evidence or out of a terminal state", async () => {
    const env = await open();
    const run = await startRun(env);
    const node = run.nodes[0]!.nodeId;
    const move = (to: "queued" | "running" | "cancelled", ev = evidence()) => () =>
      appendNodeTransition(dbOf(env), node, { to, source: "scheduler", evidence: ev, eventId: journalEvent(env), correlationId: randomUUID(), occurredAt: STAMP });
    expect(move("running")).toThrow(/pending -> running/);
    expect(move("queued", [])).toThrow(/needs evidence/);
    move("cancelled")();
    expect(move("queued")).toThrow(/cancelled node never changes state/);
  });
});
