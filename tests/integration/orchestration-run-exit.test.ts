import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult } from "../../src/shared/contracts/index.js";
import { checkRunCancel } from "../../src/server/domain/orchestration/stateMachine.js";
import { RUN_STATES } from "../../src/shared/contracts/index.js";
import { command } from "./helpers/agentsKit.js";
import { nextRunState } from "./helpers/orchestrationKit.js";
import {
  chain,
  endSession,
  launch,
  liveSessionCount,
  manualScheduler,
  nodeState,
  quiesce,
  readRun,
  rowCount,
  schedulerErrors,
  setupScheduler,
  until,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";
import { setStatus } from "./helpers/tasksKit.js";

let env: SchedulerEnv;
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

const cancel = (runId: string) => command(env.h, env.auth, "workflow.run.cancel", { runId });
const codeOf = (body: ApiResult<unknown>) => (body.ok ? "ok" : body.error.code);
const activeTasks = () => rowCount(env, "active_run_tasks");

describe("the way out of a run that has not ended: cancel, with no live attempt", () => {
  it("a run whose first dispatch was refused stays queued (never waiting) and can be cancelled; its task is released", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    env.h.container.db.prepare("UPDATE agents SET lifecycle = 'disabled' WHERE agent_id = ?").run(env.agentA);
    const scheduler = manualScheduler(env);
    for (let pass = 0; pass < 3; pass += 1) scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    const stuck = await readRun(env, run.run.runId);
    expect(stuck.run.status).toBe("queued");
    expect(nodeState(stuck, "build")).toMatchObject({ state: "blocked", cause: { kind: "dispatch_refused", code: "AGENT_NOT_ACTIVE" } });
    expect(nodeState(stuck, "review").state).toBe("blocked");
    expect(activeTasks()).toBe(2);

    const res = await cancel(run.run.runId);
    expect(res.status).toBe(200);
    const done = await readRun(env, run.run.runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.nodes.map((node) => node.state)).toEqual(["cancelled", "cancelled"]);
    expect(activeTasks()).toBe(0);
    expect(rowCount(env, "sessions")).toBe(0);

    env.h.container.db.prepare("UPDATE agents SET lifecycle = 'active' WHERE agent_id = ?").run(env.agentA);
    const again = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect(again.run.status).toBe("queued");
  });

  it("a task cancelled after the confirmation does not trap the run: it can still be cancelled and the task is released", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect((await setStatus(env.h, env.auth, env.taskA, "cancelled")).status).toBe(200);
    const scheduler = manualScheduler(env);
    for (let pass = 0; pass < 3; pass += 1) scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    const read = await readRun(env, run.run.runId);
    expect(["queued", "waiting"]).toContain(read.run.status);
    expect((await cancel(run.run.runId)).status).toBe(200);
    expect((await readRun(env, run.run.runId)).run.status).toBe("cancelled");
    expect(activeTasks()).toBe(0);
  });

  it("with a live attempt the cancel is a typed 409 that writes nothing and leaves the session alone; once the attempt ended it works", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(running, "build").sessionId!;
    const before = {
      state: rowCount(env, "run_state_history"),
      nodes: rowCount(env, "run_node_state_history"),
      events: env.h.container.journal.latestSeq(),
      slots: rowCount(env, "active_run_attempts"),
    };
    const refused = await cancel(run.run.runId);
    expect([refused.status, codeOf(refused.body)]).toEqual([409, "RUN_HAS_ACTIVE_ATTEMPT"]);
    expect(refused.body.ok ? "" : refused.body.error.message).toContain("live attempt");
    expect({
      state: rowCount(env, "run_state_history"),
      nodes: rowCount(env, "run_node_state_history"),
      events: env.h.container.journal.latestSeq(),
      slots: rowCount(env, "active_run_attempts"),
    }).toEqual(before);
    expect(liveSessionCount(env)).toBe(1);

    await endSession(env, sessionId);
    const waiting = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "waiting" && read.run.status === "waiting", "the run waits for evidence");
    const sessionRow = env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId);
    const ok = await cancel(run.run.runId);
    expect(ok.status).toBe(200);
    await quiesce(env);
    const done = await readRun(env, waiting.run.runId);
    expect(done.run.status).toBe("cancelled");
    expect(done.nodes.map((node) => node.state)).toEqual(["cancelled", "cancelled"]);
    expect(nodeState(done, "build").attempts.map((attempt) => attempt.state)).toEqual(["completed"]);
    expect(env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId)).toEqual(sessionRow);
    expect(activeTasks()).toBe(0);
  });

  it("a paused run with a live attempt is refused too (pause does not stop sessions); without one it is cancelled", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const running = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const paused = await command(env.h, env.auth, "workflow.run.pause", { runId: run.run.runId });
    expect(paused.status).toBe(200);
    const refused = await cancel(run.run.runId);
    expect([refused.status, codeOf(refused.body)]).toEqual([409, "RUN_HAS_ACTIVE_ATTEMPT"]);
    await endSession(env, nodeState(running, "build").sessionId!);
    await quiesce(env);
    expect((await cancel(run.run.runId)).status).toBe(200);
    expect((await readRun(env, run.run.runId)).run.status).toBe("cancelled");
  });

  it("the database itself refuses to end a run that has a live attempt (raw write, whatever the application says)", async () => {
    env = await setupScheduler();
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    expect(() => nextRunState(env, run.run.runId, "cancelled", { source: "user" })).toThrow(/none of its attempts is alive/);
  });
});

describe("checkRunCancel (the transition table plus the live-attempt rule)", () => {
  it("allows exactly the states the run table lets reach cancelled, and only without a live attempt", () => {
    for (const state of RUN_STATES) {
      const verdict = checkRunCancel(state, 0);
      expect(verdict.ok, state).toBe(!["completed", "failed", "cancelled"].includes(state));
    }
    expect(checkRunCancel("running", 1)).toMatchObject({ ok: false, code: "active_attempt" });
    expect(checkRunCancel("cancelled", 0)).toMatchObject({ ok: false, code: "not_cancellable_state" });
    expect(checkRunCancel("completed", 2)).toMatchObject({ ok: false, code: "not_cancellable_state" });
  });
});
