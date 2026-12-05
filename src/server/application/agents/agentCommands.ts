import { randomUUID } from "node:crypto";
import {
  AGENT_COPY,
  AGENT_CREATE,
  AGENT_DELETE,
  AGENT_DISABLE,
  AGENT_ENABLE,
  AGENT_ERROR_CODES,
  AGENT_EVENT_TYPES,
  AGENT_UPDATE,
  agentTargetInputSchema,
  copyAgentInputSchema,
  createAgentInputSchema,
  deleteAgentInputSchema,
  updateAgentInputSchema,
  type AgentConfig,
} from "../../../shared/contracts/index.js";
import {
  applyChanges,
  checkRunnableContent,
  copyNameFor,
  nextTimestamp,
  transitionOf,
  type AgentLifecycleAction,
} from "../../domain/agents/agentRules.js";
import { findAgent, insertAgent, isNameTaken, saveAgent } from "../../infrastructure/sqlite/agentRepository.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import type { Tx } from "../unitOfWork.js";
import { agentFailure, appendAgentEvent, type AgentEventContext } from "./agentSupport.js";

const notFound = (agentId: string) =>
  agentFailure(AGENT_ERROR_CODES.notFound, "Agent not found", agentId);

const nameTaken = (name: string) =>
  agentFailure(AGENT_ERROR_CODES.nameTaken, `An agent named "${name}" already exists`);

/** A default project must exist and not be archived; checked only when the user sets it. */
function checkDefaultProject(db: Db, projectId: string | undefined) {
  if (projectId === undefined) return undefined;
  const project = getProject(db, projectId);
  if (project === undefined) {
    return agentFailure(AGENT_ERROR_CODES.projectUnavailable, "The default project does not exist", projectId);
  }
  if (project.lifecycle === "archived") {
    return agentFailure(AGENT_ERROR_CODES.projectUnavailable, "The default project is archived", projectId);
  }
  return undefined;
}

export const createAgentCommand = defineCommand({
  name: AGENT_CREATE,
  payloadSchema: createAgentInputSchema,
  handler: (tx, input, ctx): CommandOutcome<AgentConfig> => {
    if (input.lifecycle === "active") {
      const incomplete = checkRunnableContent(input);
      if (incomplete !== undefined) return agentFailure(incomplete.code, incomplete.message);
    }
    if (isNameTaken(tx.db, input.name)) return nameTaken(input.name);
    const projectProblem = checkDefaultProject(tx.db, input.defaultProjectId);
    if (projectProblem !== undefined) return projectProblem;
    const now = ctx.now();
    const agent: AgentConfig = {
      agentId: randomUUID(),
      name: input.name,
      roleDescription: input.roleDescription,
      instructions: input.instructions,
      runtimeId: input.runtimeId,
      lifecycle: input.lifecycle,
      createdAt: now,
      updatedAt: now,
    };
    if (input.model !== undefined) agent.model = input.model;
    if (input.defaultProjectId !== undefined) agent.defaultProjectId = input.defaultProjectId;
    if (input.limits !== undefined) agent.limits = input.limits;
    insertAgent(tx.db, agent);
    appendAgentEvent(tx, ctx, "agent", agent.agentId, AGENT_EVENT_TYPES.created, {
      agentId: agent.agentId,
      name: agent.name,
      lifecycle: agent.lifecycle,
      runtimeId: agent.runtimeId,
    });
    return { data: agent };
  },
});

export const updateAgentCommand = defineCommand({
  name: AGENT_UPDATE,
  payloadSchema: updateAgentInputSchema,
  handler: (tx, input, ctx): CommandOutcome<AgentConfig> => {
    const current = findAgent(tx.db, input.agentId);
    if (current === undefined) return notFound(input.agentId);
    if (current.lifecycle === "deleted") {
      return agentFailure(AGENT_ERROR_CODES.deleted, "The agent was deleted", current.agentId);
    }
    if (input.expectedUpdatedAt !== current.updatedAt) {
      return agentFailure(
        AGENT_ERROR_CODES.updateConflict,
        "The agent changed since it was read; reload it and retry",
        current.agentId,
      );
    }
    const { config, changedFields } = applyChanges(
      current,
      input.changes,
      nextTimestamp(current.updatedAt, ctx.now()),
    );
    if (config.lifecycle === "active") {
      const incomplete = checkRunnableContent(config);
      if (incomplete !== undefined) return agentFailure(incomplete.code, incomplete.message, current.agentId);
    }
    if (changedFields.includes("name") && isNameTaken(tx.db, config.name, current.agentId)) {
      return nameTaken(config.name);
    }
    if (changedFields.includes("defaultProjectId")) {
      const projectProblem = checkDefaultProject(tx.db, config.defaultProjectId);
      if (projectProblem !== undefined) return projectProblem;
    }
    saveAgent(tx.db, config);
    appendAgentEvent(tx, ctx, "agent", config.agentId, AGENT_EVENT_TYPES.updated, {
      agentId: config.agentId,
      name: config.name,
      lifecycle: config.lifecycle,
      changedFields,
    });
    return { data: config };
  },
});

export const copyAgentCommand = defineCommand({
  name: AGENT_COPY,
  payloadSchema: copyAgentInputSchema,
  handler: (tx, input, ctx): CommandOutcome<AgentConfig> => {
    const source = findAgent(tx.db, input.agentId);
    if (source === undefined) return notFound(input.agentId);
    if (source.lifecycle === "deleted") {
      return agentFailure(AGENT_ERROR_CODES.deleted, "A deleted agent cannot be copied", source.agentId);
    }
    let name: string;
    if (input.name === undefined) {
      const generated = copyNameFor(source.name, (candidate) => isNameTaken(tx.db, candidate));
      if (generated === undefined) return nameTaken(source.name);
      name = generated;
    } else {
      if (isNameTaken(tx.db, input.name)) return nameTaken(input.name);
      name = input.name;
    }
    const now = ctx.now();
    const copy: AgentConfig = {
      agentId: randomUUID(),
      name,
      roleDescription: source.roleDescription,
      instructions: source.instructions,
      runtimeId: source.runtimeId,
      lifecycle: "draft",
      createdAt: now,
      updatedAt: now,
    };
    if (source.model !== undefined) copy.model = source.model;
    if (source.defaultProjectId !== undefined) copy.defaultProjectId = source.defaultProjectId;
    if (source.limits !== undefined) copy.limits = structuredClone(source.limits);
    insertAgent(tx.db, copy);
    appendAgentEvent(tx, ctx, "agent", copy.agentId, AGENT_EVENT_TYPES.copied, {
      agentId: copy.agentId,
      sourceAgentId: source.agentId,
      name: copy.name,
      lifecycle: copy.lifecycle,
    });
    return { data: copy };
  },
});

const LIFECYCLE_EVENT: Record<AgentLifecycleAction, string> = {
  enable: AGENT_EVENT_TYPES.enabled,
  disable: AGENT_EVENT_TYPES.disabled,
  delete: AGENT_EVENT_TYPES.deleted,
};

function changeLifecycle(
  tx: Tx,
  ctx: AgentEventContext,
  agentId: string,
  action: AgentLifecycleAction,
  confirmed: boolean,
): CommandOutcome<AgentConfig> {
  const current = findAgent(tx.db, agentId);
  if (current === undefined) return notFound(agentId);
  const transition = transitionOf(current.lifecycle, action);
  if ("code" in transition) return agentFailure(transition.code, transition.message, agentId);
  if (action === "enable") {
    const incomplete = checkRunnableContent(current);
    if (incomplete !== undefined) return agentFailure(incomplete.code, incomplete.message, agentId);
  }
  if (action === "delete" && current.lifecycle === "active" && !confirmed) {
    return agentFailure(
      AGENT_ERROR_CODES.inUseConfirmationRequired,
      "Deleting an active agent needs confirmation; sessions, tasks and runs that reference it keep their snapshots but can no longer start new work with it",
      agentId,
    );
  }
  const updated: AgentConfig = {
    ...current,
    lifecycle: transition.to,
    updatedAt: nextTimestamp(current.updatedAt, ctx.now()),
  };
  saveAgent(tx.db, updated);
  appendAgentEvent(tx, ctx, "agent", agentId, LIFECYCLE_EVENT[action], {
    agentId,
    name: updated.name,
    lifecycle: updated.lifecycle,
    previousLifecycle: current.lifecycle,
  });
  return { data: updated };
}

export const enableAgentCommand = defineCommand({
  name: AGENT_ENABLE,
  payloadSchema: agentTargetInputSchema,
  handler: (tx, input, ctx) => changeLifecycle(tx, ctx, input.agentId, "enable", false),
});

export const disableAgentCommand = defineCommand({
  name: AGENT_DISABLE,
  payloadSchema: agentTargetInputSchema,
  handler: (tx, input, ctx) => changeLifecycle(tx, ctx, input.agentId, "disable", false),
});

export const deleteAgentCommand = defineCommand({
  name: AGENT_DELETE,
  payloadSchema: deleteAgentInputSchema,
  handler: (tx, input, ctx) => changeLifecycle(tx, ctx, input.agentId, "delete", input.confirm === true),
});

export const agentCommands: readonly Command[] = [
  createAgentCommand,
  updateAgentCommand,
  copyAgentCommand,
  enableAgentCommand,
  disableAgentCommand,
  deleteAgentCommand,
];
