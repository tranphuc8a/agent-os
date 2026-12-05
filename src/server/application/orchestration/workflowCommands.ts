import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_TYPES,
  WORKFLOW_ARCHIVE,
  WORKFLOW_CREATE,
  WORKFLOW_UPDATE,
  archiveWorkflowInputSchema,
  createWorkflowInputSchema,
  updateWorkflowInputSchema,
  type WorkflowContent,
  type WorkflowDetail,
} from "../../../shared/contracts/index.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import {
  findWorkflow,
  insertWorkflow,
  insertWorkflowArchival,
  insertWorkflowVersion,
  lifecycleOf,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { payloadHashOf } from "../canonicalJson.js";
import { defineCommand, type Command, type CommandFailure, type CommandOutcome } from "../commands.js";
import type { Tx } from "../unitOfWork.js";
import { checkDefinition } from "./definitionCheck.js";
import { appendOrchestrationEvent, orchestrationFailure, type OrchestrationContext } from "./orchestrationSupport.js";
import { loadWorkflowDetail } from "./orchestrationViews.js";

const contentOf = (input: WorkflowContent): WorkflowContent => ({
  name: input.name,
  ...(input.description === undefined ? {} : { description: input.description }),
  goal: input.goal,
  nodes: input.nodes,
  edges: input.edges,
});

function checkProjectOpen(db: Db, projectId: string, archivedMessage: string): CommandFailure | undefined {
  const project = getProject(db, projectId);
  if (project === undefined) return orchestrationFailure(CODES.projectInvalid, "Project not found", projectId);
  if (project.lifecycle === "archived") return orchestrationFailure(CODES.projectInvalid, archivedMessage, projectId);
  return undefined;
}

function writeVersion(tx: Tx, ctx: OrchestrationContext, workflowId: string, version: number, input: WorkflowContent): void {
  const content = contentOf(input);
  const contentHash = payloadHashOf({ ...content, description: content.description ?? null });
  insertWorkflowVersion(tx.db, {
    workflowId,
    version,
    name: content.name,
    description: content.description ?? null,
    goal: content.goal,
    nodes: content.nodes,
    edges: content.edges,
    contentHash,
    correlationId: ctx.correlationId,
    createdAt: ctx.now(),
  });
  appendOrchestrationEvent(tx, ctx, "workflow", workflowId, ORCHESTRATION_EVENT_TYPES.workflowVersionCreated, {
    workflowId,
    version,
    contentHash,
    nodeCount: content.nodes.length,
  });
}

function detailOf(db: Db, workflowId: string): WorkflowDetail {
  const detail = loadWorkflowDetail(db, workflowId);
  if (detail === undefined) throw new Error("workflow vanished inside its own transaction");
  return detail;
}

/**
 * The browser operations that edit a definition. A definition is data: nothing here starts anything, and an edit is
 * always a NEW version (earlier versions and the runs that captured them are never touched).
 */
export function createWorkflowCommands(): Command[] {
  const create = defineCommand({
    name: WORKFLOW_CREATE,
    payloadSchema: createWorkflowInputSchema,
    handler: (tx, input, ctx): CommandOutcome<WorkflowDetail> => {
      const project = getProject(tx.db, input.projectId);
      if (project === undefined) return orchestrationFailure(CODES.projectInvalid, "Project not found", input.projectId);
      if (project.lifecycle === "archived") {
        return orchestrationFailure(CODES.projectInvalid, "An archived project gets no new workflow", input.projectId);
      }
      const failure = checkDefinition(tx.db, input.projectId, input);
      if (failure !== undefined) return failure;
      const workflowId = randomUUID();
      insertWorkflow(tx.db, { workflowId, projectId: input.projectId, createdAt: ctx.now() });
      appendOrchestrationEvent(tx, ctx, "workflow", workflowId, ORCHESTRATION_EVENT_TYPES.workflowCreated, {
        workflowId,
        projectId: input.projectId,
      });
      writeVersion(tx, ctx, workflowId, 1, input);
      return { data: detailOf(tx.db, workflowId) };
    },
  });

  const update = defineCommand({
    name: WORKFLOW_UPDATE,
    payloadSchema: updateWorkflowInputSchema,
    handler: (tx, input, ctx): CommandOutcome<WorkflowDetail> => {
      const workflow = findWorkflow(tx.db, input.workflowId);
      if (workflow === undefined) return orchestrationFailure(CODES.workflowNotFound, "Workflow not found", input.workflowId);
      if (lifecycleOf(workflow) === "archived") {
        return orchestrationFailure(CODES.archived, "An archived workflow cannot be edited", workflow.workflowId);
      }
      const failureOfProject = checkProjectOpen(tx.db, workflow.projectId, "An archived project gets no new workflow version");
      if (failureOfProject !== undefined) return failureOfProject;
      if (input.expectedVersion !== workflow.latestVersion) {
        return orchestrationFailure(
          CODES.versionConflict,
          `The workflow is at version ${workflow.latestVersion}, not ${input.expectedVersion}`,
          workflow.workflowId,
        );
      }
      const failure = checkDefinition(tx.db, workflow.projectId, input);
      if (failure !== undefined) return failure;
      writeVersion(tx, ctx, workflow.workflowId, workflow.latestVersion + 1, input);
      return { data: detailOf(tx.db, workflow.workflowId) };
    },
  });

  const archive = defineCommand({
    name: WORKFLOW_ARCHIVE,
    payloadSchema: archiveWorkflowInputSchema,
    handler: (tx, input, ctx): CommandOutcome<WorkflowDetail> => {
      const workflow = findWorkflow(tx.db, input.workflowId);
      if (workflow === undefined) return orchestrationFailure(CODES.workflowNotFound, "Workflow not found", input.workflowId);
      if (lifecycleOf(workflow) === "archived") {
        return orchestrationFailure(CODES.archived, "The workflow is already archived", workflow.workflowId);
      }
      const failureOfProject = checkProjectOpen(tx.db, workflow.projectId, "A workflow of an archived project cannot be archived");
      if (failureOfProject !== undefined) return failureOfProject;
      insertWorkflowArchival(tx.db, { workflowId: workflow.workflowId, correlationId: ctx.correlationId, archivedAt: ctx.now() });
      appendOrchestrationEvent(tx, ctx, "workflow", workflow.workflowId, ORCHESTRATION_EVENT_TYPES.workflowArchived, {
        workflowId: workflow.workflowId,
        latestVersion: workflow.latestVersion,
      });
      return { data: detailOf(tx.db, workflow.workflowId) };
    },
  });

  return [create, update, archive];
}
