import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { APPROVAL_ERROR_CODES, SESSION_ERROR_CODES } from "../../src/shared/contracts/index.js";
import type { SessionDispatchOutcome, SessionDispatchRequest } from "../../src/server/application/orchestration/schedulerPorts.js";
import { createApprovalState } from "../../src/server/application/permissions/approvalState.js";
import { insertConsumption } from "../../src/server/infrastructure/sqlite/approvalRepository.js";
import { createRunDispatch } from "../../src/server/application/sessions/runDispatch.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import {
  chain,
  decideApproval,
  launch,
  manualScheduler,
  nodeOf,
  nodeState,
  pendingApproval,
  portsOf,
  readRun,
  rowCount,
  schedulerErrors,
  sessionIdsOf,
  setupScheduler,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";
import { HOST_HEADER } from "./helpers/harness.js";

let env: SchedulerEnv;
/** The harness scheduler is off: these tests drive passes by hand over scripted ports. */
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

type Script = (request: SessionDispatchRequest, calls: number) => SessionDispatchOutcome | "real";

/** A dispatch port that follows a script and delegates to MOD-05 for `"real"`; records every request. */
function scripted(script: Script) {
  const requests: SessionDispatchRequest[] = [];
  const real = portsOf(env).dispatch;
  return {
    requests,
    port: {
      startForRun: (tx: Parameters<typeof real.startForRun>[0], ctx: Parameters<typeof real.startForRun>[1], request: SessionDispatchRequest) => {
        requests.push(request);
        const verdict = script(request, requests.length);
        return verdict === "real" ? real.startForRun(tx, ctx, request) : verdict;
      },
    },
  };
}

const twoIndependent = (e: SchedulerEnv) => ({ nodes: [nodeOf("a", e.taskA, e.agentA), nodeOf("b", e.taskB, e.agentB)], edges: [] });

describe("a dispatch that MOD-09 holds for approval", () => {
  it("waits in blocked(approval_pending), lets the others go on, is not asked again while pending and re-evaluates once approved", async () => {
    env = await setupScheduler(MANUAL);
    const approval = await pendingApproval(env);
    const dispatch = scripted((request, calls) =>
      request.taskId === env.taskA && calls <= 1 ? { kind: "approval", approvalId: approval.approvalId } : "real",
    );
    const run = await launch(env, twoIndependent(env), { concurrencyLimit: 2 });
    const scheduler = manualScheduler(env, { dispatch: dispatch.port });
    scheduler.pass();
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    const waiting = await readRun(env, run.run.runId);
    expect(nodeState(waiting, "a")).toMatchObject({ state: "blocked", cause: { kind: "approval_pending", approvalId: approval.approvalId } });
    expect(nodeState(waiting, "b").state).toBe("queued");
    expect(waiting.run.status).toBe("running");
    const askedBefore = dispatch.requests.filter((request) => request.taskId === env.taskA).length;
    expect(askedBefore).toBe(1);
    scheduler.pass();
    expect(dispatch.requests.filter((request) => request.taskId === env.taskA)).toHaveLength(askedBefore);

    const decided = await decideApproval(env, approval, "approve");
    expect(decided.ok).toBe(true);
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    const resumed = await readRun(env, run.run.runId);
    expect(nodeState(resumed, "a").state).toBe("queued");
    expect(nodeState(resumed, "a").attempts).toHaveLength(1);
    expect(dispatch.requests.filter((request) => request.taskId === env.taskA)).toHaveLength(2);
  });

  it("a denied approval is asked about once more (it is closed) and MOD-09's sticky denial leaves the node blocked(dispatch_refused): nothing is dispatched for it, nothing asks again", async () => {
    env = await setupScheduler(MANUAL);
    const approval = await pendingApproval(env);
    const dispatch = scripted((request, calls) =>
      request.taskId === env.taskA ? (calls <= 1 ? { kind: "approval", approvalId: approval.approvalId } : { kind: "refused", code: APPROVAL_ERROR_CODES.denied }) : "real",
    );
    const run = await launch(env, twoIndependent(env), { concurrencyLimit: 2 });
    const scheduler = manualScheduler(env, { dispatch: dispatch.port });
    scheduler.pass();
    await decideApproval(env, approval, "deny");
    scheduler.pass();
    scheduler.pass();
    scheduler.pass();
    const read = await readRun(env, run.run.runId);
    expect(nodeState(read, "a")).toMatchObject({ state: "blocked", cause: { kind: "dispatch_refused", code: APPROVAL_ERROR_CODES.denied } });
    expect(nodeState(read, "a").attempts).toHaveLength(0);
    expect(dispatch.requests.filter((request) => request.taskId === env.taskA)).toHaveLength(2);
  });
});

describe("an approval that is over is not a dead end", () => {
  const sameAgent = (e: SchedulerEnv) => ({ nodes: [nodeOf("a", e.taskA, e.agentA), nodeOf("b", e.extraTasks[0]!, e.agentA)], edges: [] });

  it("two nodes of one agent that wait on the same approval: one consumes it, the other (its approval closed) is asked again and waits on a new one", async () => {
    env = await setupScheduler({ ...MANUAL, extraTasks: 1 });
    const first = await pendingApproval(env, "one.txt");
    const second = await pendingApproval(env, "two.txt");
    let consumed = false;
    const approvals = createApprovalState(env.h.container.db);
    const dispatch = scripted((request, calls) => {
      if (calls <= 2) return { kind: "approval", approvalId: first.approvalId };
      if (request.taskId === env.taskA && !consumed) {
        consumed = true;
        insertConsumption(env.h.container.db, { approvalId: first.approvalId, consumedAt: new Date().toISOString(), correlationId: randomUUID() });
        return "real";
      }
      return approvals.stateOf(second.approvalId) === "approved" ? "real" : { kind: "approval", approvalId: second.approvalId };
    });
    const run = await launch(env, sameAgent(env), { concurrencyLimit: 2 });
    const scheduler = manualScheduler(env, { dispatch: dispatch.port });
    scheduler.pass();
    let read = await readRun(env, run.run.runId);
    expect(nodeState(read, "a").cause).toMatchObject({ kind: "approval_pending", approvalId: first.approvalId });
    expect(nodeState(read, "b").cause).toMatchObject({ kind: "approval_pending", approvalId: first.approvalId });

    expect((await decideApproval(env, first, "approve")).ok).toBe(true);
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    read = await readRun(env, run.run.runId);
    expect(nodeState(read, "a").state).toBe("queued");
    expect(nodeState(read, "b")).toMatchObject({ state: "blocked", cause: { kind: "approval_pending", approvalId: second.approvalId } });

    expect((await decideApproval(env, second, "approve")).ok).toBe(true);
    scheduler.pass();
    read = await readRun(env, run.run.runId);
    expect(nodeState(read, "b").state).toBe("queued");
    expect(read.run.status).toBe("running");
    expect(rowCount(env, "node_attempts")).toBe(2);
  });

  it("an approval that was withdrawn, whether still pending or already approved and not used, is asked again instead of leaving the node stuck", async () => {
    env = await setupScheduler({ ...MANUAL, extraTasks: 1 });
    const first = await pendingApproval(env, "one.txt");
    const dispatch = scripted((request, calls) => (calls === 1 && request.taskId === env.taskA ? { kind: "approval", approvalId: first.approvalId } : "real"));
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const scheduler = manualScheduler(env, { dispatch: dispatch.port });
    scheduler.pass();
    expect(nodeState(await readRun(env, run.run.runId), "build").cause).toMatchObject({ kind: "approval_pending" });
    expect((await decideApproval(env, first, "approve")).ok).toBe(true);
    expect((await decideApproval(env, first, "cancel")).ok).toBe(true);
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    const read = await readRun(env, run.run.runId);
    expect(nodeState(read, "build").state).toBe("queued");
    expect(dispatch.requests.filter((request) => request.taskId === env.taskA)).toHaveLength(2);
  });

  it("a pending approval is still left alone; the real sticky denial of MOD-09 is a refusal that nothing asks again", async () => {
    env = await setupScheduler(MANUAL);
    const first = await pendingApproval(env);
    const dispatch = scripted((request, calls) => (request.taskId === env.taskA && calls === 1 ? { kind: "approval", approvalId: first.approvalId } : "real"));
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const scheduler = manualScheduler(env, { dispatch: dispatch.port });
    for (let pass = 0; pass < 4; pass += 1) scheduler.pass();
    expect(dispatch.requests).toHaveLength(1);
    expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("blocked");
  });

  it("with real enforcement a node inside the workspace is granted at the first ask: dispatching `write .` never opens an approval", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const scheduler = manualScheduler(env);
    scheduler.pass();
    expect(nodeState(await readRun(env, run.run.runId), "build").state).toBe("queued");
    expect(rowCount(env, "approvals")).toBe(0);
    expect(rowCount(env, "approval_consumptions")).toBe(0);
  });
});

describe("a dispatch that MOD-09 or MOD-05 refuses", () => {
  it("a sticky denial blocks the node with the MOD-09 code, starts nothing for it and blocks its dependants", async () => {
    env = await setupScheduler(MANUAL);
    const dispatch = scripted((request) => (request.taskId === env.taskA ? { kind: "refused", code: APPROVAL_ERROR_CODES.denied } : "real"));
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const scheduler = manualScheduler(env, { dispatch: dispatch.port });
    for (let pass = 0; pass < 3; pass += 1) scheduler.pass();
    const read = await readRun(env, run.run.runId);
    expect(nodeState(read, "build")).toMatchObject({ state: "blocked", cause: { kind: "dispatch_refused", code: APPROVAL_ERROR_CODES.denied } });
    expect(nodeState(read, "review")).toMatchObject({ state: "blocked", cause: { kind: "prerequisite_blocked", nodeKey: "build" } });
    expect(sessionIdsOf(env, run.run.runId)).toEqual([]);
    expect(dispatch.requests).toHaveLength(1);
    expect(rowCount(env, "sessions")).toBe(0);
  });

  it("real enforcement: a workspace that is gone refuses with MOD-09's code and nothing starts", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    fs.rmSync(env.workspace, { recursive: true, force: true });
    const scheduler = manualScheduler(env);
    scheduler.pass();
    expect(schedulerErrors(scheduler)).toEqual([]);
    const read = await readRun(env, run.run.runId);
    const build = nodeState(read, "build");
    expect(build.state).toBe("blocked");
    expect(build.cause?.kind).toBe("dispatch_refused");
    expect(build.cause?.code).toMatch(/^(PERMISSION_UNKNOWN|PERMISSION_DENIED|APPROVAL_[A-Z_]+|SESSION_[A-Z_]+)$/);
    expect(rowCount(env, "sessions")).toBe(0);
    expect(rowCount(env, "node_attempts")).toBe(0);
  });

  it("a plan fact that changed since the confirmation (the agent was archived) refuses before MOD-09 is even asked", async () => {
    env = await setupScheduler(MANUAL);
    const dispatch = scripted(() => "real");
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    env.h.container.db.prepare("UPDATE agents SET lifecycle = 'disabled' WHERE agent_id = ?").run(env.agentA);
    const scheduler = manualScheduler(env, { dispatch: dispatch.port });
    scheduler.pass();
    const read = await readRun(env, run.run.runId);
    expect(nodeState(read, "build")).toMatchObject({ state: "blocked", cause: { kind: "dispatch_refused", code: "AGENT_NOT_ACTIVE" } });
    expect(dispatch.requests).toHaveLength(0);
  });
});

describe("the sessions module's implementation of the dispatch port", () => {
  type Enforce = Parameters<typeof createRunDispatch>[0]["authorization"]["enforce"];

  async function prepare() {
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    return { run, node: nodeState(await readRun(env, run.run.runId), "build") };
  }

  function dispatchWith(prepared: Awaited<ReturnType<typeof prepare>>, enforce: Enforce): SessionDispatchOutcome {
    const dispatch = createRunDispatch({ ...env.h.container.sessions.commandDeps, authorization: { enforce } });
    const { run, node } = prepared;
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

  it("asks MOD-09 with the real run id, the run's agent and approvals enabled, for the workspace root", async () => {
    env = await setupScheduler(MANUAL);
    const prepared = await prepare();
    const seen: Parameters<Enforce>[] = [];
    const real = env.h.container.sessions.commandDeps.authorization.enforce;
    const outcome = dispatchWith(prepared, (...args) => {
      seen.push(args);
      return real(...args);
    });
    expect(outcome.kind).toBe("started");
    expect(seen).toHaveLength(1);
    const [, , input, options] = seen[0]!;
    expect(input).toMatchObject({ projectId: env.projectId, requestedPath: ".", action: "write", agentId: prepared.node.agentId, runId: prepared.run.run.runId });
    expect(options).toEqual({ approvals: true });
    const stored = env.h.container.db.prepare("SELECT run_id, agent_snapshot_id, task_id FROM sessions").all();
    expect(stored).toEqual([{ run_id: prepared.run.run.runId, agent_snapshot_id: prepared.node.agentSnapshotId, task_id: prepared.node.taskId }]);
  });

  it("maps every way MOD-09 can answer: approval keeps the id, anything else is a stable refusal and starts nothing", async () => {
    env = await setupScheduler(MANUAL);
    const prepared = await prepare();
    const approvalId = randomUUID();
    const cases: [string, unknown, SessionDispatchOutcome][] = [
      ["approval", { kind: "approval", approval: { approvalId } }, { kind: "approval", approvalId }],
      ["refused", { kind: "refused", code: APPROVAL_ERROR_CODES.denied }, { kind: "refused", code: APPROVAL_ERROR_CODES.denied }],
      ["limit", { kind: "limit" }, { kind: "refused", code: APPROVAL_ERROR_CODES.tooManyPending }],
      ["invalid", { kind: "invalid", message: "x", entityId: "y" }, { kind: "refused", code: SESSION_ERROR_CODES.linkInvalid }],
      ["policy", { kind: "run_policy_not_confirmed", runId: "r", evidence: [] }, { kind: "refused", code: APPROVAL_ERROR_CODES.runPolicyNotConfirmed }],
      ["persistence", { kind: "persistence", stage: "audit" }, { kind: "refused", code: APPROVAL_ERROR_CODES.auditPersistenceFailed }],
      ["persistence (approval)", { kind: "persistence", stage: "approval" }, { kind: "refused", code: APPROVAL_ERROR_CODES.approvalNotPersisted }],
    ];
    for (const [name, answer, expected] of cases) {
      expect(dispatchWith(prepared, (() => answer) as unknown as Enforce), name).toEqual(expected);
    }
    expect(rowCount(env, "sessions")).toBe(0);
  });

  it("is not a route and not a command: the browser has no way to ask for it", async () => {
    env = await setupScheduler(MANUAL);
    const prepared = await prepare();
    for (const operation of ["workflow.run.dispatch", "workflow.node.dispatch", "workflow.node.start", "session.startForRun"]) {
      const res = await env.h.post(env.auth, operation, { runId: prepared.run.run.runId, nodeId: prepared.node.nodeId });
      expect(res.statusCode, operation).toBe(404);
    }
    for (const url of [`/api/runs/${prepared.run.run.runId}/dispatch`, `/api/runs/${prepared.run.run.runId}/nodes/${prepared.node.nodeId}/start`]) {
      const res = await env.h.app.inject({ method: "POST", url, headers: { host: HOST_HEADER, cookie: env.auth.cookie, "x-csrf-token": env.auth.csrf, "content-type": "application/json" }, payload: "{}" });
      expect(res.statusCode, url).toBe(404);
    }
    expect(rowCount(env, "sessions")).toBe(0);
  });
});
