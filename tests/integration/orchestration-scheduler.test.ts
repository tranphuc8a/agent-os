import { afterEach, describe, expect, it } from "vitest";
import { command } from "./helpers/agentsKit.js";
import {
  chain,
  controlOf,
  claimedSlots,
  endSession,
  launch,
  liveSessionCount,
  nodeOf,
  nodeState,
  quiesce,
  readRun,
  rowCount,
  schedulerOf,
  sessionIdsOf,
  setupScheduler,
  trackPeak,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;

afterEach(async () => {
  await env.cleanup();
});

describe("a queued run runs through MOD-05 with the fake runtime", () => {
  it("dispatches the first node: run queued -> running, one attempt, one session carrying the run and the snapshot agent", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect(run.run.status).toBe("queued");
    const seen = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    expect(seen.run.status).toBe("running");
    expect(nodeState(seen, "review").state).toBe("pending");
    expect(nodeState(seen, "review").waitingOn).toEqual([nodeState(seen, "build").nodeId]);
    expect(nodeState(seen, "build").waitingOn).toEqual([]);
    const build = nodeState(seen, "build");
    expect(build.attempts).toHaveLength(1);
    expect(build.attempts[0]).toMatchObject({ attemptNumber: 1, state: "running", sessionId: build.sessionId });
    expect(seen.activeWork.map((work) => work.nodeKey)).toEqual(["build"]);
    const session = env.h.container.db
      .prepare("SELECT run_id, task_id, agent_snapshot_id, lifecycle FROM sessions WHERE session_id = ?")
      .get(build.sessionId) as { run_id: string; task_id: string; agent_snapshot_id: string; lifecycle: string };
    expect(session).toMatchObject({ run_id: run.run.runId, task_id: env.taskA, agent_snapshot_id: build.agentSnapshotId, lifecycle: "running" });
    expect(env.fake.requestOf(build.sessionId!).agent?.snapshotId).toBe(build.agentSnapshotId);
    expect(liveSessionCount(env)).toBe(1);
  });

  it("walks a chain to the end only through evidence: stopped session + verified criteria -> completed, then the run", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(first, "build").sessionId!);
    const second = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "completed" && nodeState(read, "review").state === "running", "review runs");
    expect(nodeState(second, "build").attempts[0]?.state).toBe("completed");
    await verifyTaskCriteria(env, env.taskB);
    await endSession(env, nodeState(second, "review").sessionId!);
    const done = await until(env, run.run.runId, (read) => read.run.status === "completed", "run completes");
    expect(done.nodes.map((node) => node.state)).toEqual(["completed", "completed"]);
    expect(done.nodes.flatMap((node) => node.waitingOn)).toEqual([]);
    expect(done.history.at(-1)?.cause).toEqual({ kind: "completed_required_nodes" });
    expect(done.activeWork).toEqual([]);
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(2);
    for (const operation of ["pause", "resume"] as const) {
      const late = await controlOf(env, operation, run.run.runId);
      expect(late.status, operation).toBe(409);
    }
  });

  it("a normal end without acceptance evidence leaves the node waiting, and the evidence arriving later completes it", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    await endSession(env, nodeState(first, "build").sessionId!);
    const waiting = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "waiting", "build waits");
    expect(nodeState(waiting, "build").cause).toMatchObject({ kind: "awaiting_acceptance_evidence" });
    expect(nodeState(waiting, "build").attempts[0]?.state).toBe("completed");
    expect(nodeState(waiting, "review").state).toBe("pending");
    expect(waiting.run.status).toBe("waiting");
    expect(waiting.history.at(-1)?.cause).toEqual({ kind: "no_progress_possible" });
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(1);
    await verifyTaskCriteria(env, env.taskA);
    const moved = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "completed" && nodeState(read, "review").state === "running", "evidence completes it");
    expect(moved.run.status).toBe("running");
  });

  it("a failed session fails the attempt and parks the node in waiting: no retry, never a terminal failed node", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, nodeState(first, "build").sessionId!, "failed");
    const parked = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "waiting", "build waits");
    const build = nodeState(parked, "build");
    expect(build.attempts).toHaveLength(1);
    expect(build.attempts[0]?.state).toBe("failed");
    expect(build.cause).toMatchObject({ kind: "attempt_failed", attemptNumber: 1 });
    expect(nodeState(parked, "review")).toMatchObject({ state: "blocked", cause: { kind: "prerequisite_failed", nodeKey: "build" } });
    expect(parked.nodes.every((node) => node.state !== "failed")).toBe(true);
    await quiesce(env);
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(1);
    expect(claimedSlots(env)).toEqual([]);
  });
});

describe("a session the user stopped", () => {
  it("cancels the attempt and parks the node in waiting(session_stopped_by_user): it is not a completion, even with the criteria verified, and nothing restarts it", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(first, "build").sessionId!;
    await verifyTaskCriteria(env, env.taskA);
    const stop = await command(env.h, env.auth, "session.stop", { sessionId });
    expect(stop.status).toBe(200);
    const parked = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "waiting", "build waits");
    const build = nodeState(parked, "build");
    expect(build.cause).toEqual({ kind: "session_stopped_by_user", attemptNumber: 1, code: "user_stop" });
    expect(build.attempts.map((attempt) => attempt.state)).toEqual(["cancelled"]);
    expect(nodeState(parked, "review")).toMatchObject({ state: "blocked", cause: { kind: "prerequisite_cancelled", nodeKey: "build" } });
    expect(parked.run.status).toBe("waiting");
    expect(parked.nodes.some((node) => node.state === "completed")).toBe(false);
    const history = env.h.container.db
      .prepare("SELECT reason_code FROM session_state_history WHERE session_id = ? AND to_lifecycle = 'stopped'")
      .all(sessionId);
    expect(history).toEqual([{ reason_code: "user_stop" }]);
    await quiesce(env);
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(1);
    expect(claimedSlots(env)).toEqual([]);
    expect((await command(env.h, env.auth, "workflow.run.cancel", { runId: run.run.runId })).status).toBe(200);
  });

  it("a session that the runtime ended by itself keeps no stop reason: with the criteria verified it still completes the node", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(first, "build").sessionId!;
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, sessionId);
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "completed", "build completes");
    const reasons = env.h.container.db.prepare("SELECT reason_code FROM session_state_history WHERE session_id = ? AND to_lifecycle = 'stopped'").all(sessionId);
    expect(reasons).toEqual([{ reason_code: null }]);
  });
});

describe("the confirmed concurrency limit is never exceeded", () => {
  const fan = (e: SchedulerEnv, offset = 0) => ({
    nodes: [
      nodeOf("one", e.extraTasks[offset]!, e.agentA),
      nodeOf("two", e.extraTasks[offset + 1]!, e.agentA),
      nodeOf("three", e.extraTasks[offset + 2]!, e.agentA),
    ],
    edges: [],
  });
  const slots = (runId: string): number => claimedSlots(env).find((slot) => slot.runId === runId)?.n ?? 0;

  it("limit 1: three independent nodes run one after another, never two at once", async () => {
    env = await setupScheduler({ extraTasks: 3 });
    const tracker = trackPeak(env);
    const run = await launch(env, fan(env), { concurrencyLimit: 1 });
    let peak = 0;
    for (const key of ["one", "two", "three"]) {
      const current = await until(env, run.run.runId, (read) => nodeState(read, key).state === "running", `${key} runs`);
      peak = Math.max(peak, current.activeWork.length, slots(run.run.runId));
      expect(current.nodes.filter((node) => node.state === "running")).toHaveLength(1);
      await verifyTaskCriteria(env, nodeState(current, key).taskId);
      await endSession(env, nodeState(current, key).sessionId!);
    }
    await until(env, run.run.runId, (read) => read.run.status === "completed", "run completes");
    tracker.stop();
    expect(peak).toBe(1);
    expect(tracker.peak()).toBe(1);
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(3);
  });

  it("limit 2: two nodes run together and the third waits for a free slot", async () => {
    env = await setupScheduler({ extraTasks: 3 });
    const tracker = trackPeak(env);
    const run = await launch(env, fan(env), { concurrencyLimit: 2 });
    const both = await until(env, run.run.runId, (read) => read.activeWork.length === 2, "two active");
    expect(both.nodes.map((node) => node.state)).toEqual(["running", "running", "pending"]);
    await quiesce(env);
    expect(liveSessionCount(env)).toBe(2);
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(2);
    await verifyTaskCriteria(env, nodeState(both, "one").taskId);
    await endSession(env, nodeState(both, "one").sessionId!);
    const third = await until(env, run.run.runId, (read) => nodeState(read, "three").state === "running", "three takes the slot");
    expect(third.activeWork).toHaveLength(2);
    expect(slots(run.run.runId)).toBe(2);
    tracker.stop();
    expect(tracker.peak()).toBe(2);
  });

  it("many runs, forced wake-ups and Promise.all: the active attempts of a run never pass its limit", async () => {
    env = await setupScheduler({ extraTasks: 9 });
    const tracker = trackPeak(env);
    const runs = [];
    for (let index = 0; index < 3; index += 1) runs.push(await launch(env, fan(env, index * 3), { concurrencyLimit: 1 }));
    await Promise.all(Array.from({ length: 20 }, () => Promise.resolve(schedulerOf(env).wake())));
    await Promise.all(Array.from({ length: 5 }, () => Promise.resolve(schedulerOf(env).pass())));
    await quiesce(env);
    const peaks = claimedSlots(env);
    expect(peaks).toHaveLength(3);
    for (const peak of peaks) expect(peak.n).toBeLessThanOrEqual(1);
    expect(rowCount(env, "node_attempts")).toBe(3);
    expect(liveSessionCount(env)).toBe(3);
    for (const run of runs) expect((await readRun(env, run.run.runId)).activeWork).toHaveLength(1);
    tracker.stop();
    expect(tracker.peak()).toBe(1);
  });
});

describe("a failed, blocked or cancelled prerequisite blocks the dependant with its cause", () => {
  it("a node whose prerequisite failed is blocked and nothing else starts", async () => {
    env = await setupScheduler({ extraTasks: 1 });
    const shape = {
      nodes: [nodeOf("a", env.taskA, env.agentA), nodeOf("b", env.taskB, env.agentB), nodeOf("c", env.extraTasks[0]!, env.agentA)],
      edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }],
    };
    const run = await launch(env, shape, { concurrencyLimit: 2 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "a").state === "running", "a runs");
    await endSession(env, nodeState(first, "a").sessionId!, "failed");
    const blocked = await until(env, run.run.runId, (read) => nodeState(read, "b").state === "blocked", "b blocked");
    expect(nodeState(blocked, "b").cause).toMatchObject({ kind: "prerequisite_failed", nodeKey: "a" });
    const transitive = await until(env, run.run.runId, (read) => nodeState(read, "c").state === "blocked", "c blocked");
    expect(nodeState(transitive, "c").cause).toMatchObject({ kind: "prerequisite_blocked", nodeKey: "b" });
    expect(sessionIdsOf(env, run.run.runId)).toHaveLength(1);
  });
});
