import { WORKFLOW_MAX_AGENTS, type PlanEdge, type WorkflowEdge, type WorkflowNode } from "../../../shared/contracts/index.js";

export type DefinitionIssue = { code: string; message: string };

/**
 * Structure of a definition that does not need any other module: unique keys and tasks, edges between known nodes,
 * no self edge, no duplicate edge, at least one required node (completion is defined over required nodes) and no
 * more distinct agents than a plan can confirm.
 */
export function checkDefinitionShape(
  nodes: readonly Pick<WorkflowNode, "key" | "taskId" | "required" | "agentId">[],
  edges: readonly WorkflowEdge[],
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const keys = new Set<string>();
  const tasks = new Set<string>();
  for (const node of nodes) {
    if (keys.has(node.key)) issues.push({ code: "duplicate_node_key", message: `Node key "${node.key}" is used twice` });
    keys.add(node.key);
    if (tasks.has(node.taskId)) {
      issues.push({ code: "duplicate_task", message: `Task ${node.taskId} is used by more than one node` });
    }
    tasks.add(node.taskId);
  }
  if (!nodes.some((node) => node.required)) {
    issues.push({ code: "no_required_node", message: "At least one node must be required" });
  }
  const agents = new Set(nodes.map((node) => node.agentId));
  if (agents.size > WORKFLOW_MAX_AGENTS) {
    issues.push({ code: "too_many_agents", message: `A workflow has at most ${WORKFLOW_MAX_AGENTS} distinct agents, not ${agents.size}` });
  }
  const seen = new Set<string>();
  for (const edge of edges) {
    if (!keys.has(edge.from) || !keys.has(edge.to)) {
      issues.push({ code: "unknown_edge_node", message: `Edge ${edge.from} -> ${edge.to} names a node that does not exist` });
      continue;
    }
    if (edge.from === edge.to) {
      issues.push({ code: "self_edge", message: `Node "${edge.from}" cannot depend on itself` });
      continue;
    }
    const id = `${edge.from}\u0000${edge.to}`;
    if (seen.has(id)) issues.push({ code: "duplicate_edge", message: `Edge ${edge.from} -> ${edge.to} is listed twice` });
    seen.add(id);
  }
  return issues;
}

export type TaskDependency = { predecessorTaskId: string; successorTaskId: string };

export type EffectiveGraph = {
  edges: PlanEdge[];
  /** MOD-04 prerequisites of a node's task whose predecessor task is not a node of this workflow. */
  external: { nodeKey: string; taskId: string }[];
};

/**
 * The graph the run obeys: the workflow's own edges plus every MOD-04 dependency between two tasks of the workflow's
 * nodes (a dependency between task A and task B is an edge between their nodes). Edges are sorted so the result is
 * deterministic. A MOD-04 prerequisite outside the workflow stays a prerequisite of the node's task (`external`).
 */
export function effectiveGraph(
  nodes: readonly Pick<WorkflowNode, "key" | "taskId">[],
  workflowEdges: readonly WorkflowEdge[],
  dependencies: readonly TaskDependency[],
): EffectiveGraph {
  const keyOfTask = new Map(nodes.map((node) => [node.taskId, node.key]));
  const sources = new Map<string, { from: string; to: string; workflow: boolean; task: boolean }>();
  const add = (from: string, to: string, kind: "workflow" | "task"): void => {
    const id = `${from}\u0000${to}`;
    const entry = sources.get(id) ?? { from, to, workflow: false, task: false };
    entry[kind] = true;
    sources.set(id, entry);
  };
  for (const edge of workflowEdges) add(edge.from, edge.to, "workflow");
  const external = new Map<string, { nodeKey: string; taskId: string }>();
  for (const dependency of dependencies) {
    const to = keyOfTask.get(dependency.successorTaskId);
    if (to === undefined) continue;
    const from = keyOfTask.get(dependency.predecessorTaskId);
    if (from === undefined) {
      external.set(`${to}\u0000${dependency.predecessorTaskId}`, { nodeKey: to, taskId: dependency.predecessorTaskId });
    } else add(from, to, "task");
  }
  const edges = [...sources.values()]
    .map(({ from, to, workflow, task }): PlanEdge => ({
      from,
      to,
      source: workflow && task ? "both" : workflow ? "workflow" : "task_dependency",
    }))
    .sort((a, b) => (a.from === b.from ? (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) : a.from < b.from ? -1 : 1));
  const externals = [...external.values()].sort((a, b) =>
    a.nodeKey === b.nodeKey ? (a.taskId < b.taskId ? -1 : 1) : a.nodeKey < b.nodeKey ? -1 : 1,
  );
  return { edges, external: externals };
}

/**
 * A cycle among the nodes as the ordered keys `a, b, c` meaning a -> b -> c -> a; undefined when the graph is acyclic.
 * Deterministic: nodes and neighbours are visited in sorted order, so the same graph always names the same cycle.
 */
export function findCycle(keys: readonly string[], edges: readonly { from: string; to: string }[]): string[] | undefined {
  const next = new Map<string, string[]>();
  for (const key of keys) next.set(key, []);
  for (const edge of edges) next.get(edge.from)?.push(edge.to);
  for (const list of next.values()) list.sort();
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];
  const visit = (node: string): string[] | undefined => {
    state.set(node, "open");
    path.push(node);
    for (const neighbour of next.get(node) ?? []) {
      const seen = state.get(neighbour);
      if (seen === "open") return path.slice(path.indexOf(neighbour));
      if (seen === undefined) {
        const found = visit(neighbour);
        if (found !== undefined) return found;
      }
    }
    path.pop();
    state.set(node, "done");
    return undefined;
  };
  for (const key of [...keys].sort()) {
    if (state.get(key) === undefined) {
      const found = visit(key);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Layer of every node: 0 for a node without predecessor, else 1 + the highest layer of its predecessors. Needs an acyclic graph. */
export function stagesOf(keys: readonly string[], edges: readonly { from: string; to: string }[]): Map<string, number> {
  const predecessors = new Map<string, string[]>();
  for (const key of keys) predecessors.set(key, []);
  for (const edge of edges) predecessors.get(edge.to)?.push(edge.from);
  const stage = new Map<string, number>();
  const resolve = (key: string, trail: ReadonlySet<string>): number => {
    const known = stage.get(key);
    if (known !== undefined) return known;
    if (trail.has(key)) throw new Error("stagesOf needs an acyclic graph");
    const nextTrail = new Set(trail).add(key);
    const value = (predecessors.get(key) ?? []).reduce((high, from) => Math.max(high, resolve(from, nextTrail) + 1), 0);
    stage.set(key, value);
    return value;
  };
  for (const key of keys) resolve(key, new Set());
  return stage;
}

/** `a -> b -> c -> a` for the message of a cycle error. */
export const describeCycle = (cycle: readonly string[]): string => [...cycle, cycle[0]].join(" -> ");
