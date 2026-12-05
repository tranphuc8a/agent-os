import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RUN_STATES, type ApiResult } from "../../src/shared/contracts/index.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { createRunLookupPort, createRunPolicyPort } from "../../src/server/application/orchestration/index.js";
import { command } from "./helpers/agentsKit.js";
import { nextRunState, setupOrchestration, startRun, type OrchEnv } from "./helpers/orchestrationKit.js";

let env: OrchEnv;

beforeEach(async () => {
  env = await setupOrchestration();
});

afterEach(async () => {
  await env.close();
});

const ctx = () => ({ now: () => new Date().toISOString(), correlationId: randomUUID() });
const enforce = (runId: string | undefined, projectId = env.projectId) =>
  withTransaction(env.h.container, (tx) =>
    env.h.container.approvals.service.enforce(tx, ctx(), {
      projectId,
      requestedPath: ".",
      action: "read",
      ...(runId === undefined ? {} : { runId }),
    }),
  );
const auditKinds = () =>
  (env.h.container.db.prepare("SELECT kind FROM approval_audit WHERE category <> 'permission_change'").all() as { kind: string }[]).map((r) => r.kind);

describe("RunPolicyPort backed by MOD-07 (MOD-09 gate)", () => {
  it("confirms exactly the runs that exist in the project of the action and have not ended", async () => {
    const run = await startRun(env);
    const port = createRunPolicyPort(env.h.container.db);
    expect(port.statusOf(run.run.runId, { projectId: env.projectId })).toBe("confirmed");
    expect(port.statusOf(run.run.runId, { projectId: env.otherProjectId })).toBe("not_confirmed");
    expect(port.statusOf(randomUUID(), { projectId: env.projectId })).toBe("unknown");
    expect(port.statusOf("not-a-uuid", { projectId: env.projectId })).toBe("unknown");
    expect(port.statusOf(run.run.snapshotId, { projectId: env.projectId })).toBe("unknown");
    expect(port.statusOf(run.nodes[0]?.nodeId ?? "", { projectId: env.projectId })).toBe("unknown");
  });

  it("an ended run no longer authorizes dispatch, every non-terminal state still does", async () => {
    const port = createRunPolicyPort(env.h.container.db);
    const live = ["running", "waiting", "paused", "blocked", "awaiting_approval"] as const;
    for (const state of live) {
      const run = await startRun(env);
      nextRunState(env, run.run.runId, "running");
      if (state !== "running") nextRunState(env, run.run.runId, state);
      expect(port.statusOf(run.run.runId, { projectId: env.projectId }), state).toBe("confirmed");
    }
    for (const terminal of ["failed", "cancelled"] as const) {
      const run = await startRun(env);
      nextRunState(env, run.run.runId, terminal);
      expect(port.statusOf(run.run.runId, { projectId: env.projectId }), terminal).toBe("not_confirmed");
    }
    expect(RUN_STATES).toContain("completed");
  });

  it("is what the container wires into MOD-09: an unknown run is blocked, a real run in its own project is not, another project's is", async () => {
    const run = await startRun(env);
    const unknown = enforce(randomUUID());
    expect(unknown).toMatchObject({ kind: "run_policy_not_confirmed" });
    expect(enforce(run.run.runId, env.otherProjectId)).toMatchObject({ kind: "run_policy_not_confirmed" });
    expect(auditKinds()).toEqual(["run_policy_blocked", "run_policy_blocked"]);
    const real = enforce(run.run.runId);
    expect(real.kind).not.toBe("run_policy_not_confirmed");
    expect(auditKinds()).toHaveLength(3);
    expect(enforce(undefined).kind).not.toBe("run_policy_not_confirmed");
  });

  it("a cancelled run is blocked again through the container's gate", async () => {
    const run = await startRun(env);
    expect(enforce(run.run.runId).kind).not.toBe("run_policy_not_confirmed");
    nextRunState(env, run.run.runId, "cancelled", { source: "user" });
    expect(enforce(run.run.runId)).toMatchObject({ kind: "run_policy_not_confirmed" });
  });
});

describe("RunLookupPort backed by MOD-07 (MOD-06 messages)", () => {
  it("verifies a stored run with its project and the tasks of its steps; unknown, malformed and foreign ids are not found", async () => {
    const run = await startRun(env);
    const port = createRunLookupPort(env.h.container.db);
    expect(port.lookup(run.run.runId)).toEqual({ status: "verified", projectId: env.projectId, taskIds: [env.taskA, env.taskB] });
    expect(port.lookup(randomUUID())).toEqual({ status: "not_found" });
    expect(port.lookup("nope")).toEqual({ status: "not_found" });
    expect(port.lookup(run.run.snapshotId)).toEqual({ status: "not_found" });
    nextRunState(env, run.run.runId, "failed");
    expect(port.lookup(run.run.runId)).toEqual({ status: "closed" });
  });

  const send = (payload: Record<string, unknown>) =>
    command(env.h, env.auth, "collaboration.message.create", { kind: "report", recipientId: env.agentA, content: "status", ...payload });
  const codeOf = (body: ApiResult<unknown>) => (body.ok ? "ok" : body.error.code);
  const stored = () => (env.h.container.db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;

  it("a message may be tied to a real run, to one of its tasks, and nothing else", async () => {
    const run = await startRun(env);
    const withTask = await send({ runId: run.run.runId, taskId: env.taskA });
    expect(codeOf(withTask.body)).toBe("ok");
    expect(codeOf((await send({ runId: run.run.runId })).body)).toBe("ok");
    expect(stored()).toBe(2);
    expect(codeOf((await send({ runId: randomUUID() })).body)).toBe("COLLABORATION_RUN_NOT_FOUND");
    expect(codeOf((await send({ runId: randomUUID(), taskId: env.taskA })).body)).toBe("COLLABORATION_RUN_NOT_FOUND");
    const outsideTask = (await command(env.h, env.auth, "task.create", { projectId: env.projectId, title: "Outside", priority: "low", ownerAgentId: env.agentA })).body;
    const outsideId = outsideTask.ok ? (outsideTask.data as { task: { taskId: string } }).task.taskId : "";
    expect(codeOf((await send({ runId: run.run.runId, taskId: outsideId })).body)).toBe("COLLABORATION_CONTEXT_MISMATCH");
    expect(codeOf((await send({ runId: run.run.runId, taskId: env.taskOther })).body)).toBe("COLLABORATION_CONTEXT_MISMATCH");
    expect(stored()).toBe(2);
  });

  it("a run that has ended no longer accepts messages (COLLABORATION_RUN_CLOSED) and nothing is stored", async () => {
    const run = await startRun(env);
    nextRunState(env, run.run.runId, "cancelled", { source: "user" });
    const res = await send({ runId: run.run.runId, taskId: env.taskA });
    expect(res.status).toBe(422);
    expect(codeOf(res.body)).toBe("COLLABORATION_RUN_CLOSED");
    expect(stored()).toBe(0);
  });
});
