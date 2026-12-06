import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UnitOfWorkDeps } from "../../src/server/application/unitOfWork.js";
import { RunScheduler } from "../../src/server/application/orchestration/scheduler.js";
import { readGateObservation, type GateObserver } from "../../src/server/application/orchestration/runControlCommands.js";
import { runSchedulerStep } from "../../src/server/application/orchestration/schedulerSteps.js";
import { readAcceptanceEvidence } from "../../src/server/application/tasks/runFacts.js";
import { createRunDispatch } from "../../src/server/application/sessions/runDispatch.js";
import { SESSION_ERROR_CODES } from "../../src/shared/contracts/index.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { createTask, ownerCriterion } from "./helpers/tasksKit.js";
import {
  chain,
  controlData,
  controlOf,
  launch,
  nodeState,
  portsOf,
  readRun,
  rowCount,
  setupScheduler,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

function schedulerWith(overrides: { sweepIntervalMs?: number; bus?: UnitOfWorkDeps["bus"] } = {}): { scheduler: RunScheduler; errors: unknown[] } {
  const { db, journal, bus } = env.h.container;
  const errors: unknown[] = [];
  const scheduler = new RunScheduler({
    uow: { db, journal, bus: overrides.bus ?? bus },
    ports: portsOf(env),
    clock: Date.now,
    observeGate: readGateObservation,
    onError: (error) => errors.push(error),
    ...(overrides.sweepIntervalMs === undefined ? {} : { sweepIntervalMs: overrides.sweepIntervalMs }),
  });
  return { scheduler, errors };
}

describe("what wakes the scheduler", () => {
  it("the periodic sweep finds work that no event announced", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect((await readRun(env, run.run.runId)).run.status).toBe("queued");
    const { scheduler, errors } = schedulerWith({ sweepIntervalMs: 10 });
    const detach = scheduler.attach();
    try {
      await vi.waitFor(
        async () => {
          expect((await readRun(env, run.run.runId)).run.status).toBe("running");
        },
        { timeout: 10_000, interval: 15 },
      );
    } finally {
      detach();
    }
    expect(errors).toEqual([]);
  });

  it("dispose gives the event subscription back, and is safe to repeat", async () => {
    {
      env = await setupScheduler(MANUAL);
      let subscribed = 0;
      let unsubscribed = 0;
      const real = env.h.container.bus;
      const bus = new Proxy(real, {
        get(target, property) {
          if (property === "subscribe") {
            return (listener: Parameters<typeof target.subscribe>[0]) => {
              subscribed += 1;
              const off = target.subscribe(listener);
              return () => {
                unsubscribed += 1;
                off();
              };
            };
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
      const { scheduler } = schedulerWith({ bus });
      scheduler.attach();
      expect(subscribed).toBe(1);
      scheduler.dispose();
      scheduler.dispose();
      expect(unsubscribed).toBe(1);
    }
  });
});

describe("one scheduler step", () => {
  it("the first successful dispatch also takes the run from queued to running, in the same transaction", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const { db, journal, bus } = env.h.container;
    const result = runSchedulerStep({ db, journal, bus }, portsOf(env), run.run.runId, new Set(), Date.now);
    expect(result.kind).toBe("progressed");
    const read = await readRun(env, run.run.runId);
    expect(nodeState(read, "build").state).toBe("queued");
    expect(read.run.status).toBe("running");
  });
});

describe("a pause whose gate was not written by this control", () => {
  it("stays unknown even when an observer claims the gate is already closed", async () => {
    const observeGate: GateObserver = () => ({ state: "closed" });
    env = await setupScheduler({ orchestration: { scheduler: false, observeGate } });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const result = controlData((await controlOf(env, "pause", run.run.runId)).body);
    expect(result.control.outcome).toBe("unknown");
    expect(result.run.status).toBe("queued");
  });
});

describe("the sessions module refuses a snapshot that is not the run agent's", () => {
  it("starts nothing when the snapshot belongs to another agent", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const node = nodeState(await readRun(env, run.run.runId), "build");
    const dispatch = createRunDispatch(env.h.container.sessions.commandDeps);
    const outcome = withTransaction(env.h.container, (tx) =>
      dispatch.startForRun(tx, { now: () => new Date().toISOString(), correlationId: randomUUID() }, {
        runId: run.run.runId,
        nodeId: node.nodeId,
        taskId: node.taskId,
        projectId: env.projectId,
        agentId: node.agentId,
        agentSnapshotId: env.snapshotB,
      }),
    );
    expect(outcome).toEqual({ kind: "refused", code: SESSION_ERROR_CODES.linkInvalid });
    expect(rowCount(env, "sessions")).toBe(0);
  });
});

describe("the acceptance evidence MOD-04 hands to the scheduler", () => {
  it("is verified only when every required criterion is, never by an optional or a single verified one", async () => {
    env = await setupScheduler(MANUAL);
    const mixed = await createTask(env.h, env.auth, env.projectId, {
      ownerAgentId: env.agentA,
      acceptanceCriteria: [
        { description: "Required one", required: true },
        { description: "Required two", required: true },
        { description: "Optional", required: false },
      ],
    });
    const [one, two, optional] = mixed.acceptanceCriteria;
    if (one === undefined || two === undefined || optional === undefined) throw new Error("criteria missing");
    const read = () => readAcceptanceEvidence(env.h.container.db, mixed.task.taskId);
    expect(read().verified).toBe(false);
    ownerCriterion(env.h, mixed.task.taskId, optional.acceptanceCriterionId);
    expect(read().verified).toBe(false);
    ownerCriterion(env.h, mixed.task.taskId, one.acceptanceCriterionId);
    expect(read().verified).toBe(false);
    ownerCriterion(env.h, mixed.task.taskId, two.acceptanceCriterionId);
    expect(read().verified).toBe(true);
  });

  it("a task with only optional criteria is never verified", async () => {
    env = await setupScheduler(MANUAL);
    const optionalOnly = await createTask(env.h, env.auth, env.projectId, {
      ownerAgentId: env.agentA,
      acceptanceCriteria: [{ description: "Optional", required: false }],
    });
    const [criterion] = optionalOnly.acceptanceCriteria;
    if (criterion === undefined) throw new Error("criterion missing");
    ownerCriterion(env.h, optionalOnly.task.taskId, criterion.acceptanceCriterionId);
    expect(readAcceptanceEvidence(env.h.container.db, optionalOnly.task.taskId).verified).toBe(false);
  });
});
