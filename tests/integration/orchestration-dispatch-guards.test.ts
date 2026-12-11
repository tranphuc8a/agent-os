import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_ERROR_CODES } from "../../src/shared/contracts/index.js";
import type { SessionDispatchOutcome } from "../../src/server/application/orchestration/schedulerPorts.js";
import { createRunDispatch } from "../../src/server/application/sessions/runDispatch.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { chain, launch, nodeState, readRun, rowCount, setupScheduler, type SchedulerEnv } from "./helpers/schedulerKit.js";
import { setStatus } from "./helpers/tasksKit.js";

let env: SchedulerEnv;
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

type Deps = Parameters<typeof createRunDispatch>[0];

/** The sessions module's own dispatch for the run's first node, with some of its collaborators replaced. */
async function startFirstNode(change: (deps: Deps) => Deps = (deps) => deps): Promise<SessionDispatchOutcome> {
  const run = await launch(env, chain(env), { concurrencyLimit: 1 });
  const node = nodeState(await readRun(env, run.run.runId), "build");
  const dispatch = createRunDispatch(change(env.h.container.sessions.commandDeps));
  return withTransaction(env.h.container, (tx) =>
    dispatch.startForRun(tx, { now: () => new Date().toISOString(), correlationId: randomUUID() }, {
      runId: run.run.runId,
      nodeId: node.nodeId,
      taskId: node.taskId,
      projectId: env.projectId,
      agentId: node.agentId,
      agentSnapshotId: node.agentSnapshotId,
    }),
  );
}

describe("the sessions module refuses a run's dispatch it cannot honour, with a stable code and no session", () => {
  it("a task that has ended (cancelled after the run was confirmed) is SESSION_LINK_INVALID", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    expect((await setStatus(env.h, env.auth, env.taskA, "cancelled")).status).toBe(200);
    const node = nodeState(await readRun(env, run.run.runId), "build");
    const dispatch = createRunDispatch(env.h.container.sessions.commandDeps);
    const outcome = withTransaction(env.h.container, (tx) =>
      dispatch.startForRun(tx, { now: () => new Date().toISOString(), correlationId: randomUUID() }, {
        runId: run.run.runId,
        nodeId: node.nodeId,
        taskId: node.taskId,
        projectId: env.projectId,
        agentId: node.agentId,
        agentSnapshotId: node.agentSnapshotId,
      }),
    );
    expect(outcome).toEqual({ kind: "refused", code: SESSION_ERROR_CODES.linkInvalid });
    expect(rowCount(env, "sessions")).toBe(0);
  });

  it("a runtime that is not ready is SESSION_RUNTIME_NOT_READY", async () => {
    env = await setupScheduler(MANUAL);
    env.h.container.db.prepare("UPDATE runtimes SET lifecycle = 'unregistered' WHERE runtime_id = ?").run(env.runtimeId);
    expect(await startFirstNode()).toEqual({ kind: "refused", code: SESSION_ERROR_CODES.runtimeNotReady });
    expect(rowCount(env, "sessions")).toBe(0);
  });

  it("a session port that is unavailable refuses with its own code", async () => {
    env = await setupScheduler(MANUAL);
    const outcome = await startFirstNode((deps) => ({
      ...deps,
      port: { ...deps.port, unavailable: { code: "SESSION_PORT_GONE", message: "no runtime port" } },
    }));
    expect(outcome).toEqual({ kind: "refused", code: "SESSION_PORT_GONE" });
    expect(rowCount(env, "sessions")).toBe(0);
  });

  it("the same node starts when nothing is wrong (the refusals above are not an accident of the setup)", async () => {
    env = await setupScheduler(MANUAL);
    expect((await startFirstNode()).kind).toBe("started");
  });
});
