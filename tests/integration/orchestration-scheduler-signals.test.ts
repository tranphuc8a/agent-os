import { afterEach, describe, expect, it, vi } from "vitest";
import { RunScheduler } from "../../src/server/application/orchestration/scheduler.js";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";
import type { SessionDispatchOutcome, SessionDispatchRequest } from "../../src/server/application/orchestration/schedulerPorts.js";
import {
  chain,
  controlData,
  controlOf,
  decideApproval,
  endSession,
  launch,
  nodeState,
  pendingApproval,
  portsOf,
  readRun,
  setupScheduler,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";
import type { SchedulerPorts } from "../../src/server/application/orchestration/schedulerPorts.js";

let env: SchedulerEnv;
const detach: (() => void)[] = [];

afterEach(async () => {
  for (const off of detach.splice(0)) off();
  await env.cleanup();
});

/** A scheduler on the harness's bus whose periodic sweep will never fire in a test: only events can wake it. */
function eventOnlyScheduler(ports: Partial<SchedulerPorts> = {}): RunScheduler {
  const { db, journal, bus } = env.h.container;
  const scheduler = new RunScheduler({
    uow: { db, journal, bus },
    ports: portsOf(env, ports),
    clock: Date.now,
    observeGate: readGateObservation,
    sweepIntervalMs: 2_000_000_000,
  });
  detach.push(scheduler.attach());
  return scheduler;
}

async function settled(scheduler: RunScheduler): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await scheduler.idle();
    await env.h.container.sessions.supervisor.whenStarted();
  }
}

const eventually = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 8_000, interval: 20 });

describe("an event alone wakes the scheduler (no sweep)", () => {
  it("a criterion verified by its owner completes the node that waited for that evidence", async () => {
    env = await setupScheduler({ orchestration: { scheduler: false } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const scheduler = eventOnlyScheduler();
    scheduler.wake();
    await eventually(async () => {
      await settled(scheduler);
      expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("running");
    });
    await endSession(env, nodeState(await readRun(env, run.run.runId), "build").sessionId!);
    await eventually(async () => {
      await settled(scheduler);
      expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("waiting");
    });
    await verifyTaskCriteria(env, env.taskA);
    await eventually(async () => {
      await settled(scheduler);
      expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("completed");
    });
  });

  it("a control recorded as unknown is settled when its own event arrives, once the gate can be read", async () => {
    let reads = 0;
    // the command's own look at the gate fails; every later look (the scheduler's) works
    const observeGate: GateObserver = (db, runId) => {
      reads += 1;
      return reads === 1 ? "unknown" : readGateObservation(db, runId);
    };
    env = await setupScheduler({ orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const scheduler = eventOnlyScheduler();
    const asked = controlData((await controlOf(env, "pause", run.run.runId)).body);
    expect(asked.control.outcome).toBe("unknown");
    await eventually(async () => {
      await settled(scheduler);
      expect((await readRun(env, run.run.runId)).controls[0]?.outcome).toBe("confirmed");
    });
  });

  it("an approval that is approved lets the node that waited for it go on", async () => {
    env = await setupScheduler({ orchestration: { scheduler: false } });
    const approval = await pendingApproval(env);
    const real = portsOf(env).dispatch;
    let asked = 0;
    const dispatch = {
      startForRun: (tx: Parameters<typeof real.startForRun>[0], ctx: Parameters<typeof real.startForRun>[1], request: SessionDispatchRequest): SessionDispatchOutcome => {
        asked += 1;
        return asked === 1 ? { kind: "approval", approvalId: approval.approvalId } : real.startForRun(tx, ctx, request);
      },
    };
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const scheduler = eventOnlyScheduler({ dispatch });
    scheduler.wake();
    await eventually(async () => {
      await settled(scheduler);
      expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("blocked");
    });
    expect((await decideApproval(env, approval, "approve")).ok).toBe(true);
    await eventually(async () => {
      await settled(scheduler);
      expect(["queued", "running"]).toContain(nodeState(await readRun(env, run.run.runId), "build").state);
    });
  });
});
