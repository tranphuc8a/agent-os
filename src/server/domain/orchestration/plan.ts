import {
  type AgentRole,
  type PlanAgent,
  type PlanIssue,
  type PlanNode,
  type PlanPermissions,
  type PlanPreview,
  type PlanRuntime,
  type PlanRequest,
  type TaskLifecycle,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkspaceAction,
  type DependencyLifecycle,
} from "../../../shared/contracts/index.js";
import { classOf, type ActionClass } from "../permissions/actions.js";
import { describeCycle, effectiveGraph, findCycle, stagesOf, type TaskDependency } from "./graph.js";

export type TaskFact = {
  taskId: string;
  projectId: string;
  title: string;
  lifecycle: TaskLifecycle;
  /** Fingerprint of everything the task says that an agent would act on (computed by the application layer). */
  contentHash: string;
  /** The run that holds the task and has not ended, if any: a task is in at most one such run. */
  activeRunId?: string;
  /** An earlier run of the task was abandoned and a process of it was never proven stopped (the run that was). */
  unverifiedProcessRunId?: string;
  ownerAgentId?: string;
  contributorAgentIds: readonly string[];
  reviewerAgentIds: readonly string[];
};

export type AgentFact = {
  agentId: string;
  name: string;
  lifecycle: string;
  runtimeId: string;
  /** Fingerprint of the whole configuration a run would capture (computed by the application layer). */
  configHash: string;
};

export type ExternalPrerequisiteFact = { taskId: string; title: string; lifecycle: DependencyLifecycle; reason?: string };

/** Everything the plan is computed from; the application reads it in one transaction, this module only reasons about it. */
export type PlanFacts = {
  request: PlanRequest;
  workflow: {
    workflowId: string;
    version: number;
    name: string;
    contentHash: string;
    projectId: string;
    archived: boolean;
    nodes: readonly WorkflowNode[];
    edges: readonly WorkflowEdge[];
  };
  projectArchived: boolean;
  /** Absent key = the task does not exist. */
  tasks: ReadonlyMap<string, TaskFact>;
  /** MOD-04 dependencies of the project. */
  dependencies: readonly TaskDependency[];
  /** Verdict of MOD-04 on prerequisites outside the workflow, by predecessor task id. */
  externalPrerequisites: ReadonlyMap<string, ExternalPrerequisiteFact>;
  agents: ReadonlyMap<string, AgentFact>;
  runtimes: ReadonlyMap<string, PlanRuntime>;
  grant: { state: "granted" | "pending" | "missing"; grantId?: string };
};

export type PlanBody = Omit<PlanPreview, "planHash">;

const WORKSPACE_ACTIONS: readonly WorkspaceAction[] = ["read", "write", "create", "destructive", "outside_workspace"];
/** What `session.start` asks MOD-09 for; a node's session needs to write in the workspace root. */
const NODE_ACTION: WorkspaceAction = "write";
/** What a node cannot run without: start it, read what it printed, stop it. All three need verified evidence. */
const BASELINE_CAPABILITIES = ["start", "output", "stop"] as const;

const roleHolders = (task: TaskFact, role: AgentRole): readonly string[] =>
  role === "owner"
    ? task.ownerAgentId === undefined
      ? []
      : [task.ownerAgentId]
    : role === "contributor"
      ? task.contributorAgentIds
      : task.reviewerAgentIds;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const issueOrder = (a: PlanIssue, b: PlanIssue) =>
  byText(a.code, b.code) || byText(a.nodeKey ?? "", b.nodeKey ?? "") || byText(a.entityId ?? "", b.entityId ?? "");

const TERMINAL_TASKS: readonly TaskLifecycle[] = ["completed", "failed", "cancelled"];

/**
 * The plan the user is shown and confirms (docs/modules/07 §4 steps 2-3). Hard problems are `blockers` (start is
 * refused); everything the run will merely have to wait for or may not be able to do is a `risk`. It reads, it never
 * writes and it never creates an approval. The result is deterministic: the same facts give byte-identical output.
 */
export function buildPlanBody(facts: PlanFacts): PlanBody {
  const { request, workflow } = facts;
  const blockers: PlanIssue[] = [];
  const risks: PlanIssue[] = [];
  if (workflow.archived) blockers.push({ code: "definition_archived", entityId: workflow.workflowId, message: "The workflow is archived" });
  if (facts.projectArchived) blockers.push({ code: "project_archived", entityId: workflow.projectId, message: "The project is archived" });

  const graph = effectiveGraph(workflow.nodes, workflow.edges, facts.dependencies);
  const keys = workflow.nodes.map((node) => node.key);
  const cycle = findCycle(keys, graph.edges);
  if (cycle !== undefined) {
    blockers.push({
      code: "graph_cycle",
      nodeKey: cycle[0],
      message: `The dependencies form a cycle: ${describeCycle(cycle)}`,
    });
  }
  const stages = cycle === undefined ? stagesOf(keys, graph.edges) : new Map<string, number>();
  const predecessors = new Map<string, string[]>();
  for (const edge of graph.edges) predecessors.set(edge.to, [...(predecessors.get(edge.to) ?? []), edge.from]);

  const nodes: PlanNode[] = workflow.nodes.map((node): PlanNode => {
    const task = facts.tasks.get(node.taskId);
    const reasons: string[] = [];
    let blocked = false;
    if (task === undefined) {
      blockers.push({ code: "task_missing", nodeKey: node.key, entityId: node.taskId, message: `Node "${node.key}": the task does not exist` });
      blocked = true;
    } else if (task.projectId !== workflow.projectId) {
      blockers.push({ code: "task_other_project", nodeKey: node.key, entityId: node.taskId, message: `Node "${node.key}": the task belongs to another project` });
      blocked = true;
    } else if (TERMINAL_TASKS.includes(task.lifecycle)) {
      blockers.push({ code: "task_terminal", nodeKey: node.key, entityId: node.taskId, message: `Node "${node.key}": the task is already ${task.lifecycle}` });
      reasons.push(`the task is ${task.lifecycle}`);
      blocked = true;
    }
    if (task?.activeRunId !== undefined) {
      blockers.push({ code: "task_in_active_run", nodeKey: node.key, entityId: node.taskId, message: `Node "${node.key}": the task already belongs to a run that has not ended` });
      reasons.push("the task belongs to a run that has not ended");
      blocked = true;
    }
    if (task?.unverifiedProcessRunId !== undefined) {
      risks.push({
        code: "task_process_unverified",
        nodeKey: node.key,
        entityId: node.taskId,
        message: `Node "${node.key}": an earlier run of this task was abandoned and a process of it was never proven stopped; it may still be working on the same files`,
      });
    }
    const agent = facts.agents.get(node.agentId);
    if (agent === undefined) {
      blockers.push({ code: "agent_missing", nodeKey: node.key, entityId: node.agentId, message: `Node "${node.key}": the agent does not exist` });
    } else {
      if (agent.lifecycle !== "active") {
        blockers.push({ code: "agent_not_active", nodeKey: node.key, entityId: node.agentId, message: `Node "${node.key}": the agent is ${agent.lifecycle}, not active` });
      }
      if (task !== undefined && !roleHolders(task, node.agentRole).includes(node.agentId)) {
        blockers.push({ code: "agent_role_missing", nodeKey: node.key, entityId: node.agentId, message: `Node "${node.key}": the agent is not ${node.agentRole} of the task` });
      }
    }
    const externals = graph.external
      .filter((entry) => entry.nodeKey === node.key)
      .flatMap((entry) => {
        const fact = facts.externalPrerequisites.get(entry.taskId);
        return fact === undefined ? [] : [fact];
      });
    for (const external of externals) {
      if (external.lifecycle === "satisfied") continue;
      const detail = external.reason ?? `prerequisite "${external.title}" is ${external.lifecycle}`;
      if (external.lifecycle === "failed" || external.lifecycle === "blocked") {
        risks.push({ code: "node_blocked_by_prerequisite", nodeKey: node.key, entityId: external.taskId, message: `Node "${node.key}" will be blocked: ${detail}` });
        reasons.push(detail);
        blocked = true;
      } else {
        risks.push({ code: "node_waits_for_prerequisite", nodeKey: node.key, entityId: external.taskId, message: `Node "${node.key}" waits: ${detail}` });
        reasons.push(detail);
      }
    }
    const before = [...(predecessors.get(node.key) ?? [])].sort(byText);
    for (const key of before) reasons.push(`waits for node "${key}"`);
    const planned: PlanNode = {
      key: node.key,
      title: node.title,
      taskId: node.taskId,
      agentId: node.agentId,
      agentRole: node.agentRole,
      required: node.required,
      stage: stages.get(node.key) ?? 0,
      dependsOn: before,
      externalPrerequisites: externals
        .filter((external) => external.lifecycle !== "satisfied")
        .map((external) => ({
          taskId: external.taskId,
          title: external.title,
          lifecycle: external.lifecycle,
          ...(external.reason === undefined ? {} : { reason: external.reason }),
        }))
        .sort((a, b) => byText(a.taskId, b.taskId)),
      readiness: blocked ? "blocked" : reasons.length > 0 ? "waiting" : "ready",
      readinessReasons: reasons,
    };
    if (task !== undefined) {
      planned.taskTitle = task.title;
      planned.taskLifecycle = task.lifecycle;
      planned.taskContentHash = task.contentHash;
    }
    return planned;
  });

  const agentIds = [...new Set(workflow.nodes.map((node) => node.agentId))].sort(byText);
  const agents: PlanAgent[] = agentIds.map((agentId) => {
    const fact = facts.agents.get(agentId);
    return fact === undefined
      ? { agentId }
      : { agentId, name: fact.name, lifecycle: fact.lifecycle, runtimeId: fact.runtimeId, configHash: fact.configHash };
  });

  const runtimeIds = [...new Set(agents.flatMap((agent) => (agent.runtimeId === undefined ? [] : [agent.runtimeId])))].sort(byText);
  const runtimes: PlanRuntime[] = [];
  for (const runtimeId of runtimeIds) {
    const runtime = facts.runtimes.get(runtimeId) ?? {
      runtimeId,
      found: false,
      capabilities: { start: "unknown", output: "unknown", stop: "unknown" },
      evidence: [],
    };
    runtimes.push(runtime);
    if (!runtime.found) {
      blockers.push({ code: "runtime_not_found", entityId: runtimeId, message: "A configured runtime is not registered, so its agents cannot start" });
      continue;
    }
    if (runtime.lifecycle !== "ready") {
      risks.push({ code: "runtime_not_ready", entityId: runtimeId, message: `A runtime is ${runtime.lifecycle ?? "not ready"}, not ready` });
    }
    const unsupported = BASELINE_CAPABILITIES.filter((name) => runtime.capabilities[name] === "unsupported");
    const unknown = BASELINE_CAPABILITIES.filter((name) => runtime.capabilities[name] === "unknown");
    if (unsupported.length > 0) {
      blockers.push({ code: "runtime_capability_unsupported", entityId: runtimeId, message: `A runtime does not support: ${unsupported.join(", ")}` });
    }
    if (unknown.length > 0) {
      blockers.push({ code: "runtime_capability_unknown", entityId: runtimeId, message: `No verified evidence for: ${unknown.join(", ")}; verify the runtime before starting a run` });
    }
  }

  if (facts.grant.state !== "granted") {
    blockers.push({ code: "workspace_not_granted", entityId: workflow.projectId, message: `The project workspace grant is ${facts.grant.state}; no session can be started in it` });
  }
  const permissions: PlanPermissions = {
    workspace: { state: facts.grant.state, ...(facts.grant.grantId === undefined ? {} : { grantId: facts.grant.grantId }) },
    requirements: agentIds.map((agentId) => ({
      agentId,
      action: NODE_ACTION,
      target: ".",
      actionClass: classOf(NODE_ACTION) as ActionClass,
    })),
    approvalRequiredActions: WORKSPACE_ACTIONS.filter((action) => classOf(action) !== "normal"),
  };

  blockers.sort(issueOrder);
  risks.sort(issueOrder);
  const edges = graph.edges;
  return {
    workflow: {
      workflowId: workflow.workflowId,
      version: workflow.version,
      name: workflow.name,
      contentHash: workflow.contentHash,
    },
    projectId: request.projectId,
    goal: request.goal,
    policy: {
      concurrencyLimit: request.concurrencyLimit,
      retryPolicy: { maxRetriesPerNode: request.retryPolicy.maxRetriesPerNode },
      timeLimitMs: request.timeLimitMs ?? null,
    },
    startable: blockers.length === 0,
    nodes,
    edges,
    agents,
    runtimes,
    permissions,
    blockers,
    risks,
  };
}

/**
 * The part of the plan that is hashed: everything the user was shown except evidence timestamps and ids (the runtime
 * evidence lists change with every probe although their verdict does not). The agents the user confirmed are part of it.
 */
export function planHashInput(body: PlanBody, confirmedAgentIds: readonly string[]): unknown {
  return {
    kind: "agent-os/workflow-plan/v2",
    confirmedAgentIds: [...confirmedAgentIds].sort(byText),
    plan: {
      ...body,
      runtimes: body.runtimes.map((runtime) => ({
        runtimeId: runtime.runtimeId,
        found: runtime.found,
        lifecycle: runtime.lifecycle,
        capabilities: runtime.capabilities,
        configHash: runtime.configHash,
      })),
    },
  };
}
