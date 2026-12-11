import { afterEach, describe, expect, it } from "vitest";
import { createOrchestrationModule } from "../../src/server/application/orchestration/index.js";
import { recoverOnStart } from "../../src/server/application/orchestration/recovery.js";
import { readGateObservation } from "../../src/server/application/orchestration/runControlCommands.js";
import type { Db } from "../../src/server/infrastructure/sqlite/database.js";
import {
  launch,
  nodeOf,
  nodeState,
  portsOf,
  readRun,
  restartScheduler,
  setupScheduler,
  until,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

const PERSISTENT = { persistent: true, extraTasks: 2, sessions: { supervisor: { flushIntervalMs: 5, shutdownTimeoutMs: 100 } } } as const;
const single = (taskId: string, agentId: string) => ({ nodes: [nodeOf("n", taskId, agentId)], edges: [] });
const uowOf = (db: Db = env.h.container.db) => ({ db, journal: env.h.container.journal, bus: env.h.container.bus });

/** A database whose `prepare` fails for the SQL that matches: the way a corrupted or locked table shows up. */
function failingOn(db: Db, pattern: RegExp): Db {
  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare") {
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error("injected read failure");
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function twoRunning() {
  const first = await launch(env, single(env.extraTasks[0] as string, env.agentA), { concurrencyLimit: 1 });
  const second = await launch(env, single(env.extraTasks[1] as string, env.agentA), { concurrencyLimit: 1 });
  for (const run of [first, second]) await until(env, run.run.runId, (read) => nodeState(read, "n").state === "running", "runs");
  return { first: first.run.runId, second: second.run.runId };
}

describe("recoverOnStart does not let one run stop the start", () => {
  it("a run whose facts cannot be read is reported with its run id, counted once, and the other runs are recovered", async () => {
    env = await setupScheduler(PERSISTENT);
    const { first, second } = await twoRunning();
    env = await restartScheduler(env, { orchestration: { scheduler: false } });
    const errors: { runId: string | undefined }[] = [];
    const taskOfFirst = env.extraTasks[0];
    const real = portsOf(env).acceptance;
    const ports = portsOf(env, {
      acceptance: {
        read: (taskId) => {
          if (taskId === taskOfFirst) throw new Error("port failure for this run");
          return real.read(taskId);
        },
      },
    });
    let summary: ReturnType<typeof recoverOnStart> | undefined;
    expect(() => {
      summary = recoverOnStart({
        uow: uowOf(),
        ports,
        clock: Date.now,
        observeGate: readGateObservation,
        onError: (_error, context) => errors.push({ runId: context?.runId }),
      });
    }).not.toThrow();
    expect(summary).toMatchObject({ runsExamined: 2, runsFailed: 1, complete: true });
    expect(new Set(errors.map((entry) => entry.runId))).toEqual(new Set([first]));
    const settled = await readRun(env, second);
    expect(nodeState(settled, "n").attempts[0]?.state).toBe("failed");
  });

  it("a snapshot that cannot be parsed does not stop the container, the other run is settled, and the error is logged with its run id", async () => {
    env = await setupScheduler(PERSISTENT);
    const { first, second } = await twoRunning();
    const db = env.h.container.db;
    db.exec("DROP TRIGGER run_snapshots_no_update");
    db.prepare("UPDATE run_snapshots SET content_json = '{\"broken\":true}' WHERE snapshot_id = (SELECT snapshot_id FROM runs WHERE run_id = ?)").run(first);
    const errors: { runId: string | undefined }[] = [];
    env = await restartScheduler(env, { orchestration: { onError: (_error, context) => errors.push({ runId: context?.runId }) } });
    await until(env, second, (read) => nodeState(read, "n").attempts[0]?.state === "failed", "the healthy run is settled");
    expect(errors.some((entry) => entry.runId === first)).toBe(true);
    expect(env.h.container.orchestration.recovery).toMatchObject({ complete: true });
    expect(env.h.container.orchestration.recovery?.runsFailed).toBe(1);
  });

  it("a list that belongs to no run cannot be read: the start goes on, the pass is incomplete and the scheduler is not attached", async () => {
    env = await setupScheduler(PERSISTENT);
    const { first } = await twoRunning();
    env = await restartScheduler(env, { orchestration: { scheduler: false } });
    const errors: { runId: string | undefined }[] = [];
    const uow = uowOf(failingOn(env.h.container.db, /FROM active_run_tasks/));
    const orchestration = createOrchestrationModule(uow, portsOf(env), { onError: (_error, context) => errors.push({ runId: context?.runId }) });
    try {
      expect(orchestration.recovery).toMatchObject({ complete: false, runsExamined: 0 });
      expect(errors).toEqual([{ runId: undefined }]);
      expect(() => orchestration.scheduler.attach()).not.toThrow();
      expect(nodeState(await readRun(env, first), "n").state).toBe("running");
    } finally {
      orchestration.detach();
    }
  });

  it("the controls list failing is a global failure too, and nothing is reconciled", async () => {
    env = await setupScheduler(PERSISTENT);
    await twoRunning();
    env = await restartScheduler(env, { orchestration: { scheduler: false } });
    const errors: unknown[] = [];
    const summary = recoverOnStart({
      uow: uowOf(failingOn(env.h.container.db, /run_control_outcomes/)),
      ports: portsOf(env),
      clock: Date.now,
      observeGate: readGateObservation,
      onError: (error) => errors.push(error),
    });
    expect(summary).toMatchObject({ complete: false, controlsReconciled: 0 });
    expect(errors.length).toBeGreaterThan(0);
  });

  it("an onError that throws does not stop the pass", async () => {
    env = await setupScheduler(PERSISTENT);
    await twoRunning();
    env = await restartScheduler(env, { orchestration: { scheduler: false } });
    const summary = recoverOnStart({
      uow: uowOf(failingOn(env.h.container.db, /FROM run_nodes/)),
      ports: portsOf(env),
      clock: Date.now,
      observeGate: readGateObservation,
      onError: () => {
        throw new Error("the logger is broken");
      },
    });
    expect(summary).toMatchObject({ runsExamined: 2, runsFailed: 2, complete: true });
  });
});
