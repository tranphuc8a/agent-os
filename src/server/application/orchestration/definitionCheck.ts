import { ORCHESTRATION_ERROR_CODES as CODES, type WorkflowContent } from "../../../shared/contracts/index.js";
import { checkDefinitionShape, describeCycle, effectiveGraph, findCycle } from "../../domain/orchestration/graph.js";
import { findAgent } from "../../infrastructure/sqlite/agentRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findTasks, listDependencyRows } from "../../infrastructure/sqlite/taskRepository.js";
import type { CommandFailure } from "../commands.js";
import { orchestrationFailure } from "./orchestrationSupport.js";

const MAX_SHOWN = 5;

/**
 * What a definition must satisfy to be stored at all: a well-formed graph, tasks that exist in the workflow's
 * project, agents that exist and no cycle (workflow edges plus MOD-04 dependencies). Whether an agent is active, holds
 * the role or whether a task is already finished is NOT checked here: those change over time and the plan reports
 * them at start, against the state of that moment.
 */
export function checkDefinition(db: Db, projectId: string, content: WorkflowContent): CommandFailure | undefined {
  const shape = checkDefinitionShape(content.nodes, content.edges);
  if (shape.length > 0) {
    return orchestrationFailure(
      CODES.definitionInvalid,
      `The workflow definition is invalid: ${shape
        .slice(0, MAX_SHOWN)
        .map((issue) => issue.message)
        .join("; ")}`,
    );
  }
  const tasks = findTasks(db, content.nodes.map((node) => node.taskId));
  for (const node of content.nodes) {
    const task = tasks.get(node.taskId);
    if (task === undefined) {
      return orchestrationFailure(CODES.taskInvalid, `Node "${node.key}": the task does not exist`, node.taskId);
    }
    if (task.projectId !== projectId) {
      return orchestrationFailure(CODES.projectMismatch, `Node "${node.key}": the task belongs to another project`, node.taskId);
    }
  }
  for (const node of content.nodes) {
    if (findAgent(db, node.agentId) === undefined) {
      return orchestrationFailure(CODES.agentInvalid, `Node "${node.key}": the agent does not exist`, node.agentId);
    }
  }
  const graph = effectiveGraph(content.nodes, content.edges, listDependencyRows(db, projectId));
  const cycle = findCycle(
    content.nodes.map((node) => node.key),
    graph.edges,
  );
  if (cycle !== undefined) {
    return orchestrationFailure(CODES.graphCycle, `The dependencies form a cycle: ${describeCycle(cycle)}`);
  }
  return undefined;
}
