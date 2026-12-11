import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiResultSchema, retryOutcomeSchema, type ApiResult } from "../../src/shared/contracts/index.js";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";
import { command } from "./helpers/agentsKit.js";
import { journalEvent } from "./helpers/orchestrationKit.js";
import {
  chain,
  controlOf,
  endSession,
  launch,
  manualScheduler,
  nodeState,
  quiesce,
  readRun,
  retryOf,
  rowCount,
  schedulerErrors,
  setupScheduler,
  stopOf,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

const codeOf = (body: ApiResult<unknown>): string => (body.ok ? "ok" : body.error.code);
const startedSessions = () => env.fake.calls.start.length;

async function failedBuild(maxRetriesPerNode: number, options: { concurrencyLimit?: number } = {}) {
  const run = await launch(env, chain(env), { concurrencyLimit: options.concurrencyLimit ?? 1, retryPolicy: { maxRetriesPerNode } });
  const runId = run.run.runId;
  const running = await until(env, runId, (read) => nodeState(read, "build").state === "running", "build runs");
  await endSession(env, nodeState(running, "build").sessionId!, "failed");
  const waiting = await until(env, runId, (read) => nodeState(read, "build").state === "waiting", "the failed attempt leaves the node waiting");
  return { runId, waiting };
}

describe("workflow.node.retry (WO-010)", () => {
  it("never retries by itself: a failed attempt stays failed, whatever the policy allows", async () => {
    env = await setupScheduler();
    const { runId, waiting } = await failedBuild(3);
    expect(nodeState(waiting, "build").attempts.map((attempt) => attempt.state)).toEqual(["failed"]);
    expect(nodeState(waiting, "build")).toMatchObject({ retriesUsed: 0, retryAuthorized: false });
    await quiesce(env);
    await quiesce(env);
    expect(startedSessions()).toBe(1);
    expect((await readRun(env, runId)).nodes.flatMap((node) => node.attempts)).toHaveLength(1);
    expect(rowCount(env, "node_retry_authorizations")).toBe(0);
  });

  it("a confirmed retry within the policy creates a NEW attempt linked to the previous one; the failure stays; the scheduler dispatched it", async () => {
    env = await setupScheduler();
    const { runId, waiting } = await failedBuild(1);
    const first = nodeState(waiting, "build").attempts[0]!;
    const res = await retryOf(env, runId, "build");
    expect(res.status).toBe(200);
    const outcome = apiResultSchema(retryOutcomeSchema).parse(res.body);
    expect(outcome.ok && outcome.data).toMatchObject({ decision: "authorized", previousAttemptId: first.attemptId, retriesUsed: 0, retriesAllowed: 1 });
    const after = await until(env, runId, (read) => nodeState(read, "build").attempts.length === 2 && nodeState(read, "build").state === "running", "the retry runs");
    const attempts = nodeState(after, "build").attempts;
    expect(attempts[0]).toMatchObject({ attemptId: first.attemptId, state: "failed", attemptNumber: 1, retryOfAttemptId: null });
    expect(attempts[1]).toMatchObject({ attemptNumber: 2, retryOfAttemptId: first.attemptId, state: "running" });
    expect(attempts[1]!.sessionId).not.toBe(first.sessionId);
    expect(nodeState(after, "build")).toMatchObject({ retriesUsed: 1, retryAuthorized: false });
    expect(startedSessions()).toBe(2);
    expect(after.activeWork).toHaveLength(1);
  });

  it("beyond the policy it is a typed 409 that writes nothing; a policy of 0 allows none", async () => {
    env = await setupScheduler();
    const { runId } = await failedBuild(1);
    expect((await retryOf(env, runId, "build")).status).toBe(200);
    const second = await until(env, runId, (read) => nodeState(read, "build").attempts.length === 2 && nodeState(read, "build").state === "running", "retry runs");
    await endSession(env, nodeState(second, "build").sessionId!, "failed");
    await until(env, runId, (read) => nodeState(read, "build").state === "waiting" && nodeState(read, "build").attempts[1]?.state === "failed", "second attempt failed");
    const before = { auth: rowCount(env, "node_retry_authorizations"), events: env.h.container.journal.latestSeq() };
    const refused = await retryOf(env, runId, "build");
    expect([refused.status, codeOf(refused.body)]).toEqual([409, "NODE_RETRY_LIMIT_REACHED"]);
    expect({ auth: rowCount(env, "node_retry_authorizations"), events: env.h.container.journal.latestSeq() }).toEqual(before);
    await quiesce(env);
    expect(startedSessions()).toBe(2);
  });

  it("a policy of 0 (the user chose no retry) refuses the first retry", async () => {
    env = await setupScheduler();
    const { runId } = await failedBuild(0);
    const refused = await retryOf(env, runId, "build");
    expect([refused.status, codeOf(refused.body)]).toEqual([409, "NODE_RETRY_LIMIT_REACHED"]);
    expect(refused.body.ok ? "" : refused.body.error.message).toContain("0 retries");
  });

  it("needs confirmed:true, a node of the run, and a node that waits or is blocked after a failed or cancelled attempt", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 3 } });
    const runId = run.run.runId;
    const running = await until(env, runId, (read) => nodeState(read, "build").state === "running", "build runs");
    expect(codeOf((await retryOf(env, runId, "build", { confirmed: false })).body)).toBe("RUN_CONFIRMATION_REQUIRED");
    expect(codeOf((await retryOf(env, runId, "build")).body)).toBe("NODE_RETRY_NOT_AVAILABLE");
    expect(codeOf((await retryOf(env, runId, "review")).body)).toBe("NODE_RETRY_NOT_AVAILABLE");
    const unknownNode = await retryOf(env, runId, "nope");
    expect([unknownNode.status, codeOf(unknownNode.body)]).toEqual([404, "NODE_NOT_FOUND"]);
    const unknownRun = await retryOf(env, randomUUID(), "build");
    expect([unknownRun.status, codeOf(unknownRun.body)]).toEqual([404, "RUN_NOT_FOUND"]);
    await endSession(env, nodeState(running, "build").sessionId!);
    await until(env, runId, (read) => nodeState(read, "build").state === "waiting", "attempt completed, waiting for evidence");
    const completedAttempt = await retryOf(env, runId, "build");
    expect(codeOf(completedAttempt.body)).toBe("NODE_RETRY_NOT_AVAILABLE");
    expect(completedAttempt.body.ok ? "" : completedAttempt.body.error.message).toContain("completed");
    expect(rowCount(env, "node_retry_authorizations")).toBe(0);
  });

  it("is idempotent by commandId, and a second confirmation of the same attempt is refused", async () => {
    env = await setupScheduler();
    const { runId } = await failedBuild(2);
    await controlOf(env, "pause", runId);
    const commandId = randomUUID();
    const first = await retryOf(env, runId, "build", { commandId });
    const replay = await retryOf(env, runId, "build", { commandId });
    expect(replay).toEqual(first);
    expect(rowCount(env, "node_retry_authorizations")).toBe(1);
    const second = await retryOf(env, runId, "build");
    expect([second.status, codeOf(second.body)]).toEqual([409, "NODE_RETRY_NOT_AVAILABLE"]);
    expect(rowCount(env, "node_retry_authorizations")).toBe(1);
  });

  it("while the run is paused the confirmed retry waits (gate closed); resume lets the scheduler dispatch it", async () => {
    env = await setupScheduler();
    const { runId } = await failedBuild(1);
    await controlOf(env, "pause", runId);
    expect((await retryOf(env, runId, "build")).status).toBe(200);
    await quiesce(env);
    const held = await readRun(env, runId);
    expect(nodeState(held, "build")).toMatchObject({ state: "waiting", retryAuthorized: true });
    expect(startedSessions()).toBe(1);
    await controlOf(env, "resume", runId);
    const after = await until(env, runId, (read) => nodeState(read, "build").attempts.length === 2, "dispatched after the resume");
    expect(nodeState(after, "build").retryAuthorized).toBe(false);
    expect(startedSessions()).toBe(2);
  });

  it("the plan-level recheck still applies: an agent disabled since is not dispatched; once active again the retry goes on", async () => {
    env = await setupScheduler();
    const { runId } = await failedBuild(1);
    env.h.container.db.prepare("UPDATE agents SET lifecycle = 'disabled' WHERE agent_id = ?").run(env.agentA);
    expect((await retryOf(env, runId, "build")).status).toBe(200);
    await quiesce(env);
    const held = await readRun(env, runId);
    expect(nodeState(held, "build")).toMatchObject({ state: "waiting", retryAuthorized: true });
    expect(nodeState(held, "build").attempts).toHaveLength(1);
    expect(startedSessions()).toBe(1);
    env.h.container.db.prepare("UPDATE agents SET lifecycle = 'active' WHERE agent_id = ?").run(env.agentA);
    env.h.container.bus.publish({ seq: 0, eventId: randomUUID(), entityType: "agent", entityId: env.agentA, eventType: "AgentEnabled", occurredAt: new Date().toISOString(), source: "agents", correlationId: randomUUID(), payload: {} });
    const after = await until(env, runId, (read) => nodeState(read, "build").attempts.length === 2, "dispatched once the agent is active");
    expect(nodeState(after, "build").state).toBe("running");
  });

  it("a stopped-by-the-user attempt (cancelled) can be retried; the retry does not complete the chain by itself, and the next node follows the evidence", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 1 } });
    const runId = run.run.runId;
    const running = await until(env, runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const stop = await command(env.h, env.auth, "session.stop", { sessionId: nodeState(running, "build").sessionId });
    expect(stop.status).toBe(200);
    const waiting = await until(env, runId, (read) => nodeState(read, "build").state === "waiting", "waiting after the user's stop");
    expect(nodeState(waiting, "build").attempts[0]?.state).toBe("cancelled");
    expect((await retryOf(env, runId, "build")).status).toBe(200);
    const retried = await until(env, runId, (read) => nodeState(read, "build").attempts.length === 2 && nodeState(read, "build").state === "running", "retry runs");
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(retried, "build").sessionId!);
    const done = await until(env, runId, (read) => nodeState(read, "build").state === "completed", "build completes on evidence");
    expect(nodeState(done, "build").attempts.map((attempt) => attempt.state)).toEqual(["cancelled", "completed"]);
    await until(env, runId, (read) => nodeState(read, "review").state === "running", "review follows");
  });

  it("a dependent blocked by the failed attempt follows once the retry completes", async () => {
    env = await setupScheduler();
    const { runId, waiting } = await failedBuild(1);
    expect(nodeState(waiting, "review").state).toBe("blocked");
    expect((await retryOf(env, runId, "build")).status).toBe(200);
    const retried = await until(env, runId, (read) => nodeState(read, "build").attempts.length === 2 && nodeState(read, "build").state === "running", "retry runs");
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(retried, "build").sessionId!);
    await until(env, runId, (read) => nodeState(read, "review").state === "running", "review is dispatched after build completed");
  });

  it("is refused while a stop of the run is acting", async () => {
    env = await setupScheduler();
    const { runId } = await failedBuild(2, { concurrencyLimit: 2 });
    env.fake.stopMode = "unknown";
    await stopOf(env, runId);
    const res = await retryOf(env, runId, "build");
    expect([res.status, codeOf(res.body)]).toEqual([409, "NODE_RETRY_NOT_AVAILABLE"]);
  });
});

describe("the database holds the retry rules", () => {
  async function failedAttempt() {
    env = await setupScheduler();
    const { runId, waiting } = await failedBuild(1);
    const node = nodeState(waiting, "build");
    return { runId, nodeId: node.nodeId, attemptId: node.attempts[0]!.attemptId };
  }
  const authorize = (runId: string, nodeId: string, attemptId: string) =>
    env.h.container.db
      .prepare(
        `INSERT INTO node_retry_authorizations (retry_id, run_id, node_id, previous_attempt_id, requested_by, event_id, correlation_id, requested_at)
         VALUES (?, ?, ?, ?, 'user', ?, 'c', '2026-01-01T00:00:00.000Z')`,
      )
      .run(randomUUID(), runId, nodeId, attemptId, journalEvent(env));

  it("an attempt that links to a previous one exists only after the user's confirmed retry", async () => {
    const { nodeId, attemptId } = await failedAttempt();
    const db = env.h.container.db;
    const session = db.prepare("SELECT session_id FROM node_attempts WHERE attempt_id = ?").get(attemptId) as { session_id: string };
    expect(() =>
      db
        .prepare("INSERT INTO node_attempts (attempt_id, node_id, attempt_number, retry_of_attempt_id, session_id, created_at) VALUES (?, ?, 2, ?, ?, '2026-01-01T00:00:00.000Z')")
        .run(randomUUID(), nodeId, attemptId, session.session_id),
    ).toThrow(/only after the user confirmed that retry|UNIQUE/);
  });

  it("an authorization is for the latest attempt of a node, once, while the policy has room and the run lives", async () => {
    const { runId, nodeId, attemptId } = await failedAttempt();
    expect(() => authorize(runId, nodeId, randomUUID())).toThrow(/confirmed once/);
    expect(() => authorize(runId, nodeId, attemptId)).not.toThrow();
    expect(() => authorize(runId, nodeId, attemptId)).toThrow(/UNIQUE|confirmed once/);
    const db = env.h.container.db;
    expect(() => db.prepare("UPDATE node_retry_authorizations SET reason = 'x'").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM node_retry_authorizations").run()).toThrow(/append-only/);
  });

  it("no authorization beyond max_retries_per_node (the run's confirmed policy)", async () => {
    env = await setupScheduler();
    const { runId, waiting } = await failedBuild(0);
    const node = nodeState(waiting, "build");
    expect(() => authorize(runId, node.nodeId, node.attempts[0]!.attemptId)).toThrow(/within its retry policy/);
  });

  it("no authorization for an attempt that is not failed or cancelled", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 2 } });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const node = nodeState(running, "build");
    expect(() => authorize(run.run.runId, node.nodeId, node.attempts[0]!.attemptId)).toThrow(/confirmed once/);
  });
});

describe("a retry and the rest of the run's controls", () => {
  it("is refused while a stop of the run has no verdict: the run is being stopped, nothing is authorized", async () => {
    const observeGate: GateObserver = (db, runId) => (db.prepare("SELECT 1 FROM run_controls WHERE operation = 'stop'").get() === undefined ? readGateObservation(db, runId) : "unknown");
    env = await setupScheduler({ orchestration: { observeGate } });
    const { runId } = await failedBuild(2);
    const stop = await stopOf(env, runId);
    expect(stop.status).toBe(200);
    const refused = await retryOf(env, runId, "build");
    expect([refused.status, codeOf(refused.body)]).toEqual([409, "NODE_RETRY_NOT_AVAILABLE"]);
    expect(refused.body.ok ? "" : refused.body.error.message).toContain("stopped");
    expect(rowCount(env, "node_retry_authorizations")).toBe(0);
  });

  it("a retry the dispatch refuses leaves the node waiting: no error, no blocked state, no second attempt, the authorization stays", async () => {
    env = await setupScheduler({ orchestration: { scheduler: false } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1, retryPolicy: { maxRetriesPerNode: 2 } });
    const runId = run.run.runId;
    const first = manualScheduler(env);
    first.pass();
    const sessionId = nodeState(await readRun(env, runId), "build").sessionId!;
    await vi.waitFor(() => expect(env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId)).toEqual({ lifecycle: "running" }), { timeout: 15_000, interval: 10 });
    first.pass();
    const started = await readRun(env, runId);
    expect(nodeState(started, "build")).toMatchObject({ state: "running" });
    await endSession(env, nodeState(started, "build").sessionId!, "failed");
    first.pass();
    expect(nodeState(await readRun(env, runId), "build").state).toBe("waiting");
    expect((await retryOf(env, runId, "build")).status).toBe(200);
    const refusing = manualScheduler(env, { dispatch: { startForRun: () => ({ kind: "refused", code: "TEST_REFUSED" }) } });
    refusing.pass();
    refusing.pass();
    expect(schedulerErrors(refusing)).toEqual([]);
    const read = await readRun(env, runId);
    expect(nodeState(read, "build")).toMatchObject({ state: "waiting", retryAuthorized: true });
    expect(nodeState(read, "build").attempts).toHaveLength(1);
    expect(rowCount(env, "node_retry_authorizations")).toBe(1);
  });
});
