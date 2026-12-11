import { afterEach, describe, expect, it } from "vitest";
import { ORCHESTRATION_RETRY_BACKOFF_BASE_MS } from "../../src/shared/contracts/index.js";
import type { SessionDispatchOutcome, SessionDispatchRequest } from "../../src/server/application/orchestration/schedulerPorts.js";
import { createRunDispatch } from "../../src/server/application/sessions/runDispatch.js";
import { RunScheduler } from "../../src/server/application/orchestration/scheduler.js";
import { portsOf, launch, nodeOf, nodeState, readRun, rowCount, setupScheduler, type SchedulerEnv } from "./helpers/schedulerKit.js";
import { readGateObservation } from "../../src/server/application/orchestration/runControlCommands.js";

let env: SchedulerEnv;
afterEach(async () => {
  await env.cleanup();
});

type Failure = { error: unknown; context: { runId?: string } | undefined };

/** A scheduler by hand whose dispatch port throws for one task and delegates to MOD-05 for every other. */
function schedulerThrowingFor(taskId: string, failures: Failure[], clock: () => number) {
  const { db, journal, bus } = env.h.container;
  const real = createRunDispatch(env.h.container.sessions.commandDeps);
  const requests: SessionDispatchRequest[] = [];
  const dispatch = {
    startForRun: (tx: Parameters<typeof real.startForRun>[0], ctx: Parameters<typeof real.startForRun>[1], request: SessionDispatchRequest): SessionDispatchOutcome => {
      requests.push(request);
      if (request.taskId === taskId) throw new Error("boom: /home/someone/private/path");
      return real.startForRun(tx, ctx, request);
    },
  };
  const scheduler = new RunScheduler({
    uow: { db, journal, bus },
    ports: portsOf(env, { dispatch }),
    clock,
    observeGate: readGateObservation,
    onError: (error, context) => failures.push({ error, context }),
  });
  return { scheduler, requests };
}

describe("a failing run does not stop the others", () => {
  it("rolls its step back, reports it with its run id, and the other run is dispatched in the same pass", async () => {
    env = await setupScheduler({ orchestration: { scheduler: false }, extraTasks: 2 });
    const broken = await launch(env, { nodes: [nodeOf("a", env.taskA, env.agentA)], edges: [] }, { concurrencyLimit: 1 });
    const healthy = await launch(env, { nodes: [nodeOf("b", env.extraTasks[0]!, env.agentA)], edges: [] }, { concurrencyLimit: 1 });
    const failures: Failure[] = [];
    let now = Date.now();
    const { scheduler, requests } = schedulerThrowingFor(env.taskA, failures, () => now);
    scheduler.pass();

    expect(failures).toHaveLength(1);
    expect(failures[0]?.context).toEqual({ runId: broken.run.runId });
    expect(String(failures[0]?.error)).toContain("boom");
    const brokenRead = await readRun(env, broken.run.runId);
    expect(brokenRead.run.status).toBe("queued");
    expect(nodeState(brokenRead, "a")).toMatchObject({ state: "pending", attempts: [] });
    const healthyRead = await readRun(env, healthy.run.runId);
    expect(healthyRead.run.status).toBe("running");
    expect(nodeState(healthyRead, "b").attempts).toHaveLength(1);
    expect(rowCount(env, "node_attempts")).toBe(1);
    expect(rowCount(env, "sessions")).toBe(1);

    // The broken run is not tried again at once (no flood), only after its backoff; the healthy run is left alone.
    const attemptsBefore = requests.filter((request) => request.taskId === env.taskA).length;
    scheduler.pass();
    scheduler.pass();
    expect(requests.filter((request) => request.taskId === env.taskA)).toHaveLength(attemptsBefore);
    expect(failures).toHaveLength(1);
    now += ORCHESTRATION_RETRY_BACKOFF_BASE_MS;
    scheduler.pass();
    expect(failures).toHaveLength(2);
    expect(rowCount(env, "node_attempts")).toBe(1);
  });
});
