import {
  ORCHESTRATION_ERROR_CODES as CODES,
  type AgentConfig,
  type PlanPreview,
  type PlanRequest,
  type PlanRuntime,
  type Task,
} from "../../../shared/contracts/index.js";
import { buildPlanBody, planHashInput, type AgentFact, type ExternalPrerequisiteFact, type PlanBody, type PlanFacts, type TaskFact } from "../../domain/orchestration/plan.js";
import { effectiveGraph, type TaskDependency } from "../../domain/orchestration/graph.js";
import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findActiveRunOfTask, findWorkflow, findWorkflowVersion, lifecycleOf, type StoredVersion } from "../../infrastructure/sqlite/orchestrationRepository.js";
import { getLiveGrant, getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { findRuntime, latestCapabilities } from "../../infrastructure/sqlite/runtimeRepository.js";
import { findTasks, listCriteria, listDependencyRows } from "../../infrastructure/sqlite/taskRepository.js";
import type { CommandFailure } from "../commands.js";
import { payloadHashOf } from "../canonicalJson.js";
import { buildDependencies } from "../tasks/taskViews.js";
import { tasksWithUnverifiedProcess } from "./abandonFacts.js";
import { orchestrationFailure } from "./orchestrationSupport.js";

export type PlanComputation = {
  ok: true;
  preview: PlanPreview;
  body: PlanBody;
  version: StoredVersion;
  facts: PlanFacts;
};

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

/** Everything of an agent a session would act on; the lifecycle is a separate fact and the timestamps are not content. */
export function agentConfigHash(
  agent: Pick<AgentConfig, "name" | "roleDescription" | "instructions" | "runtimeId" | "model" | "defaultProjectId" | "limits">,
): string {
  return payloadHashOf({
    name: agent.name,
    roleDescription: agent.roleDescription,
    instructions: agent.instructions,
    runtimeId: agent.runtimeId,
    model: agent.model ?? null,
    defaultProjectId: agent.defaultProjectId ?? null,
    limits: agent.limits ?? null,
  });
}

function unverifiedOf(unverified: ReadonlyMap<string, string>, taskId: string): { unverifiedProcessRunId?: string } {
  const unverifiedProcessRunId = unverified.get(taskId);
  return unverifiedProcessRunId === undefined ? {} : { unverifiedProcessRunId };
}

function activeRun(db: Db, taskId: string): { activeRunId?: string } {
  const activeRunId = findActiveRunOfTask(db, taskId);
  return activeRunId === undefined ? {} : { activeRunId };
}

/** What a task asks for: wording, priority, who holds which role, the acceptance criteria and its prerequisites. */
function taskContentHash(db: Db, task: Task, dependencies: readonly TaskDependency[]): string {
  return payloadHashOf({
    title: task.title,
    description: task.description ?? null,
    priority: task.priority,
    ownerAgentId: task.ownerAgentId ?? null,
    contributorAgentIds: sorted(task.contributorAgentIds),
    reviewerAgentIds: sorted(task.reviewerAgentIds),
    acceptanceCriteria: listCriteria(db, task.taskId).map((criterion) => ({
      id: criterion.acceptanceCriterionId,
      description: criterion.description,
      required: criterion.required,
    })),
    prerequisites: sorted(dependencies.filter((row) => row.successorTaskId === task.taskId).map((row) => row.predecessorTaskId)),
  });
}

function runtimeFact(db: Db, runtimeId: string): PlanRuntime {
  const runtime = findRuntime(db, runtimeId);
  if (runtime === undefined) {
    return { runtimeId, found: false, capabilities: { start: "unknown", output: "unknown", stop: "unknown" }, evidence: [] };
  }
  const latest = latestCapabilities(db, runtimeId);
  const verdict = (state: "supported" | "unsupported" | "unknown") => (state === "supported" ? "verified" : state);
  return {
    runtimeId,
    found: true,
    lifecycle: runtime.lifecycle,
    capabilities: {
      start: verdict(latest.states.start),
      output: verdict(latest.states.output),
      stop: verdict(latest.states.stop),
    },
    evidence: latest.evidence,
    configHash: payloadHashOf({
      kind: runtime.kind,
      executablePath: runtime.executablePath,
      executableIdentity: runtime.executableIdentity,
      installedVersion: runtime.installedVersion,
      authenticationState: runtime.authenticationState,
    }),
  };
}

/**
 * Reads everything the plan depends on and computes it. Pure read: it writes nothing and creates no approval. The
 * returned `planHash` is derived on the server from the stored definition, the current state of the other modules and
 * the exact policy values of the request, so a hash the browser sends can only be checked, never trusted.
 */
export function computePlan(db: Db, request: PlanRequest): PlanComputation | CommandFailure {
  const workflow = findWorkflow(db, request.workflowId);
  if (workflow === undefined) {
    return orchestrationFailure(CODES.workflowNotFound, "Workflow not found", request.workflowId);
  }
  const version = findWorkflowVersion(db, workflow.workflowId, request.version);
  if (version === undefined) {
    return orchestrationFailure(CODES.versionNotFound, "Workflow version not found", workflow.workflowId);
  }
  if (request.projectId !== workflow.projectId) {
    return orchestrationFailure(CODES.scopeMismatch, "The workflow belongs to another project", workflow.workflowId);
  }
  const project = getProject(db, workflow.projectId);
  if (project === undefined) {
    return orchestrationFailure(CODES.projectInvalid, "Project not found", workflow.projectId);
  }
  const nodeAgents = sorted(version.nodes.map((node) => node.agentId));
  if (JSON.stringify(nodeAgents) !== JSON.stringify(sorted(request.agentIds))) {
    return orchestrationFailure(
      CODES.scopeMismatch,
      "The confirmed agents are not exactly the agents of the workflow's nodes",
      workflow.workflowId,
    );
  }

  const taskIds = version.nodes.map((node) => node.taskId);
  const tasks = new Map<string, TaskFact>();
  const dependencyRows = listDependencyRows(db, workflow.projectId);
  const unverified = tasksWithUnverifiedProcess(db, taskIds);
  for (const [taskId, task] of findTasks(db, taskIds)) {
    tasks.set(taskId, {
      taskId,
      projectId: task.projectId,
      title: task.title,
      lifecycle: task.lifecycle,
      contentHash: taskContentHash(db, task, dependencyRows),
      ...activeRun(db, taskId),
      ...unverifiedOf(unverified, taskId),
      ...(task.ownerAgentId === undefined ? {} : { ownerAgentId: task.ownerAgentId }),
      contributorAgentIds: task.contributorAgentIds,
      reviewerAgentIds: task.reviewerAgentIds,
    });
  }
  const inside = new Set(taskIds);
  const graph = effectiveGraph(version.nodes, version.edges, dependencyRows);
  const externalIds = new Set(graph.external.map((entry) => entry.taskId));
  const externalRows = dependencyRows.filter(
    (row) => inside.has(row.successorTaskId) && externalIds.has(row.predecessorTaskId) && !inside.has(row.predecessorTaskId),
  );
  const externalPrerequisites = new Map<string, ExternalPrerequisiteFact>();
  for (const dependency of buildDependencies(db, externalRows)) {
    externalPrerequisites.set(dependency.predecessorTaskId, {
      taskId: dependency.predecessorTaskId,
      title: dependency.predecessorTitle,
      lifecycle: dependency.lifecycle,
      ...(dependency.reason === undefined ? {} : { reason: dependency.reason }),
    });
  }

  const agents = new Map<string, AgentFact>();
  for (const agentId of nodeAgents) {
    const agent = findAgent(db, agentId);
    if (agent !== undefined) {
      agents.set(agentId, {
        agentId,
        name: agent.name,
        lifecycle: agent.lifecycle,
        runtimeId: agent.runtimeId,
        configHash: agentConfigHash(agent),
      });
    }
  }
  const runtimes = new Map<string, PlanRuntime>();
  for (const runtimeId of sorted([...agents.values()].map((agent) => agent.runtimeId))) {
    runtimes.set(runtimeId, runtimeFact(db, runtimeId));
  }
  const grant = getLiveGrant(db, workflow.projectId);

  const facts: PlanFacts = {
    request,
    workflow: {
      workflowId: workflow.workflowId,
      version: version.version,
      name: version.name,
      contentHash: version.contentHash,
      projectId: workflow.projectId,
      archived: lifecycleOf(workflow) === "archived",
      nodes: version.nodes,
      edges: version.edges,
    },
    projectArchived: project.lifecycle === "archived",
    tasks,
    dependencies: dependencyRows,
    externalPrerequisites,
    agents,
    runtimes,
    grant:
      grant === undefined
        ? { state: "missing" }
        : { state: grant.lifecycle === "granted" ? "granted" : "pending", grantId: grant.grantId },
  };
  const body = buildPlanBody(facts);
  const planHash = payloadHashOf(planHashInput(body, request.agentIds));
  return { ok: true, preview: { planHash, ...body }, body, version, facts };
}
