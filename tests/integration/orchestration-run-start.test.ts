import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  runDetailSchema,
  runSnapshotSchema,
  type ApiResult,
  type PlanRequest,
  type RunDetail,
  type RunList,
  type RunSnapshot,
  type WorkflowDetail,
} from "../../src/shared/contracts/index.js";
import { getProject, saveProject } from "../../src/server/infrastructure/sqlite/projectRepository.js";
import { payloadHashOf } from "../../src/server/application/canonicalJson.js";
import { command, get } from "./helpers/agentsKit.js";
import {
  createWorkflow,
  definition,
  omit,
  planRequestOf,
  previewOf,
  setupOrchestration,
  startPayload,
  type OrchEnv,
} from "./helpers/orchestrationKit.js";

let env: OrchEnv;

beforeEach(async () => {
  env = await setupOrchestration();
});

afterEach(async () => {
  await env.close();
});

const start = (payload: unknown, commandId?: string) => command(env.h, env.auth, "workflow.run.start", payload, commandId);
const one = (sql: string) => (env.h.container.db.prepare(sql).get() as { n: number }).n;
const counts = () => ({
  snapshots: one("SELECT COUNT(*) AS n FROM run_snapshots"),
  runs: one("SELECT COUNT(*) AS n FROM runs"),
  nodes: one("SELECT COUNT(*) AS n FROM run_nodes"),
  runHistory: one("SELECT COUNT(*) AS n FROM run_state_history"),
  nodeHistory: one("SELECT COUNT(*) AS n FROM run_node_state_history"),
  agentSnapshots: one("SELECT COUNT(*) AS n FROM agent_snapshots"),
  events: env.h.container.journal.latestSeq(),
});
const codeOf = (body: ApiResult<unknown>) => (body.ok ? "ok" : body.error.code);
const dataOf = <T>(body: ApiResult<unknown>): T => {
  if (!body.ok) throw new Error(`failure ${body.error.code}: ${body.error.message}`);
  return body.data as T;
};

async function prepared(overrides: Partial<PlanRequest> = {}) {
  const detail = await createWorkflow(env);
  const request = planRequestOf(env, detail, overrides);
  const plan = await previewOf(env, request);
  return { detail, request, plan, payload: startPayload(request, plan.planHash) };
}

describe("workflow.run.start (criterion 1 of 7a: a confirmed, hashed plan becomes a queued run)", () => {
  it("creates one run, one snapshot and one node per step, all in their initial state, and nothing is dispatched", async () => {
    const { detail, request, plan, payload } = await prepared();
    const before = counts();
    const res = await start(payload);
    expect(res.status).toBe(200);
    const run = runDetailSchema.parse(dataOf<RunDetail>(res.body));
    expect(run.run).toMatchObject({
      workflowId: detail.workflow.workflowId,
      workflowVersion: 1,
      projectId: env.projectId,
      status: "queued",
      goal: request.goal,
      concurrencyLimit: 2,
      retryPolicy: { maxRetriesPerNode: 1 },
      timeLimitMs: null,
      planHash: plan.planHash,
    });
    expect(run.run.runId).not.toBe(run.run.snapshotId);
    expect(run.run.runId).not.toBe(detail.workflow.workflowId);
    expect(run.nodes.map((n) => [n.key, n.state, n.dependsOn, n.required])).toEqual([
      ["build", "pending", [], true],
      ["review", "pending", ["build"], true],
    ]);
    expect(run.history).toHaveLength(1);
    expect(run.history[0]).toMatchObject({ step: 1, from: null, to: "queued", source: "user" });
    expect(run.history[0]?.evidence.every((e) => e.status === "verified" && e.eventId !== undefined)).toBe(true);
    expect(run.run.evidence[0]?.eventId).toBe(run.history[0]?.eventId);
    expect(counts()).toEqual({
      snapshots: before.snapshots + 1,
      runs: before.runs + 1,
      nodes: before.nodes + 2,
      runHistory: before.runHistory + 1,
      nodeHistory: before.nodeHistory + 2,
      agentSnapshots: before.agentSnapshots + 2,
      events: counts().events,
    });
    const events = env.h.container.journal.readAfter(before.events, 5000);
    expect(events.filter((e) => e.eventType === "RunStarted")).toHaveLength(1);
    expect(events.filter((e) => e.eventType === "AgentSnapshotCreated")).toHaveLength(2);
    const sessions = one("SELECT COUNT(*) AS n FROM sessions");
    expect(sessions).toBe(0);
    expect(one("SELECT COUNT(*) AS n FROM approvals")).toBe(0);
    expect(one("SELECT COUNT(*) AS n FROM run_state_history WHERE to_state <> 'queued'")).toBe(0);
  });

  it("captures the definition, graph, agent snapshots, capability evidence, permissions, policy and confirmation", async () => {
    const { payload, detail } = await prepared({ timeLimitMs: 3_600_000 });
    const run = dataOf<RunDetail>((await start(payload)).body);
    const snapshot = runSnapshotSchema.parse(
      dataOf<RunSnapshot>((await get(env.h, env.auth, `/api/runs/${run.run.runId}/snapshot`)).body),
    );
    expect(snapshot.content.definition).toMatchObject({ workflowId: detail.workflow.workflowId, version: 1, contentHash: detail.latest.contentHash });
    expect(snapshot.content.definition.nodes).toEqual(detail.latest.nodes);
    expect(snapshot.content.dependencyGraph.edges).toEqual([{ from: "build", to: "review", source: "workflow" }]);
    expect(snapshot.content.dependencyGraph.nodes.map((n) => [n.key, n.stage])).toEqual([["build", 0], ["review", 1]]);
    expect(snapshot.content.dependencyGraph.nodes.every((n) => /^[0-9a-f]{64}$/.test(n.taskContentHash))).toBe(true);
    expect(snapshot.content.agents.every((a) => /^[0-9a-f]{64}$/.test(a.configHash))).toBe(true);
    expect(snapshot.content.agents.map((a) => a.agentId).sort()).toEqual([env.agentA, env.agentB].sort());
    const stored = env.h.container.db.prepare("SELECT snapshot_id FROM agent_snapshots WHERE agent_id = ?").all(env.agentA) as { snapshot_id: string }[];
    expect(stored.map((s) => s.snapshot_id)).toContain(snapshot.content.agents.find((a) => a.agentId === env.agentA)?.agentSnapshotId);
    const captured = env.h.container.db
      .prepare("SELECT agent_id, runtime_evidence_json FROM agent_snapshots WHERE snapshot_id = ?")
      .get(snapshot.content.agents.find((a) => a.agentId === env.agentA)?.agentSnapshotId) as { agent_id: string; runtime_evidence_json: string };
    const runtimeEvidence = JSON.parse(captured.runtime_evidence_json) as { status: string }[];
    expect(runtimeEvidence.length).toBeGreaterThan(0);
    expect(runtimeEvidence.every((item) => item.status === "verified")).toBe(true);
    expect(snapshot.content.capabilityEvidence[0]?.evidence.length).toBe(runtimeEvidence.length);
    expect(snapshot.content.capabilityEvidence[0]?.capabilities).toEqual({ start: "verified", output: "verified", stop: "verified" });
    expect(snapshot.content.permissions.workspace).toEqual({ state: "granted", grantId: env.grantId });
    expect(snapshot.content.policy).toEqual({ concurrencyLimit: 2, retryPolicy: { maxRetriesPerNode: 1 }, timeLimitMs: 3_600_000 });
    expect(snapshot.content.confirmation).toMatchObject({ confirmed: true, planHash: snapshot.planHash });
    expect(snapshot.content.confirmation.confirmedAt).toBe(run.run.confirmedAt);
    expect(snapshot.planHash).toBe(payload.planHash);
    const nodeRows = env.h.container.db.prepare("SELECT agent_snapshot_id FROM run_nodes WHERE run_id = ?").all(run.run.runId) as { agent_snapshot_id: string }[];
    expect(nodeRows.map((r) => r.agent_snapshot_id).sort()).toEqual(snapshot.content.agents.map((a) => a.agentSnapshotId).sort());
  });

  it("keeps an optional step optional, and hashes the snapshot content separately from the plan", async () => {
    const base = definition(env);
    const nodes = base.nodes.map((n) => (n.key === "review" ? { ...n, required: false } : n));
    const detail = await createWorkflow(env, { nodes });
    const request = planRequestOf(env, detail);
    const plan = await previewOf(env, request);
    const run = dataOf<RunDetail>((await start(startPayload(request, plan.planHash))).body);
    expect(run.nodes.map((n) => [n.key, n.required])).toEqual([["build", true], ["review", false]]);
    const snapshot = runSnapshotSchema.parse(
      dataOf<RunSnapshot>((await get(env.h, env.auth, `/api/runs/${run.run.runId}/snapshot`)).body),
    );
    expect(snapshot.contentHash).toBe(payloadHashOf(snapshot.content));
    expect(snapshot.contentHash).not.toBe(snapshot.planHash);
    expect(snapshot.content.definition.nodes.map((n) => n.required)).toEqual([true, false]);
  });

  it("is readable through GET /api/runs, /api/runs/:id and filters by state, project and workflow", async () => {
    const { payload, detail } = await prepared();
    const run = dataOf<RunDetail>((await start(payload)).body);
    const read = dataOf<RunDetail>((await get(env.h, env.auth, `/api/runs/${run.run.runId}`)).body);
    expect(read).toEqual(run);
    const queued = (await get(env.h, env.auth, "/api/runs?status=queued")).body as { ok: true; data: RunList };
    expect(queued.data.runs.map((r) => r.runId)).toEqual([run.run.runId]);
    const running = (await get(env.h, env.auth, "/api/runs?status=running")).body as { ok: true; data: RunList };
    expect(running.data.runs).toEqual([]);
    const byWorkflow = (await get(env.h, env.auth, `/api/runs?workflowId=${detail.workflow.workflowId}&projectId=${env.projectId}`)).body as {
      ok: true;
      data: RunList;
    };
    expect(byWorkflow.data.runs).toHaveLength(1);
    expect(codeOf((await get(env.h, env.auth, `/api/runs/${randomUUID()}`)).body)).toBe("RUN_NOT_FOUND");
    expect(codeOf((await get(env.h, env.auth, `/api/runs/${randomUUID()}/snapshot`)).body)).toBe("RUN_NOT_FOUND");
    expect((await get(env.h, env.auth, "/api/runs/nope")).status).toBe(400);
    for (const query of ["limit=201", "status=done", "cursor=-1", "unknown=1", "workflowId=x"]) {
      expect((await get(env.h, env.auth, `/api/runs?${query}`)).status, query).toBe(400);
    }
  });

  it("pages runs with a cursor", async () => {
    const { payload } = await prepared();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const runId = dataOf<RunDetail>((await start(payload)).body).run.runId;
      ids.push(runId);
      dataOf<RunDetail>((await command(env.h, env.auth, "workflow.run.cancel", { runId })).body);
    }
    const first = (await get(env.h, env.auth, "/api/runs?limit=2")).body as { ok: true; data: RunList };
    expect(first.data.runs.map((r) => r.runId)).toEqual([ids[2], ids[1]]);
    const second = (await get(env.h, env.auth, `/api/runs?limit=2&cursor=${first.data.nextCursor}`)).body as { ok: true; data: RunList };
    expect(second.data.runs.map((r) => r.runId)).toEqual([ids[0]]);
    expect(second.data.nextCursor).toBeUndefined();
  });
});

describe("criterion 2: no confirmation, no run", () => {
  it("never starts without an explicit confirmed:true, whatever else is correct", async () => {
    const { payload } = await prepared();
    const before = counts();
    const refused = await start({ ...payload, confirmed: false });
    expect(refused.status).toBe(422);
    expect(codeOf(refused.body)).toBe("RUN_CONFIRMATION_REQUIRED");
    const omitted = omit(payload, "confirmed");
    for (const body of [omitted, { ...payload, confirmed: "true" }, { ...payload, confirmed: 1 }, { ...payload, confirmed: null }]) {
      expect((await start(body)).status).toBe(400);
    }
    expect(counts()).toEqual(before);
  });

  it("never fills in the concurrency, retry or agent confirmation the user did not give", async () => {
    const { payload } = await prepared();
    const before = counts();
    const noConcurrency = omit(payload, "concurrencyLimit");
    const noRetry = omit(payload, "retryPolicy");
    const noAgents = omit(payload, "agentIds");
    const noHash = omit(payload, "planHash");
    for (const body of [noConcurrency, noRetry, noAgents, noHash, { ...payload, concurrencyLimit: 17 }, { ...payload, concurrencyLimit: 0 }]) {
      expect((await start(body)).status).toBe(400);
    }
    expect(counts()).toEqual(before);
  });

  it("the plan endpoint on its own never confirms: previewing leaves no run and no run policy", async () => {
    const seeded = counts().agentSnapshots;
    await prepared();
    expect(counts()).toMatchObject({ runs: 0, snapshots: 0, nodes: 0, runHistory: 0, agentSnapshots: seeded });
    expect(one("SELECT COUNT(*) AS n FROM approvals")).toBe(0);
  });
});

describe("the plan hash binds the confirmation", () => {
  it("refuses a forged, stale or differently-parameterized hash with PLAN_CHANGED and writes nothing", async () => {
    const { payload, request } = await prepared();
    const before = counts();
    const other = (await previewOf(env, { ...request, concurrencyLimit: 3 })).planHash;
    for (const planHash of ["a".repeat(64), "0".repeat(64), other]) {
      const res = await start({ ...payload, planHash });
      expect([res.status, codeOf(res.body)]).toEqual([409, "PLAN_CHANGED"]);
    }
    const asShown = await start({ ...payload, concurrencyLimit: 3 });
    expect(codeOf(asShown.body)).toBe("PLAN_CHANGED");
    const swappedGoal = await start({ ...payload, goal: "A different goal than the one confirmed" });
    expect(codeOf(swappedGoal.body)).toBe("PLAN_CHANGED");
    for (const planHash of ["short", "A".repeat(64), "g".repeat(64), 123, null]) {
      expect((await start({ ...payload, planHash })).status).toBe(400);
    }
    expect(counts()).toEqual(before);
  });

  it("a plan confirmed before the world changed is refused after: task, agent and definition edits all invalidate it", async () => {
    const { payload, detail } = await prepared();
    const updatedAt = (env.h.container.db.prepare("SELECT updated_at FROM tasks WHERE task_id = ?").get(env.taskB) as { updated_at: string }).updated_at;
    await command(env.h, env.auth, "task.update", { taskId: env.taskB, expectedUpdatedAt: updatedAt, title: "Changed after review" });
    expect(codeOf((await start(payload)).body)).toBe("PLAN_CHANGED");
    const fresh = await previewOf(env, planRequestOf(env, detail));
    expect(fresh.planHash).not.toBe(payload.planHash);

    await command(env.h, env.auth, "workflow.update", {
      ...omit(definition(env, { goal: "Edited" }), "projectId"),
      workflowId: detail.workflow.workflowId,
      expectedVersion: 1,
    });
    const v1 = await start({ ...payload, planHash: fresh.planHash });
    expect(codeOf(v1.body)).toBe("ok");
    expect(dataOf<RunDetail>(v1.body).run.workflowVersion).toBe(1);
  });

  it("each run is refused for the state of the moment: archived workflow, blockers and mismatched scope write nothing", async () => {
    const { payload, request, detail } = await prepared();
    const before = omit(counts(), "events");
    expect(codeOf((await start({ ...payload, projectId: env.otherProjectId })).body)).toBe("RUN_SCOPE_MISMATCH");
    expect(codeOf((await start({ ...payload, agentIds: [env.agentA] })).body)).toBe("RUN_SCOPE_MISMATCH");
    expect(codeOf((await start({ ...payload, workflowId: randomUUID() })).body)).toBe("WORKFLOW_NOT_FOUND");
    expect(codeOf((await start({ ...payload, version: 4 })).body)).toBe("WORKFLOW_VERSION_NOT_FOUND");
    await command(env.h, env.auth, "agent.disable", { agentId: env.agentA });
    const blockedPlan = await previewOf(env, request);
    expect(blockedPlan.startable).toBe(false);
    const blocked = await start({ ...payload, planHash: blockedPlan.planHash });
    expect([blocked.status, codeOf(blocked.body)]).toEqual([409, "PLAN_NOT_STARTABLE"]);
    expect(blocked.body.ok ? "" : blocked.body.error.message).toContain("agent_not_active");
    await command(env.h, env.auth, "agent.enable", { agentId: env.agentA });
    await command(env.h, env.auth, "workflow.archive", { workflowId: detail.workflow.workflowId });
    const archivedPlan = await previewOf(env, request);
    expect(archivedPlan.blockers.map((b) => b.code)).toContain("definition_archived");
    expect(codeOf((await start({ ...payload, planHash: archivedPlan.planHash })).body)).toBe("PLAN_NOT_STARTABLE");
    expect(omit(counts(), "events")).toEqual(before);
    expect(env.h.container.journal.readAfter(0, 5000).some((e) => e.eventType === "RunStarted")).toBe(false);
  });
});

describe("an archived project", () => {
  it("makes the plan unstartable and the start refused, writing nothing", async () => {
    const { payload, request } = await prepared();
    const before = omit(counts(), "events");
    const current = getProject(env.h.container.db, env.projectId);
    if (current === undefined) throw new Error("project missing");
    saveProject(env.h.container.db, {
      project: { ...current, lifecycle: "archived", updatedAt: "2099-01-01T00:00:00.000Z" },
      searchText: "",
      archivedAt: "2099-01-01T00:00:00.000Z",
    });
    const plan = await previewOf(env, request);
    expect(plan.startable).toBe(false);
    expect(plan.blockers.map((b) => b.code)).toContain("project_archived");
    expect(codeOf((await start({ ...payload, planHash: plan.planHash })).body)).toBe("PLAN_NOT_STARTABLE");
    expect(omit(counts(), "events")).toEqual(before);
  });
});

describe("the browser cannot choose what the server owns", () => {
  it("rejects runId, snapshotId, state, status, confirmedAt, evidence and every other unknown field", async () => {
    const { payload } = await prepared();
    const before = counts();
    for (const extra of [
      { runId: randomUUID() },
      { snapshotId: randomUUID() },
      { agentSnapshotIds: [randomUUID()] },
      { state: "running" },
      { status: "completed" },
      { confirmedAt: "2026-12-06T00:00:00.000Z" },
      { createdAt: "2026-12-06T00:00:00.000Z" },
      { evidence: [{ source: "x", occurredAt: "2026-12-06T00:00:00.000Z", status: "verified" }] },
      { nodes: [] },
      { source: "scheduler" },
    ]) {
      const res = await start({ ...payload, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(codeOf(res.body)).toBe("VALIDATION_FAILED");
      expect(res.body.ok ? "" : res.body.error.message).toBe("Validation failed: payload (unrecognized_keys)");
    }
    expect(counts()).toEqual(before);
  });

  it("exposes no route that writes a run, a snapshot or a state: only the named commands do", async () => {
    const { payload } = await prepared();
    const runId = dataOf<RunDetail>((await start(payload)).body).run.runId;
    for (const [method, url] of [
      ["POST", "/api/runs"],
      ["PUT", `/api/runs/${runId}`],
      ["PATCH", `/api/runs/${runId}`],
      ["DELETE", `/api/runs/${runId}`],
      ["POST", `/api/runs/${runId}/state`],
      ["POST", `/api/runs/${runId}/snapshot`],
      ["PUT", `/api/workflows/${randomUUID()}`],
      ["DELETE", `/api/workflows/${randomUUID()}`],
    ] as const) {
      const res = await env.h.app.inject({
        method,
        url,
        headers: { host: `127.0.0.1:4321`, cookie: env.auth.cookie, "x-csrf-token": env.auth.csrf, "content-type": "application/json" },
        payload: "{}",
      });
      expect(res.statusCode, `${method} ${url}`).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, `${method} ${url}`).toBeLessThan(500);
    }
    expect(counts().runs).toBe(1);
  });

  it("completed is unreachable through any command: the run is queued and stays so", async () => {
    const { payload } = await prepared();
    const run = dataOf<RunDetail>((await start(payload)).body);
    for (const operation of ["workflow.run.complete", "workflow.run.setState", "workflow.node.complete"]) {
      const res = await command(env.h, env.auth, operation, { runId: run.run.runId, state: "completed" });
      expect(res.status, operation).toBe(404);
    }
    const read = dataOf<RunDetail>((await get(env.h, env.auth, `/api/runs/${run.run.runId}`)).body);
    expect(read.run.status).toBe("queued");
    expect(read.history).toHaveLength(1);
  });
});

describe("replay and idempotency", () => {
  it("the same commandId returns the same run without writing again; another payload is COMMAND_ID_REUSED", async () => {
    const { payload } = await prepared();
    const commandId = randomUUID();
    const first = await start(payload, commandId);
    const afterFirst = counts();
    const replay = await start(payload, commandId);
    expect(replay.status).toBe(200);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect(counts()).toEqual(afterFirst);
    const different = await start({ ...payload, concurrencyLimit: 3 }, commandId);
    expect([different.status, codeOf(different.body)]).toEqual([409, "COMMAND_ID_REUSED"]);
    const reconfirmed = await start({ ...payload, confirmed: false }, commandId);
    expect([reconfirmed.status, codeOf(reconfirmed.body)]).toEqual([409, "COMMAND_ID_REUSED"]);
    expect(counts()).toEqual(afterFirst);
  });

  it("a refused start is stored too: replaying it does not run it again after the world changed", async () => {
    const { payload } = await prepared();
    const commandId = randomUUID();
    const refused = await start({ ...payload, confirmed: false }, commandId);
    expect(codeOf(refused.body)).toBe("RUN_CONFIRMATION_REQUIRED");
    const replay = await start({ ...payload, confirmed: false }, commandId);
    expect(replay.body).toEqual(refused.body);
    expect(counts().runs).toBe(0);
  });

  it("a new commandId is a new, separately confirmed run, but only once the first run no longer holds the tasks", async () => {
    const { payload } = await prepared();
    const a = dataOf<RunDetail>((await start(payload)).body);
    dataOf<RunDetail>((await command(env.h, env.auth, "workflow.run.cancel", { runId: a.run.runId })).body);
    const b = dataOf<RunDetail>((await start(payload)).body);
    expect(a.run.runId).not.toBe(b.run.runId);
    expect(a.run.snapshotId).not.toBe(b.run.snapshotId);
    expect(counts().runs).toBe(2);
  });
});

describe("criterion 4: editing the definition after a run started", () => {
  it("run R keeps its snapshot; a new run uses the edited definition after its own confirmation", async () => {
    const { payload, detail } = await prepared();
    const r = dataOf<RunDetail>((await start(payload)).body);
    const snapshotBefore = (await get(env.h, env.auth, `/api/runs/${r.run.runId}/snapshot`)).body;
    const nodes = definition(env).nodes.map((node, i) => (i === 0 ? { ...node, title: "Build everything" } : node));
    const updated = dataOf<WorkflowDetail>(
      (
        await command(env.h, env.auth, "workflow.update", {
          ...omit(definition(env, { name: "Edited", goal: "A new goal", nodes }), "projectId"),
          workflowId: detail.workflow.workflowId,
          expectedVersion: 1,
        })
      ).body,
    );
    expect(updated.workflow.latestVersion).toBe(2);
    const read = dataOf<RunDetail>((await get(env.h, env.auth, `/api/runs/${r.run.runId}`)).body);
    expect(read.run.workflowVersion).toBe(1);
    expect(read.nodes.map((n) => n.title)).toEqual(["Build", "Review"]);
    expect((await get(env.h, env.auth, `/api/runs/${r.run.runId}/snapshot`)).body).toEqual(snapshotBefore);
    dataOf<RunDetail>((await command(env.h, env.auth, "workflow.run.cancel", { runId: r.run.runId })).body);

    const request2 = planRequestOf(env, updated);
    expect(request2.version).toBe(2);
    const stale = await start({ ...payload, version: 2 });
    expect(codeOf(stale.body)).toBe("PLAN_CHANGED");
    const plan2 = await previewOf(env, request2);
    const r2 = dataOf<RunDetail>((await start(startPayload(request2, plan2.planHash))).body);
    expect(r2.run.workflowVersion).toBe(2);
    expect(r2.nodes.map((n) => n.title)).toEqual(["Build everything", "Review"]);
    const snapshot2 = dataOf<RunSnapshot>((await get(env.h, env.auth, `/api/runs/${r2.run.runId}/snapshot`)).body);
    expect(snapshot2.content.definition.name).toBe("Edited");
    expect(snapshot2.content.definition.goal).toBe("A new goal");
  });

  it("later edits of an agent or archiving the workflow never change a run's agent snapshots or snapshot", async () => {
    const { payload, detail } = await prepared();
    const r = dataOf<RunDetail>((await start(payload)).body);
    const before = (await get(env.h, env.auth, `/api/runs/${r.run.runId}/snapshot`)).body;
    const agent = env.h.container.db.prepare("SELECT updated_at FROM agents WHERE agent_id = ?").get(env.agentA) as { updated_at: string };
    const renamed = await command(env.h, env.auth, "agent.update", {
      agentId: env.agentA,
      expectedUpdatedAt: agent.updated_at,
      changes: { name: "Renamed agent", instructions: "Completely different instructions" },
    });
    expect(renamed.status).toBe(200);
    await command(env.h, env.auth, "workflow.archive", { workflowId: detail.workflow.workflowId });
    expect((await get(env.h, env.auth, `/api/runs/${r.run.runId}/snapshot`)).body).toEqual(before);
    const stored = env.h.container.db
      .prepare("SELECT name, instructions FROM agent_snapshots WHERE snapshot_id = ?")
      .get(r.nodes[0]?.agentSnapshotId) as { name: string; instructions: string };
    expect(stored.name).toBe("Agent A");
    expect(stored.instructions).not.toContain("Completely different");
    expect((await get(env.h, env.auth, `/api/runs/${r.run.runId}`)).status).toBe(200);
  });
});

describe("atomicity, events and error hygiene", () => {
  it("a failure while writing rolls back run, snapshot, agent snapshots, nodes, history and events together", async () => {
    const { payload } = await prepared();
    const db = env.h.container.db;
    const before = counts();
    db.exec("CREATE TRIGGER boom BEFORE INSERT ON run_node_state_history BEGIN SELECT RAISE(ABORT, 'secret-detail-boom'); END");
    const res = await start(payload);
    db.exec("DROP TRIGGER boom");
    expect(res.status).toBe(500);
    expect(codeOf(res.body)).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(res.body)).not.toContain("secret-detail-boom");
    expect(counts()).toEqual(before);
    const retried = await start(payload, undefined);
    expect(retried.status).toBe(200);
  });

  it("publishes RunStarted only after the commit: the rows already exist when a listener sees it; a refusal publishes nothing", async () => {
    const { payload } = await prepared();
    const seen: { type: string; runExists: boolean; nodesExist: boolean }[] = [];
    env.h.container.bus.subscribe((event) => {
      if (event.entityType === "run") {
        const db = env.h.container.db;
        seen.push({
          type: event.eventType,
          runExists: db.prepare("SELECT 1 FROM runs WHERE run_id = ?").get(event.entityId) !== undefined,
          nodesExist: db.prepare("SELECT 1 FROM run_node_state_history h JOIN run_nodes n ON n.node_id = h.node_id WHERE n.run_id = ?").get(event.entityId) !== undefined,
        });
      }
    });
    await start({ ...payload, confirmed: false });
    await start({ ...payload, planHash: "a".repeat(64) });
    expect(seen).toEqual([]);
    await start(payload);
    expect(seen).toEqual([{ type: "RunStarted", runExists: true, nodesExist: true }]);
  });

  it("events carry ids and counts only: no goal, node title or instruction text", async () => {
    const { payload } = await prepared();
    const before = env.h.container.journal.latestSeq();
    await start(payload);
    const text = JSON.stringify(env.h.container.journal.readAfter(before, 5000).filter((e) => e.entityType === "run"));
    for (const secret of ["Run it for real", "Ship the release", "Build", "Be thorough"]) expect(text).not.toContain(secret);
  });

  it("failure envelopes contain no stack, file path or SQL", async () => {
    const { payload } = await prepared();
    const bodies: unknown[] = [];
    for (const body of [
      { ...payload, confirmed: false },
      { ...payload, planHash: "a".repeat(64) },
      { ...payload, workflowId: randomUUID() },
      { ...payload, projectId: env.otherProjectId },
      { ...payload, runId: randomUUID() },
    ]) {
      bodies.push((await start(body)).body);
    }
    bodies.push((await get(env.h, env.auth, `/api/runs/${randomUUID()}`)).body);
    bodies.push((await get(env.h, env.auth, "/api/workflows/zzz")).body);
    for (const body of bodies) {
      const text = JSON.stringify(body);
      expect(text).not.toMatch(/\bat [^"]*\(.*:\d+:\d+\)/);
      expect(text).not.toMatch(/node_modules|\/mnt\/|\/home\/|\.ts:|SELECT |INSERT |SqliteError|run_state_history/);
    }
  });
});
