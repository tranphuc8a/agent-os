import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  ORCHESTRATION_RETRY_BACKOFF_BASE_MS,
  ORCHESTRATION_RETRY_BACKOFF_MAX_MS,
} from "../../src/shared/contracts/index.js";
import type { SessionDispatchOutcome, SessionDispatchRequest } from "../../src/server/application/orchestration/schedulerPorts.js";
import { retryBackoffMs } from "../../src/server/application/orchestration/scheduler.js";
import {
  chain,
  decideApproval,
  launch,
  manualScheduler,
  nodeState,
  pendingApproval,
  portsOf,
  readRun,
  rowCount,
  schedulerErrors,
  setupScheduler,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

/** The tables a node that is asked again and again could grow. */
const growth = () => ({
  nodeStates: rowCount(env, "run_node_state_history"),
  runStates: rowCount(env, "run_state_history"),
  notes: rowCount(env, "run_node_blocker_history"),
  events: env.h.container.journal.latestSeq(),
  audit: rowCount(env, "approval_audit"),
});

/** A clock the test moves by hand. */
function clockAt(start = Date.now()) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

function refusing(code: () => string) {
  const requests: SessionDispatchRequest[] = [];
  const real = portsOf(env).dispatch;
  return {
    requests,
    port: {
      startForRun: (tx: Parameters<typeof real.startForRun>[0], ctx: Parameters<typeof real.startForRun>[1], request: SessionDispatchRequest): SessionDispatchOutcome => {
        requests.push(request);
        return { kind: "refused", code: code() };
      },
    },
  };
}

describe("a node that cannot be dispatched is not asked again and again", () => {
  it("N passes with the same refusal write nothing after the first: no state, no note, no event, no audit row", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const dispatch = refusing(() => "AGENT_NOT_ACTIVE");
    const clock = clockAt();
    const scheduler = manualScheduler(env, { dispatch: dispatch.port }, undefined, clock.now);
    scheduler.pass();
    const first = growth();
    expect(dispatch.requests).toHaveLength(1);
    for (let pass = 0; pass < 25; pass += 1) scheduler.pass();
    expect(growth()).toEqual(first);
    expect(dispatch.requests).toHaveLength(1);
    expect(schedulerErrors(scheduler)).toEqual([]);
    const read = await readRun(env, run.run.runId);
    expect(nodeState(read, "build")).toMatchObject({ state: "blocked", cause: { kind: "dispatch_refused", code: "AGENT_NOT_ACTIVE" } });
  });

  it("asks again when its backoff has passed, doubles it after each refusal, and still writes nothing while the answer is the same", async () => {
    env = await setupScheduler(MANUAL);
    await launch(env, chain(env), { concurrencyLimit: 1 });
    const dispatch = refusing(() => "AGENT_NOT_ACTIVE");
    const clock = clockAt();
    const scheduler = manualScheduler(env, { dispatch: dispatch.port }, undefined, clock.now);
    scheduler.pass();
    const first = growth();
    const base = ORCHESTRATION_RETRY_BACKOFF_BASE_MS;
    clock.advance(base - 1);
    scheduler.pass();
    expect(dispatch.requests).toHaveLength(1);
    clock.advance(1);
    scheduler.pass();
    expect(dispatch.requests).toHaveLength(2);
    clock.advance(2 * base - 1);
    scheduler.pass();
    expect(dispatch.requests).toHaveLength(2);
    clock.advance(1);
    scheduler.pass();
    expect(dispatch.requests).toHaveLength(3);
    expect(growth()).toEqual(first);
  });

  it("a different answer is noted once on the blocked node (the table has no blocked -> blocked) and shown as its cause", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    let code = "AGENT_NOT_ACTIVE";
    const dispatch = refusing(() => code);
    const clock = clockAt();
    const scheduler = manualScheduler(env, { dispatch: dispatch.port }, undefined, clock.now);
    scheduler.pass();
    const before = growth();
    code = "WORKSPACE_GRANT_NOT_GRANTED";
    clock.advance(ORCHESTRATION_RETRY_BACKOFF_BASE_MS);
    scheduler.pass();
    const after = growth();
    expect(after.notes).toBe(before.notes + 1);
    expect(after.nodeStates).toBe(before.nodeStates);
    expect(after.events).toBe(before.events + 1);
    const read = await readRun(env, run.run.runId);
    expect(nodeState(read, "build")).toMatchObject({ state: "blocked", cause: { kind: "dispatch_refused", code: "WORKSPACE_GRANT_NOT_GRANTED" } });
    clock.advance(2 * ORCHESTRATION_RETRY_BACKOFF_BASE_MS);
    scheduler.pass();
    expect(growth()).toEqual(after);
  });

  it("a signal (an approval closed) ends the backoff at once: the node is asked again before its time", async () => {
    env = await setupScheduler(MANUAL);
    await launch(env, chain(env), { concurrencyLimit: 1 });
    const approval = await pendingApproval(env);
    const dispatch = refusing(() => "AGENT_NOT_ACTIVE");
    const clock = clockAt();
    const scheduler = manualScheduler(env, { dispatch: dispatch.port }, undefined, clock.now);
    scheduler.pass();
    scheduler.pass();
    expect(dispatch.requests).toHaveLength(1);
    expect((await decideApproval(env, approval, "cancel")).ok).toBe(true);
    scheduler.pass();
    expect(dispatch.requests).toHaveLength(2);
  });

  it("real enforcement: a workspace that is gone is refused once; further passes add no events, no audit rows, no history", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    fs.rmSync(env.workspace, { recursive: true, force: true });
    const clock = clockAt();
    const scheduler = manualScheduler(env, {}, undefined, clock.now);
    scheduler.pass();
    const first = growth();
    for (let pass = 0; pass < 20; pass += 1) scheduler.pass();
    expect(growth()).toEqual(first);
    expect(schedulerErrors(scheduler)).toEqual([]);
    expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("blocked");
  });

  it("the backoff is the base, doubled per refusal, never above the maximum", () => {
    expect([1, 2, 3, 4].map(retryBackoffMs)).toEqual([1, 2, 4, 8].map((n) => n * ORCHESTRATION_RETRY_BACKOFF_BASE_MS));
    expect(retryBackoffMs(0)).toBe(ORCHESTRATION_RETRY_BACKOFF_BASE_MS);
    expect(retryBackoffMs(50)).toBe(ORCHESTRATION_RETRY_BACKOFF_MAX_MS);
    expect(retryBackoffMs(Number.MAX_SAFE_INTEGER)).toBe(ORCHESTRATION_RETRY_BACKOFF_MAX_MS);
  });
});
