import { describe, expect, it } from "vitest";
import {
  NODE_STATES,
  RUN_STATES,
  RUN_TERMINAL_STATES,
  type EvidenceRef,
  type PlanRequest,
  type PlanRuntime,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../../src/shared/contracts/index.js";
import { payloadHashOf } from "../../../src/server/application/canonicalJson.js";
import { checkDefinitionShape, describeCycle, effectiveGraph, findCycle, stagesOf } from "../../../src/server/domain/orchestration/graph.js";
import {
  buildPlanBody,
  planHashInput,
  type AgentFact,
  type PlanFacts,
  type TaskFact,
} from "../../../src/server/domain/orchestration/plan.js";
import {
  checkNodeTransition,
  checkRunTransition,
  isAllowedRunTransition,
  NODE_TRANSITIONS,
  RUN_TRANSITIONS,
  verifyCompletion,
  verifyNodeCompletion,
  type CompletionFacts,
} from "../../../src/server/domain/orchestration/stateMachine.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const node = (key: string, n: number, extra: Partial<WorkflowNode> = {}): WorkflowNode => ({
  key,
  title: `Node ${key}`,
  taskId: id(100 + n),
  agentId: id(200 + n),
  agentRole: "owner",
  required: true,
  ...extra,
});
const edge = (from: string, to: string): WorkflowEdge => ({ from, to });
const evidence = (status: EvidenceRef["status"] = "verified"): EvidenceRef => ({
  source: "orchestration",
  occurredAt: "2026-12-06T10:00:00.000Z",
  eventId: id(9),
  status,
});

describe("checkDefinitionShape", () => {
  it("accepts sequential and parallel structure", () => {
    expect(checkDefinitionShape([node("a", 1), node("b", 2), node("c", 3)], [edge("a", "b"), edge("a", "c")])).toEqual([]);
  });

  it("finds duplicate keys, shared tasks, unknown or self or repeated edges and a definition without a required node", () => {
    const codes = (nodes: WorkflowNode[], edges: WorkflowEdge[]) => checkDefinitionShape(nodes, edges).map((issue) => issue.code);
    expect(codes([node("a", 1), node("a", 2)], [])).toContain("duplicate_node_key");
    expect(codes([node("a", 1), node("b", 1, { taskId: node("a", 1).taskId })], [])).toContain("duplicate_task");
    expect(codes([node("a", 1)], [edge("a", "zzz")])).toContain("unknown_edge_node");
    expect(codes([node("a", 1)], [edge("a", "a")])).toContain("self_edge");
    expect(codes([node("a", 1), node("b", 2)], [edge("a", "b"), edge("a", "b")])).toContain("duplicate_edge");
    expect(codes([node("a", 1, { required: false })], [])).toContain("no_required_node");
  });

  it("allows 50 distinct agents and refuses 51, because a plan can confirm at most 50", () => {
    const many = (agents: number) => Array.from({ length: agents }, (_, i) => node(`n${i}`, i + 1, { agentId: id(1000 + i) }));
    expect(checkDefinitionShape(many(50), [])).toEqual([]);
    expect(checkDefinitionShape(many(51), []).map((issue) => issue.code)).toEqual(["too_many_agents"]);
    expect(checkDefinitionShape([...many(50), node("again", 99, { agentId: id(1000) })], [])).toEqual([]);
  });
});

describe("effectiveGraph, findCycle and stagesOf", () => {
  const nodes = [node("a", 1), node("b", 2), node("c", 3)];

  it("merges workflow edges with MOD-04 dependencies between the workflow's tasks and marks the source", () => {
    const graph = effectiveGraph(
      nodes,
      [edge("a", "b"), edge("b", "c")],
      [
        { predecessorTaskId: nodes[0]?.taskId ?? "", successorTaskId: nodes[1]?.taskId ?? "" },
        { predecessorTaskId: nodes[0]?.taskId ?? "", successorTaskId: nodes[2]?.taskId ?? "" },
      ],
    );
    expect(graph.edges).toEqual([
      { from: "a", to: "b", source: "both" },
      { from: "a", to: "c", source: "task_dependency" },
      { from: "b", to: "c", source: "workflow" },
    ]);
  });

  it("keeps a prerequisite outside the workflow as external and ignores a dependency of a task that is not a node", () => {
    const graph = effectiveGraph(
      nodes,
      [],
      [
        { predecessorTaskId: id(999), successorTaskId: nodes[0]?.taskId ?? "" },
        { predecessorTaskId: nodes[0]?.taskId ?? "", successorTaskId: id(998) },
      ],
    );
    expect(graph.edges).toEqual([]);
    expect(graph.external).toEqual([{ nodeKey: "a", taskId: id(999) }]);
  });

  it("finds a cycle that exists only in the union of the workflow's edges and a MOD-04 dependency", () => {
    const graph = effectiveGraph(nodes, [edge("a", "b")], [{ predecessorTaskId: nodes[1]?.taskId ?? "", successorTaskId: nodes[0]?.taskId ?? "" }]);
    expect(findCycle(["a", "b", "c"], graph.edges)).toEqual(["a", "b"]);
  });

  it("reports the path of a long cycle in order and deterministically, and none for a DAG or a disjoint graph", () => {
    const edges = [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("d", "b")];
    expect(findCycle(["d", "c", "b", "a"], edges)).toEqual(["b", "c", "d"]);
    expect(describeCycle(["b", "c", "d"])).toBe("b -> c -> d -> b");
    expect(findCycle(["a", "b", "c", "d"], [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d")])).toBeUndefined();
    expect(findCycle(["a", "b"], [])).toBeUndefined();
    expect(findCycle(["a"], [edge("a", "a")])).toEqual(["a"]);
  });

  it("puts nodes into layers by their longest path", () => {
    const stages = stagesOf(["a", "b", "c", "d"], [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d"), edge("a", "d")]);
    expect([...stages.entries()]).toEqual([["a", 0], ["b", 1], ["c", 1], ["d", 2]]);
    expect(() => stagesOf(["a", "b"], [edge("a", "b"), edge("b", "a")])).toThrow();
  });
});

describe("run state machine", () => {
  const sources = ["user", "scheduler", "approval", "runtime", "recovery"] as const;

  it("has exactly the transitions of docs/design/contracts.md and none out of a terminal state", () => {
    expect(RUN_TRANSITIONS.queued).toEqual(["planning", "running", "cancelled", "failed"]);
    expect(RUN_TRANSITIONS.planning).toEqual(["queued", "running", "awaiting_approval", "blocked", "cancelled", "failed"]);
    expect(RUN_TRANSITIONS.running).toEqual(["waiting", "awaiting_approval", "blocked", "paused", "completed", "failed", "cancelled"]);
    for (const state of ["waiting", "paused", "blocked", "awaiting_approval"] as const) {
      expect(RUN_TRANSITIONS[state]).toEqual(["running", "cancelled", "failed", "completed"]);
    }
    for (const state of RUN_TERMINAL_STATES) expect(RUN_TRANSITIONS[state]).toEqual([]);
    expect(Object.keys(RUN_TRANSITIONS).sort()).toEqual([...RUN_STATES].sort());
  });

  it("never lets a terminal run change state, whatever source and evidence are given", () => {
    for (const from of RUN_TERMINAL_STATES) {
      for (const to of RUN_STATES) {
        for (const source of sources) {
          expect(checkRunTransition({ from, to, source, evidence: [evidence()] }).ok, `${from} -> ${to}`).toBe(false);
        }
      }
    }
  });

  it("names the terminal state as the reason, not just a missing table entry", () => {
    for (const from of RUN_TERMINAL_STATES) {
      const verdict = checkRunTransition({ from, to: "running", source: "scheduler", evidence: [evidence()] });
      expect(verdict.ok ? "" : verdict.reason).toBe(`a ${from} run never changes state`);
    }
  });

  it("needs a source and at least one evidence item for every transition", () => {
    expect(checkRunTransition({ from: "queued", to: "running", source: "scheduler", evidence: [] }).ok).toBe(false);
    expect(checkRunTransition({ from: "queued", to: "running", source: "nobody" as never, evidence: [evidence()] }).ok).toBe(false);
    expect(checkRunTransition({ from: "queued", to: "running", source: "scheduler", evidence: [evidence()] }).ok).toBe(true);
  });

  it("creates a run only as queued and only from the user's confirmed start", () => {
    expect(checkRunTransition({ from: null, to: "queued", source: "user", evidence: [evidence()] }).ok).toBe(true);
    for (const to of RUN_STATES.filter((state) => state !== "queued")) {
      expect(checkRunTransition({ from: null, to, source: "user", evidence: [evidence()] }).ok, to).toBe(false);
    }
    expect(checkRunTransition({ from: null, to: "queued", source: "scheduler", evidence: [evidence()] }).ok).toBe(false);
  });

  it("refuses a transition that is not in the table", () => {
    expect(isAllowedRunTransition("queued", "paused")).toBe(false);
    expect(checkRunTransition({ from: "queued", to: "paused", source: "user", evidence: [evidence()] }).ok).toBe(false);
    expect(checkRunTransition({ from: "paused", to: "queued", source: "user", evidence: [evidence()] }).ok).toBe(false);
  });

  it("allows `completed` only with a proof that every required node is verified, and no 7a input can make one", () => {
    const withoutProof = checkRunTransition({ from: "running", to: "completed", source: "scheduler", evidence: [evidence()] });
    expect(withoutProof.ok).toBe(false);
    const states = RUN_STATES.filter((state) => RUN_TRANSITIONS[state].includes("completed"));
    for (const from of states) {
      expect(checkRunTransition({ from, to: "completed", source: "scheduler", evidence: [evidence()] }).ok, from).toBe(false);
    }
    const queuedNodes: CompletionFacts[] = ["a", "b"].map((key) => ({ key, required: true, state: "pending", evidence: [evidence()], acceptanceVerified: true }));
    expect(verifyCompletion(queuedNodes).ok).toBe(false);
    const verdict = verifyCompletion(queuedNodes.map((fact) => ({ ...fact, state: "completed" })));
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(checkRunTransition({ from: "running", to: "completed", source: "scheduler", evidence: [evidence()] }, verdict.proof).ok).toBe(true);
    }
  });

  it("verifies completion only from required nodes that are completed with verified evidence and verified acceptance", () => {
    const ok: CompletionFacts = { key: "a", required: true, state: "completed", evidence: [evidence()], acceptanceVerified: true };
    expect(verifyCompletion([ok]).ok).toBe(true);
    expect(verifyCompletion([ok, { ...ok, key: "opt", required: false, state: "failed" }]).ok).toBe(true);
    expect(verifyCompletion([]).ok).toBe(false);
    expect(verifyCompletion([{ ...ok, required: false }]).ok).toBe(false);
    expect(verifyCompletion([{ ...ok, state: "running" }]).ok).toBe(false);
    expect(verifyCompletion([{ ...ok, evidence: [evidence("pending")] }]).ok).toBe(false);
    expect(verifyCompletion([{ ...ok, evidence: [evidence("unknown")] }]).ok).toBe(false);
    expect(verifyCompletion([{ ...ok, evidence: [] }]).ok).toBe(false);
    expect(verifyCompletion([{ ...ok, acceptanceVerified: false }]).ok).toBe(false);
    expect(verifyCompletion([ok, { ...ok, key: "b", state: "paused" }]).ok).toBe(false);
  });

  it("applies the same rules to nodes: created pending, terminal never moves, completed needs verified evidence", () => {
    expect(checkNodeTransition({ from: null, to: "pending", source: "user", evidence: [evidence()] }).ok).toBe(true);
    expect(checkNodeTransition({ from: null, to: "running", source: "user", evidence: [evidence()] }).ok).toBe(false);
    for (const from of NODE_STATES.filter((state) => NODE_TRANSITIONS[state].length === 0)) {
      for (const to of NODE_STATES) expect(checkNodeTransition({ from, to, source: "scheduler", evidence: [evidence()] }).ok).toBe(false);
    }
    expect(checkNodeTransition({ from: "running", to: "completed", source: "runtime", evidence: [evidence("pending")] }).ok).toBe(false);
    const completion = verifyNodeCompletion({ attemptState: "completed", acceptanceVerified: true, acceptanceEvidence: [evidence()] });
    if (!completion.ok) throw new Error("fixture");
    expect(checkNodeTransition({ from: "running", to: "completed", source: "runtime", evidence: [evidence()] }).ok).toBe(false);
    expect(checkNodeTransition({ from: "running", to: "completed", source: "runtime", evidence: [evidence()] }, completion.proof).ok).toBe(true);
    expect(checkNodeTransition({ from: "pending", to: "running", source: "scheduler", evidence: [evidence()] }).ok).toBe(false);
    expect(NODE_TRANSITIONS.pending).toEqual(["queued", "cancelled", "blocked"]);
  });
});

describe("buildPlanBody and the plan hash", () => {
  const projectId = id(1);
  const workflowNodes = [node("build", 1), node("test", 2), node("docs", 3, { required: false })];
  const workflowEdges = [edge("build", "test")];
  const request: PlanRequest = {
    workflowId: id(5),
    version: 1,
    projectId,
    goal: "Ship it",
    agentIds: workflowNodes.map((n) => n.agentId),
    concurrencyLimit: 2,
    retryPolicy: { maxRetriesPerNode: 1 },
  };
  const readyRuntime: PlanRuntime = {
    runtimeId: "rt",
    found: true,
    lifecycle: "ready",
    capabilities: { start: "verified", output: "verified", stop: "verified" },
    evidence: [evidence()],
    configHash: "e".repeat(64),
  };

  function facts(overrides: Partial<PlanFacts> = {}): PlanFacts {
    const tasks = new Map<string, TaskFact>(
      workflowNodes.map((n) => [
        n.taskId,
        { taskId: n.taskId, projectId, title: `Task ${n.key}`, lifecycle: "pending", contentHash: "c".repeat(64), ownerAgentId: n.agentId, contributorAgentIds: [], reviewerAgentIds: [] },
      ]),
    );
    const agents = new Map<string, AgentFact>(
      workflowNodes.map((n) => [n.agentId, { agentId: n.agentId, name: `Agent ${n.key}`, lifecycle: "active", runtimeId: "rt", configHash: "d".repeat(64) }]),
    );
    return {
      request,
      workflow: { workflowId: request.workflowId, version: 1, name: "wf", contentHash: "a".repeat(64), projectId, archived: false, nodes: workflowNodes, edges: workflowEdges },
      projectArchived: false,
      tasks,
      dependencies: [],
      externalPrerequisites: new Map(),
      agents,
      runtimes: new Map([["rt", readyRuntime]]),
      grant: { state: "granted", grantId: id(77) },
      ...overrides,
    };
  }

  const hashOf = (f: PlanFacts) => payloadHashOf(planHashInput(buildPlanBody(f), f.request.agentIds));

  it("describes steps, stages, agents, permissions and is startable when nothing is wrong", () => {
    const body = buildPlanBody(facts());
    expect(body.startable).toBe(true);
    expect(body.blockers).toEqual([]);
    expect(body.nodes.map((n) => [n.key, n.stage, n.readiness])).toEqual([["build", 0, "ready"], ["test", 1, "waiting"], ["docs", 0, "ready"]]);
    expect(body.nodes[1]?.dependsOn).toEqual(["build"]);
    expect(body.policy).toEqual({ concurrencyLimit: 2, retryPolicy: { maxRetriesPerNode: 1 }, timeLimitMs: null });
    expect(body.permissions.workspace.state).toBe("granted");
    expect(body.permissions.requirements.every((entry) => entry.action === "write" && entry.actionClass === "normal")).toBe(true);
    expect(body.permissions.approvalRequiredActions).toEqual(["destructive", "outside_workspace"]);
  });

  it("is stable: same facts give the same hash, evidence timestamps do not change it, content does", () => {
    const base = hashOf(facts());
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOf(facts())).toBe(base);
    const reprobed: PlanRuntime = { ...readyRuntime, evidence: [{ ...evidence(), occurredAt: "2027-01-01T00:00:00.000Z", eventId: id(10) }] };
    expect(hashOf(facts({ runtimes: new Map([["rt", reprobed]]) }))).toBe(base);
    expect(hashOf(facts({ request: { ...request, goal: "Other goal" } }))).not.toBe(base);
    expect(hashOf(facts({ request: { ...request, concurrencyLimit: 3 } }))).not.toBe(base);
    expect(hashOf(facts({ request: { ...request, retryPolicy: { maxRetriesPerNode: 2 } } }))).not.toBe(base);
    expect(hashOf(facts({ request: { ...request, timeLimitMs: 120_000 } }))).not.toBe(base);
    expect(hashOf(facts({ request: { ...request, version: 2 } }))).toBe(base);
    expect(hashOf(facts({ workflow: { ...facts().workflow, contentHash: "b".repeat(64) } }))).not.toBe(base);
    expect(hashOf(facts({ runtimes: new Map([["rt", { ...readyRuntime, capabilities: { ...readyRuntime.capabilities, stop: "unknown" } }]]) }))).not.toBe(base);
    expect(hashOf(facts({ grant: { state: "missing" } }))).not.toBe(base);
    const reordered = { ...request, agentIds: [...request.agentIds].reverse() };
    expect(hashOf(facts({ request: reordered }))).toBe(base);
  });

  it("blocks on a cycle formed with a MOD-04 dependency and names the cycle", () => {
    const body = buildPlanBody(
      facts({ dependencies: [{ predecessorTaskId: workflowNodes[1]?.taskId ?? "", successorTaskId: workflowNodes[0]?.taskId ?? "" }] }),
    );
    expect(body.startable).toBe(false);
    const cycle = body.blockers.find((issue) => issue.code === "graph_cycle");
    expect(cycle?.message).toContain("build -> test -> build");
  });

  it("blocks on a missing or foreign or finished task and on agents that cannot run or have no role", () => {
    const f = facts();
    const tasks = new Map(f.tasks);
    tasks.delete(workflowNodes[0]?.taskId ?? "");
    const foreign = tasks.get(workflowNodes[1]?.taskId ?? "");
    if (foreign !== undefined) tasks.set(foreign.taskId, { ...foreign, projectId: id(2) });
    const docs = tasks.get(workflowNodes[2]?.taskId ?? "");
    if (docs !== undefined) tasks.set(docs.taskId, { ...docs, lifecycle: "failed", ownerAgentId: id(555) });
    const agents = new Map(f.agents);
    agents.delete(workflowNodes[0]?.agentId ?? "");
    const second = agents.get(workflowNodes[1]?.agentId ?? "");
    if (second !== undefined) agents.set(second.agentId, { ...second, lifecycle: "disabled" });
    const codes = buildPlanBody({ ...f, tasks, agents }).blockers.map((issue) => `${issue.code}:${issue.nodeKey ?? ""}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        "task_missing:build",
        "task_other_project:test",
        "task_terminal:docs",
        "agent_missing:build",
        "agent_not_active:test",
        "agent_role_missing:docs",
      ]),
    );
  });

  it("hashes what the agent and the task say and how the runtime is registered, so a change after the plan is a different plan", () => {
    const base = hashOf(facts());
    const f = facts();
    const firstAgent = f.workflow.nodes[0]?.agentId ?? "";
    const firstTask = f.workflow.nodes[0]?.taskId ?? "";
    const agents = new Map(f.agents);
    const agent = agents.get(firstAgent);
    if (agent !== undefined) agents.set(firstAgent, { ...agent, configHash: "f".repeat(64) });
    expect(hashOf(facts({ agents }))).not.toBe(base);
    const tasks = new Map(f.tasks);
    const task = tasks.get(firstTask);
    if (task !== undefined) tasks.set(firstTask, { ...task, contentHash: "f".repeat(64) });
    expect(hashOf(facts({ tasks }))).not.toBe(base);
    expect(hashOf(facts({ runtimes: new Map([["rt", { ...readyRuntime, configHash: "f".repeat(64) }]]) }))).not.toBe(base);
    const body = buildPlanBody(f);
    expect(body.agents.every((entry) => entry.configHash === "d".repeat(64))).toBe(true);
    expect(body.nodes.every((entry) => entry.taskContentHash === "c".repeat(64))).toBe(true);
    expect((planHashInput(body, f.request.agentIds) as { kind: string }).kind).toBe("agent-os/workflow-plan/v2");
  });

  it("blocks a task that already belongs to a run that has not ended", () => {
    const f = facts();
    const tasks = new Map(f.tasks);
    const task = tasks.get(workflowNodes[0]?.taskId ?? "");
    if (task !== undefined) tasks.set(task.taskId, { ...task, activeRunId: id(300) });
    const body = buildPlanBody({ ...f, tasks });
    expect(body.startable).toBe(false);
    expect(body.blockers.map((issue) => `${issue.code}:${issue.nodeKey}`)).toEqual(["task_in_active_run:build"]);
  });

  it("blocks a runtime that does not support or cannot show verified evidence for start, output or stop; only a runtime that is not ready is a risk", () => {
    const unsupported = buildPlanBody(
      facts({ runtimes: new Map([["rt", { ...readyRuntime, capabilities: { ...readyRuntime.capabilities, stop: "unsupported" } }]]) }),
    );
    expect(unsupported.startable).toBe(false);
    expect(unsupported.blockers.map((issue) => issue.code)).toEqual(["runtime_capability_unsupported"]);

    for (const name of ["start", "output", "stop"] as const) {
      const unknown = buildPlanBody(
        facts({ runtimes: new Map([["rt", { ...readyRuntime, capabilities: { ...readyRuntime.capabilities, [name]: "unknown" } }]]) }),
      );
      expect(unknown.startable, name).toBe(false);
      expect(unknown.blockers.map((issue) => issue.code), name).toEqual(["runtime_capability_unknown"]);
      expect(unknown.blockers[0]?.message, name).toContain(name);
    }

    const unready = buildPlanBody(facts({ runtimes: new Map([["rt", { ...readyRuntime, lifecycle: "unready" }]]) }));
    expect(unready.startable).toBe(true);
    expect(unready.risks.map((issue) => issue.code)).toEqual(["runtime_not_ready"]);

    const gone = buildPlanBody(facts({ runtimes: new Map() }));
    expect(gone.startable).toBe(false);
    expect(gone.blockers.map((issue) => issue.code)).toContain("runtime_not_found");
  });

  it("blocks a workspace grant that is missing or only pending; a granted one is no issue", () => {
    for (const state of ["missing", "pending"] as const) {
      const body = buildPlanBody(facts({ grant: { state } }));
      expect(body.startable, state).toBe(false);
      expect(body.blockers.map((issue) => issue.code), state).toEqual(["workspace_not_granted"]);
    }
    expect(buildPlanBody(facts()).blockers).toEqual([]);
  });

  it("reports a failed prerequisite outside the workflow as a blocked node (not a blocker of the start) and an unsatisfied one as waiting", () => {
    const f = facts();
    const buildTask = workflowNodes[0]?.taskId ?? "";
    const docsTask = workflowNodes[2]?.taskId ?? "";
    const body = buildPlanBody({
      ...f,
      dependencies: [
        { predecessorTaskId: id(900), successorTaskId: buildTask },
        { predecessorTaskId: id(901), successorTaskId: docsTask },
      ],
      externalPrerequisites: new Map([
        [id(900), { taskId: id(900), title: "Lib", lifecycle: "failed", reason: "prerequisite \"Lib\" failed" }],
        [id(901), { taskId: id(901), title: "Spec", lifecycle: "unsatisfied" }],
      ]),
    });
    expect(body.startable).toBe(true);
    const byKey = new Map(body.nodes.map((n) => [n.key, n]));
    expect(byKey.get("build")?.readiness).toBe("blocked");
    expect(byKey.get("build")?.readinessReasons).toContain("prerequisite \"Lib\" failed");
    expect(byKey.get("docs")?.readiness).toBe("waiting");
    expect(body.risks.map((issue) => issue.code).sort()).toEqual(["node_blocked_by_prerequisite", "node_waits_for_prerequisite"]);
  });

  it("ignores a satisfied prerequisite outside the workflow: no risk, no waiting, nothing listed", () => {
    const f = facts();
    const buildTask = workflowNodes[0]?.taskId ?? "";
    const body = buildPlanBody({
      ...f,
      dependencies: [{ predecessorTaskId: id(902), successorTaskId: buildTask }],
      externalPrerequisites: new Map([[id(902), { taskId: id(902), title: "Done", lifecycle: "satisfied" }]]),
    });
    const build = body.nodes.find((n) => n.key === "build");
    expect(build?.readiness).toBe("ready");
    expect(build?.readinessReasons).toEqual([]);
    expect(build?.externalPrerequisites).toEqual([]);
    expect(body.risks).toEqual([]);
  });

  it("blocks an archived definition or project", () => {
    expect(buildPlanBody(facts({ workflow: { ...facts().workflow, archived: true } })).blockers.map((i) => i.code)).toContain("definition_archived");
    expect(buildPlanBody(facts({ projectArchived: true })).blockers.map((i) => i.code)).toContain("project_archived");
  });
});
