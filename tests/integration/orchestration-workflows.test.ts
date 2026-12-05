import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ApiResult, type WorkflowDetail, type WorkflowList, type WorkflowVersion } from "../../src/shared/contracts/index.js";
import { command, createAgent, get, seedProject } from "./helpers/agentsKit.js";
import {
  createWorkflow,
  definition,
  omit,
  planRequestOf,
  postPlan,
  previewOf,
  setupOrchestration,
  type OrchEnv,
  type WorkflowInput,
} from "./helpers/orchestrationKit.js";
import { seedRuntime } from "./helpers/sessionsKit.js";
import { addDependency, createTask, ownerStatus, setStatus } from "./helpers/tasksKit.js";

let env: OrchEnv;

beforeEach(async () => {
  env = await setupOrchestration();
});

afterEach(async () => {
  await env.close();
});

const create = (payload: unknown, commandId?: string) => command(env.h, env.auth, "workflow.create", payload, commandId);
const counts = () => {
  const one = (table: string) => (env.h.container.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    workflows: one("workflow_definitions"),
    versions: one("workflow_versions"),
    snapshots: one("run_snapshots"),
    runs: one("runs"),
    nodes: one("run_nodes"),
    events: env.h.container.journal.latestSeq(),
  };
};
const codeOf = (body: ApiResult<unknown>) => (body.ok ? "ok" : body.error.code);

describe("workflow.create", () => {
  it("stores version 1 with its content hash and publishes WorkflowCreated and WorkflowVersionCreated", async () => {
    const res = await create(definition(env));
    expect(res.status).toBe(200);
    const detail = (res.body as { ok: true; data: WorkflowDetail }).data;
    expect(detail.workflow).toMatchObject({ projectId: env.projectId, name: "Release flow", lifecycle: "active", latestVersion: 1 });
    expect(detail.latest.nodes.map((n) => n.key)).toEqual(["build", "review"]);
    expect(detail.latest.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(detail.versions).toHaveLength(1);
    const types = env.h.container.journal.readAfter(0, 5000).map((event) => event.eventType);
    expect(types).toContain("WorkflowCreated");
    expect(types).toContain("WorkflowVersionCreated");
    expect(counts()).toMatchObject({ workflows: 1, versions: 1, runs: 0, snapshots: 0 });
  });

  it("is idempotent per commandId and refuses the same commandId with another payload", async () => {
    const commandId = randomUUID();
    const first = await create(definition(env), commandId);
    const replay = await create(definition(env), commandId);
    expect(replay.status).toBe(200);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect(counts().workflows).toBe(1);
    const other = await create(definition(env, { name: "Other" }), commandId);
    expect(other.status).toBe(409);
    expect(codeOf(other.body)).toBe("COMMAND_ID_REUSED");
    expect(counts().workflows).toBe(1);
  });

  it("rejects fields the browser must not choose and unknown fields (strict payloads)", async () => {
    const before = counts();
    for (const extra of [
      { workflowId: randomUUID() },
      { runId: randomUUID() },
      { snapshotId: randomUUID() },
      { state: "completed" },
      { status: "running" },
      { lifecycle: "archived" },
      { version: 7 },
      { confirmedAt: "2026-12-06T00:00:00.000Z" },
      { createdAt: "2026-12-06T00:00:00.000Z" },
      { evidence: [] },
    ]) {
      const res = await create({ ...definition(env), ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(codeOf(res.body)).toBe("VALIDATION_FAILED");
    }
    const nodes = definition(env).nodes.map((node, i) => (i === 0 ? { ...node, state: "completed" } : node));
    expect((await create(definition(env, { nodes }))).status).toBe(400);
    const edges = [{ from: "build", to: "review", weight: 3 }];
    expect((await create(definition(env, { edges }))).status).toBe(400);
    expect(counts()).toEqual(before);
  });

  it("validates shape limits: keys, sizes, empty and oversized graphs", async () => {
    const bad = [
      { name: "" },
      { name: "x".repeat(201) },
      { goal: "" },
      { goal: "g\u0000" },
      { nodes: [] },
      { projectId: "not-a-uuid" },
      { nodes: definition(env).nodes.map((n) => ({ ...n, key: "Bad Key" })) },
      { nodes: definition(env).nodes.map((n) => ({ ...n, agentRole: "boss" })) },
      { nodes: definition(env).nodes.map((n) => ({ ...n, required: "yes" })) },
      { edges: Array.from({ length: 501 }, () => ({ from: "build", to: "review" })) },
    ];
    for (const overrides of bad) {
      const res = await create({ ...definition(env), ...overrides });
      expect(res.status, JSON.stringify(overrides).slice(0, 80)).toBe(400);
    }
    expect(counts().workflows).toBe(0);
  });

  it("refuses graphs that cannot be stored, each with a precise code and nothing written", async () => {
    const a = definition(env).nodes[0]!;
    const b = definition(env).nodes[1]!;
    const other = await createTask(env.h, env.auth, env.otherProjectId, { ownerAgentId: env.agentA });
    const cases: [string, Partial<WorkflowInput>, string][] = [
      ["unknown project", { projectId: randomUUID() }, "WORKFLOW_PROJECT_INVALID"],
      ["duplicate key", { nodes: [a, { ...b, key: "build" }], edges: [] }, "WORKFLOW_DEFINITION_INVALID"],
      ["duplicate task", { nodes: [a, { ...b, taskId: env.taskA }], edges: [] }, "WORKFLOW_DEFINITION_INVALID"],
      ["no required node", { nodes: [{ ...a, required: false }, { ...b, required: false }] }, "WORKFLOW_DEFINITION_INVALID"],
      ["unknown edge node", { edges: [{ from: "build", to: "ghost" }] }, "WORKFLOW_DEFINITION_INVALID"],
      ["self edge", { edges: [{ from: "build", to: "build" }] }, "WORKFLOW_DEFINITION_INVALID"],
      ["duplicate edge", { edges: [{ from: "build", to: "review" }, { from: "build", to: "review" }] }, "WORKFLOW_DEFINITION_INVALID"],
      ["cycle", { edges: [{ from: "build", to: "review" }, { from: "review", to: "build" }] }, "WORKFLOW_GRAPH_CYCLE"],
      ["missing task", { nodes: [{ ...a, taskId: randomUUID() }, b] }, "WORKFLOW_TASK_INVALID"],
      ["task of another project", { nodes: [{ ...a, taskId: other.task.taskId }, b] }, "WORKFLOW_PROJECT_MISMATCH"],
      ["missing agent", { nodes: [{ ...a, agentId: randomUUID() }, b] }, "WORKFLOW_AGENT_INVALID"],
    ];
    for (const [label, overrides, code] of cases) {
      const before = counts();
      const res = await create(definition(env, overrides));
      expect(codeOf(res.body), label).toBe(code);
      expect(res.status, label).toBe(422);
      expect(counts(), label).toEqual(before);
    }
  });

  it("sees a cycle formed with a MOD-04 dependency between the tasks of two nodes", async () => {
    expect((await addDependency(env.h, env.auth, env.taskB, env.taskA)).status).toBe(200);
    const res = await create(definition(env));
    expect(codeOf(res.body)).toBe("WORKFLOW_GRAPH_CYCLE");
    expect(counts().workflows).toBe(0);
    const fine = await create(definition(env, { edges: [] }));
    expect(codeOf(fine.body)).toBe("ok");
  });

  it("refuses a workflow in an archived project", async () => {
    const archived = seedProject(env.h, "archived");
    const res = await create({ ...definition(env), projectId: archived });
    expect(codeOf(res.body)).toBe("WORKFLOW_PROJECT_INVALID");
    expect(counts().workflows).toBe(0);
  });

  it("requires a session and the CSRF token", async () => {
    const noSession = await env.h.post(null, "workflow.create", { commandId: randomUUID(), correlationId: randomUUID(), payload: definition(env) });
    expect(noSession.statusCode).toBe(401);
    const noCsrf = await env.h.post({ cookie: env.auth.cookie, csrf: "wrong" }, "workflow.create", {
      commandId: randomUUID(),
      correlationId: randomUUID(),
      payload: definition(env),
    });
    expect(noCsrf.statusCode).toBe(403);
    const foreign = await env.h.post(
      env.auth,
      "workflow.create",
      { commandId: randomUUID(), correlationId: randomUUID(), payload: definition(env) },
      { origin: "http://evil.example" },
    );
    expect(foreign.statusCode).toBe(403);
    expect(counts().workflows).toBe(0);
  });
});

describe("workflow.update and workflow.archive", () => {
  it("an edit is a NEW version; the old version stays readable and unchanged", async () => {
    const created = await createWorkflow(env);
    const id = created.workflow.workflowId;
    const res = await command(env.h, env.auth, "workflow.update", {
      ...omit(definition(env, { name: "Renamed", goal: "Another goal" }), "projectId"),
      workflowId: id,
      expectedVersion: 1,
    });
    expect(res.status).toBe(200);
    const updated = (res.body as { ok: true; data: WorkflowDetail }).data;
    expect(updated.workflow).toMatchObject({ name: "Renamed", latestVersion: 2 });
    expect(updated.versions.map((v) => v.version)).toEqual([2, 1]);
    const v1 = (await get(env.h, env.auth, `/api/workflows/${id}/versions/1`)).body as { ok: true; data: WorkflowVersion };
    expect(v1.data).toMatchObject({ name: "Release flow", goal: "Ship the release", version: 1 });
    expect(v1.data.contentHash).toBe(created.latest.contentHash);
    expect(v1.data.contentHash).not.toBe(updated.latest.contentHash);
  });

  it("rejects a stale expectedVersion, an unknown workflow, a project field and an archived workflow", async () => {
    const created = await createWorkflow(env);
    const id = created.workflow.workflowId;
    const body = (extra: Record<string, unknown>) => ({
      ...omit(definition(env, { name: "v2" }), "projectId"),
      workflowId: id,
      expectedVersion: 1,
      ...extra,
    });
    const send = (payload: unknown) => command(env.h, env.auth, "workflow.update", payload);
    expect(codeOf((await send(body({ expectedVersion: 5 }))).body)).toBe("WORKFLOW_VERSION_CONFLICT");
    expect(codeOf((await send(body({ workflowId: randomUUID() }))).body)).toBe("WORKFLOW_NOT_FOUND");
    expect((await send(body({ projectId: env.otherProjectId }))).status).toBe(400);
    expect((await send(body({ expectedVersion: 0 }))).status).toBe(400);
    expect(codeOf((await send(body({ edges: [{ from: "build", to: "review" }, { from: "review", to: "build" }] }))).body)).toBe(
      "WORKFLOW_GRAPH_CYCLE",
    );
    expect(counts().versions).toBe(1);
    expect(codeOf((await send(body({}))).body)).toBe("ok");
    expect(codeOf((await send(body({}))).body)).toBe("WORKFLOW_VERSION_CONFLICT");
    expect((await command(env.h, env.auth, "workflow.archive", { workflowId: id })).status).toBe(200);
    expect(codeOf((await send(body({ expectedVersion: 2 }))).body)).toBe("WORKFLOW_ARCHIVED");
    expect(counts().versions).toBe(2);
  });

  it("archives once, keeps it readable, lists it as archived and refuses a second archive", async () => {
    const created = await createWorkflow(env);
    const id = created.workflow.workflowId;
    const res = await command(env.h, env.auth, "workflow.archive", { workflowId: id });
    expect(res.status).toBe(200);
    const archived = (res.body as { ok: true; data: WorkflowDetail }).data;
    expect(archived.workflow.lifecycle).toBe("archived");
    expect(archived.workflow.archivedAt).toBeDefined();
    expect(env.h.container.journal.readAfter(0, 5000).some((e) => e.eventType === "WorkflowArchived")).toBe(true);
    const again = await command(env.h, env.auth, "workflow.archive", { workflowId: id });
    expect(again.status).toBe(409);
    expect(codeOf(again.body)).toBe("WORKFLOW_ARCHIVED");
    expect(codeOf((await command(env.h, env.auth, "workflow.archive", { workflowId: randomUUID() })).body)).toBe("WORKFLOW_NOT_FOUND");
    expect((await command(env.h, env.auth, "workflow.archive", { workflowId: id, force: true })).status).toBe(400);
    const archivedList = (await get(env.h, env.auth, "/api/workflows?lifecycle=archived")).body as { ok: true; data: WorkflowList };
    expect(archivedList.data.workflows.map((w) => w.workflowId)).toEqual([id]);
    const activeList = (await get(env.h, env.auth, "/api/workflows?lifecycle=active")).body as { ok: true; data: WorkflowList };
    expect(activeList.data.workflows).toEqual([]);
  });
});

describe("reads", () => {
  it("pages with a cursor, caps the limit and refuses malformed queries", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push((await createWorkflow(env, { name: `W${i}` })).workflow.workflowId);
    const first = (await get(env.h, env.auth, `/api/workflows?projectId=${env.projectId}&limit=2`)).body as { ok: true; data: WorkflowList };
    expect(first.data.workflows.map((w) => w.workflowId)).toEqual([ids[4], ids[3]]);
    expect(first.data.nextCursor).toBeDefined();
    const second = (await get(env.h, env.auth, `/api/workflows?projectId=${env.projectId}&limit=2&cursor=${first.data.nextCursor}`)).body as {
      ok: true;
      data: WorkflowList;
    };
    expect(second.data.workflows.map((w) => w.workflowId)).toEqual([ids[2], ids[1]]);
    const last = (await get(env.h, env.auth, `/api/workflows?limit=2&cursor=${second.data.nextCursor}`)).body as { ok: true; data: WorkflowList };
    expect(last.data.workflows.map((w) => w.workflowId)).toEqual([ids[0]]);
    expect(last.data.nextCursor).toBeUndefined();
    expect((await get(env.h, env.auth, "/api/workflows?limit=200")).status).toBe(200);
    for (const query of ["limit=201", "limit=0", "limit=-1", "limit=abc", "cursor=x", "cursor=1.5", "projectId=nope", "lifecycle=gone", "extra=1"]) {
      expect((await get(env.h, env.auth, `/api/workflows?${query}`)).status, query).toBe(400);
    }
  });

  it("answers 404 with the envelope for an unknown workflow or version and 400 for a malformed id; requires a session", async () => {
    const created = await createWorkflow(env);
    const id = created.workflow.workflowId;
    expect(codeOf((await get(env.h, env.auth, `/api/workflows/${randomUUID()}`)).body)).toBe("WORKFLOW_NOT_FOUND");
    expect((await get(env.h, env.auth, `/api/workflows/${id}/versions/9`)).status).toBe(404);
    expect((await get(env.h, env.auth, `/api/workflows/${id}/versions/0`)).status).toBe(400);
    expect((await get(env.h, env.auth, `/api/workflows/${id}/versions/x`)).status).toBe(400);
    expect((await get(env.h, env.auth, "/api/workflows/not-a-uuid")).status).toBe(400);
    expect((await get(env.h, null, `/api/workflows/${id}`)).status).toBe(401);
    expect((await get(env.h, null, "/api/workflows")).status).toBe(401);
    expect((await get(env.h, null, "/api/runs")).status).toBe(401);
  });
});

describe("plan preview (read-only)", () => {
  it("shows stages, dependencies, agents, runtimes, permissions and a deterministic hash; writes nothing", async () => {
    const detail = await createWorkflow(env);
    const request = planRequestOf(env, detail);
    const before = counts();
    const plan = await previewOf(env, request);
    expect(counts()).toEqual(before);
    expect(plan.startable).toBe(true);
    expect(plan.blockers).toEqual([]);
    expect(plan.nodes.map((n) => [n.key, n.stage, n.dependsOn, n.readiness])).toEqual([
      ["build", 0, [], "ready"],
      ["review", 1, ["build"], "waiting"],
    ]);
    expect(plan.edges).toEqual([{ from: "build", to: "review", source: "workflow" }]);
    expect(plan.agents.map((a) => a.agentId).sort()).toEqual([env.agentA, env.agentB].sort());
    expect(plan.runtimes).toHaveLength(1);
    expect(plan.runtimes[0]).toMatchObject({ runtimeId: env.runtimeId, found: true, lifecycle: "ready" });
    expect(plan.runtimes[0]?.capabilities).toEqual({ start: "verified", output: "verified", stop: "verified" });
    expect(plan.permissions.workspace).toEqual({ state: "granted", grantId: env.grantId });
    expect(plan.risks).toEqual([]);
    expect(plan.policy).toEqual({ concurrencyLimit: 2, retryPolicy: { maxRetriesPerNode: 1 }, timeLimitMs: null });
    expect((await previewOf(env, request)).planHash).toBe(plan.planHash);
  });

  it("binds the hash to the policy values, the goal, the agents and the stored state", async () => {
    const detail = await createWorkflow(env);
    const request = planRequestOf(env, detail);
    const base = (await previewOf(env, request)).planHash;
    const variants = [
      { concurrencyLimit: 3 },
      { retryPolicy: { maxRetriesPerNode: 0 } },
      { timeLimitMs: 120_000 },
      { goal: "Something else" },
      { agentIds: [env.agentB, env.agentA] },
    ];
    const hashes = new Set<string>([base]);
    for (const override of variants) hashes.add((await previewOf(env, { ...request, ...override })).planHash);
    expect(hashes.size).toBe(variants.length);
    const updatedAt = (env.h.container.db.prepare("SELECT updated_at FROM tasks WHERE task_id = ?").get(env.taskA) as { updated_at: string }).updated_at;
    const updated = await command(env.h, env.auth, "task.update", { taskId: env.taskA, expectedUpdatedAt: updatedAt, title: "Renamed task" });
    expect(updated.status).toBe(200);
    expect((await previewOf(env, request)).planHash).not.toBe(base);
  });

  it("requires a session and CSRF, rejects foreign origins and strict-validates the body without defaults", async () => {
    const detail = await createWorkflow(env);
    const request = planRequestOf(env, detail);
    expect((await postPlan(env, request, { auth: null })).status).toBe(401);
    expect((await postPlan(env, request, { auth: { cookie: env.auth.cookie, csrf: "wrong" } })).status).toBe(403);
    expect((await postPlan(env, request, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    const noConcurrency = omit(request, "concurrencyLimit");
    const noRetry = omit(request, "retryPolicy");
    const invalid: unknown[] = [
      noConcurrency,
      noRetry,
      { ...request, concurrencyLimit: 0 },
      { ...request, concurrencyLimit: 17 },
      { ...request, concurrencyLimit: 1.5 },
      { ...request, retryPolicy: { maxRetriesPerNode: 11 } },
      { ...request, retryPolicy: { maxRetriesPerNode: -1 } },
      { ...request, retryPolicy: {} },
      { ...request, timeLimitMs: 59_999 },
      { ...request, timeLimitMs: 8 * 24 * 3600 * 1000 },
      { ...request, agentIds: [] },
      { ...request, agentIds: [env.agentA, env.agentA] },
      { ...request, goal: "" },
      { ...request, planHash: "a".repeat(64) },
      { ...request, confirmed: true },
      { ...request, runId: randomUUID() },
    ];
    for (const body of invalid) {
      const res = await postPlan(env, body);
      expect(res.status, JSON.stringify(body).slice(0, 100)).toBe(400);
    }
  });

  it("refuses scope mismatches and unknown references with typed codes", async () => {
    const detail = await createWorkflow(env);
    const request = planRequestOf(env, detail);
    const outsider = (await createAgent(env.h, env.auth, { name: "Outsider", runtimeId: env.runtimeId })).agentId;
    const cases: [Record<string, unknown>, number, string][] = [
      [{ workflowId: randomUUID() }, 404, "WORKFLOW_NOT_FOUND"],
      [{ version: 9 }, 404, "WORKFLOW_VERSION_NOT_FOUND"],
      [{ projectId: env.otherProjectId }, 422, "RUN_SCOPE_MISMATCH"],
      [{ agentIds: [env.agentA] }, 422, "RUN_SCOPE_MISMATCH"],
      [{ agentIds: [env.agentA, env.agentB, outsider] }, 422, "RUN_SCOPE_MISMATCH"],
      [{ agentIds: [env.agentA, outsider] }, 422, "RUN_SCOPE_MISMATCH"],
    ];
    for (const [override, status, code] of cases) {
      const res = await postPlan(env, { ...request, ...override });
      expect([res.status, codeOf(res.body)], JSON.stringify(override)).toEqual([status, code]);
    }
  });

  it("reports blockers (start refused) and risks (start allowed) separately", async () => {
    const detail = await createWorkflow(env);
    const request = planRequestOf(env, detail);
    expect((await previewOf(env, request)).startable).toBe(true);

    expect((await command(env.h, env.auth, "agent.disable", { agentId: env.agentB })).status).toBe(200);
    const disabled = await previewOf(env, request);
    expect(disabled.startable).toBe(false);
    expect(disabled.blockers.map((b) => b.code)).toEqual(["agent_not_active"]);
    expect((await command(env.h, env.auth, "agent.enable", { agentId: env.agentB })).status).toBe(200);

    const status = await setStatus(env.h, env.auth, env.taskA, "cancelled");
    expect(status.status).toBe(200);
    const terminal = await previewOf(env, request);
    expect(terminal.blockers.map((b) => [b.code, b.nodeKey])).toEqual([["task_terminal", "build"]]);
    expect(terminal.nodes[0]?.readiness).toBe("blocked");
  });

  it("shows an agent without the declared role on the task as a blocker", async () => {
    const detail = await createWorkflow(env, {
      nodes: definition(env).nodes.map((node, i) => (i === 0 ? { ...node, agentRole: "reviewer" as const } : node)),
    });
    const plan = await previewOf(env, planRequestOf(env, detail));
    expect(plan.blockers.map((b) => [b.code, b.nodeKey])).toEqual([["agent_role_missing", "build"]]);
    expect(plan.startable).toBe(false);
  });

  it("a runtime that does not support or has no verified evidence for start, output or stop is a blocker; an unready one only a risk", async () => {
    const unsupported = seedRuntime(env.h, { capabilities: { stop: "unsupported" } });
    const unknown = seedRuntime(env.h, { capabilities: { output: "unknown" }, lifecycle: "unready" });
    const agentU = (await createAgent(env.h, env.auth, { name: "U", runtimeId: unsupported })).agentId;
    const agentK = (await createAgent(env.h, env.auth, { name: "K", runtimeId: unknown })).agentId;
    const taskU = (await createTask(env.h, env.auth, env.projectId, { ownerAgentId: agentU })).task.taskId;
    const taskK = (await createTask(env.h, env.auth, env.projectId, { ownerAgentId: agentK })).task.taskId;
    const detail = await createWorkflow(env, {
      nodes: [
        { key: "u", title: "U", taskId: taskU, agentId: agentU, agentRole: "owner", required: true },
        { key: "k", title: "K", taskId: taskK, agentId: agentK, agentRole: "owner", required: true },
      ],
      edges: [],
    });
    const plan = await previewOf(env, planRequestOf(env, detail, { agentIds: [agentU, agentK] }));
    expect(plan.blockers.map((b) => b.code)).toEqual(["runtime_capability_unknown", "runtime_capability_unsupported"]);
    expect(plan.risks.map((r) => r.code)).toEqual(["runtime_not_ready"]);
    expect(plan.startable).toBe(false);
  });

  it("a project without a granted workspace has a plan that cannot start: the grant is a blocker, not a risk", async () => {
    const detail = await createWorkflow(env, {
      projectId: env.otherProjectId,
      nodes: [{ key: "solo", title: "Solo", taskId: env.taskOther, agentId: env.agentA, agentRole: "owner", required: true }],
      edges: [],
    });
    const plan = await previewOf(env, planRequestOf(env, detail, { projectId: env.otherProjectId, agentIds: [env.agentA] }));
    expect(plan.permissions.workspace).toEqual({ state: "missing" });
    expect(plan.blockers.map((b) => b.code)).toEqual(["workspace_not_granted"]);
    expect(plan.risks.map((r) => r.code)).not.toContain("workspace_not_granted");
    expect(plan.startable).toBe(false);
  });

  it("criterion 3: an unsatisfied or failed prerequisite outside the workflow is shown with its cause and does not make the plan unstartable", async () => {
    const prerequisite = (await createTask(env.h, env.auth, env.projectId, { title: "Prerequisite", ownerAgentId: env.agentA })).task.taskId;
    expect((await addDependency(env.h, env.auth, prerequisite, env.taskB)).status).toBe(200);
    const detail = await createWorkflow(env, { edges: [] });
    const request = planRequestOf(env, detail);
    const waiting = await previewOf(env, request);
    const review = waiting.nodes.find((n) => n.key === "review");
    expect(review?.readiness).toBe("waiting");
    expect(review?.externalPrerequisites).toEqual([expect.objectContaining({ taskId: prerequisite, lifecycle: "unsatisfied" })]);
    expect(waiting.risks.map((r) => r.code)).toContain("node_waits_for_prerequisite");
    expect(waiting.startable).toBe(true);
    expect((await setStatus(env.h, env.auth, prerequisite, "running")).status).toBe(200);
    expect(ownerStatus(env.h, { taskId: prerequisite, to: "failed", source: "execution", reason: "exit code 2" }).ok).toBe(true);
    const failed = await previewOf(env, request);
    const blocked = failed.nodes.find((n) => n.key === "review");
    expect(blocked?.readiness).toBe("blocked");
    expect(blocked?.readinessReasons.join(" ")).toContain("failed");
    expect(failed.risks.map((r) => r.code)).toContain("node_blocked_by_prerequisite");
    expect(failed.nodes.find((n) => n.key === "build")?.readiness).toBe("ready");
  });

  it("merges a MOD-04 dependency between two nodes into the graph", async () => {
    expect((await addDependency(env.h, env.auth, env.taskA, env.taskB)).status).toBe(200);
    const detail = await createWorkflow(env, { edges: [] });
    const plan = await previewOf(env, planRequestOf(env, detail));
    expect(plan.edges).toEqual([{ from: "build", to: "review", source: "task_dependency" }]);
    expect(plan.nodes.find((n) => n.key === "review")?.stage).toBe(1);
  });
});
