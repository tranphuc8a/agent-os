import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_SOURCE,
  ORCHESTRATION_EVENT_TYPES,
  WORKFLOW_RUN_START,
  startRunInputSchema,
  type EvidenceRef,
  type PlanRequest,
  type RunDetail,
  type RunSnapshotContent,
} from "../../../shared/contracts/index.js";
import {
  insertNodeStateRecord,
  insertRun,
  insertRunNode,
  insertRunSnapshot,
  insertRunStateRecord,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { payloadHashOf } from "../canonicalJson.js";
import { createAgentSnapshot } from "../agents/agentSnapshots.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { appendOrchestrationEvent, orchestrationFailure } from "./orchestrationSupport.js";
import { loadRunDetail } from "./orchestrationViews.js";
import { computePlan } from "./planService.js";

const MAX_BLOCKERS_SHOWN = 5;

/**
 * `workflow.run.start`: the only way a run comes to exist, and only from an explicit confirmation. The server
 * recomputes the plan inside the same transaction that writes the run, so what is started is exactly what the hashed
 * plan described at this moment; a plan that changed since the user looked, or one with a blocker, starts nothing.
 * 7a ends with the run queued: nothing is dispatched and no session is started.
 */
export function createRunCommands(): Command[] {
  const start = defineCommand({
    name: WORKFLOW_RUN_START,
    payloadSchema: startRunInputSchema,
    handler: (tx, input, ctx): CommandOutcome<RunDetail> => {
      if (!input.confirmed) {
        return orchestrationFailure(
          CODES.confirmationRequired,
          "A run starts only after the user explicitly confirms the plan",
          input.workflowId,
        );
      }
      const request: PlanRequest = {
        workflowId: input.workflowId,
        version: input.version,
        projectId: input.projectId,
        goal: input.goal,
        agentIds: input.agentIds,
        concurrencyLimit: input.concurrencyLimit,
        retryPolicy: input.retryPolicy,
        ...(input.timeLimitMs === undefined ? {} : { timeLimitMs: input.timeLimitMs }),
      };
      const computed = computePlan(tx.db, request);
      if (!computed.ok) return computed;
      const { preview, body, version, facts } = computed;
      if (preview.planHash !== input.planHash) {
        return orchestrationFailure(
          CODES.planChanged,
          "The plan changed since it was shown; review the new plan and confirm again",
          input.workflowId,
        );
      }
      if (!preview.startable) {
        const codes = body.blockers.slice(0, MAX_BLOCKERS_SHOWN).map((issue) => issue.code);
        return orchestrationFailure(
          CODES.planNotStartable,
          `The plan has blockers and cannot start: ${codes.join(", ")}`,
          input.workflowId,
        );
      }

      const runId = randomUUID();
      const snapshotId = randomUUID();
      const eventId = randomUUID();
      const at = ctx.now();
      const agents: RunSnapshotContent["agents"] = [];
      const snapshotOfAgent = new Map<string, string>();
      for (const agent of body.agents) {
        const fact = facts.agents.get(agent.agentId);
        if (fact === undefined) throw new Error("a startable plan has an agent without facts");
        const captured = createAgentSnapshot(
          tx,
          { agentId: agent.agentId, runtimeEvidence: facts.runtimes.get(fact.runtimeId)?.evidence ?? [] },
          ctx,
        );
        if (captured.ok === false) throw new Error(`agent snapshot failed for a startable plan: ${captured.error.code}`);
        snapshotOfAgent.set(agent.agentId, captured.data.snapshotId);
        agents.push({
          agentId: agent.agentId,
          agentSnapshotId: captured.data.snapshotId,
          name: captured.data.name,
          runtimeId: captured.data.runtimeId,
          ...(captured.data.model === undefined ? {} : { model: captured.data.model }),
        });
      }

      const content: RunSnapshotContent = {
        definition: {
          workflowId: version.workflowId,
          version: version.version,
          name: version.name,
          ...(version.description === null ? {} : { description: version.description }),
          goal: version.goal,
          nodes: version.nodes,
          edges: version.edges,
          contentHash: version.contentHash,
        },
        runGoal: request.goal,
        dependencyGraph: {
          nodes: body.nodes.map((node) => ({ key: node.key, taskId: node.taskId, stage: node.stage })),
          edges: body.edges,
          externalPrerequisites: body.nodes.flatMap((node) =>
            node.externalPrerequisites.map((external) => ({
              nodeKey: node.key,
              taskId: external.taskId,
              title: external.title,
              lifecycle: external.lifecycle,
            })),
          ),
        },
        agents,
        capabilityEvidence: body.runtimes,
        permissions: body.permissions,
        policy: body.policy,
        confirmation: { confirmed: true, confirmedAt: at, planHash: preview.planHash },
      };
      const contentJson = JSON.stringify(content);
      insertRunSnapshot(tx.db, {
        snapshotId,
        workflowId: version.workflowId,
        workflowVersion: version.version,
        projectId: request.projectId,
        contentJson,
        contentHash: payloadHashOf(content),
        planHash: preview.planHash,
        createdAt: at,
      });
      insertRun(tx.db, {
        runId,
        workflowId: version.workflowId,
        workflowVersion: version.version,
        projectId: request.projectId,
        snapshotId,
        goal: request.goal,
        concurrencyLimit: body.policy.concurrencyLimit,
        maxRetriesPerNode: body.policy.retryPolicy.maxRetriesPerNode,
        timeLimitMs: body.policy.timeLimitMs,
        confirmedAt: at,
        planHash: preview.planHash,
        correlationId: ctx.correlationId,
        createdAt: at,
      });
      appendOrchestrationEvent(
        tx,
        ctx,
        "run",
        runId,
        ORCHESTRATION_EVENT_TYPES.runStarted,
        {
          runId,
          workflowId: version.workflowId,
          workflowVersion: version.version,
          projectId: request.projectId,
          snapshotId,
          planHash: preview.planHash,
          nodeCount: version.nodes.length,
          lifecycle: "queued",
        },
        eventId,
      );
      const evidence: EvidenceRef[] = [{ source: ORCHESTRATION_EVENT_SOURCE, occurredAt: at, eventId, status: "verified" }];
      insertRunStateRecord(tx.db, runId, {
        from: null,
        to: "queued",
        step: 1,
        source: "user",
        evidence,
        eventId,
        correlationId: ctx.correlationId,
        occurredAt: at,
      });
      version.nodes.forEach((node, position) => {
        const nodeId = randomUUID();
        const agentSnapshotId = snapshotOfAgent.get(node.agentId);
        if (agentSnapshotId === undefined) throw new Error("a node's agent has no snapshot");
        insertRunNode(tx.db, {
          nodeId,
          runId,
          nodeKey: node.key,
          position,
          title: node.title,
          taskId: node.taskId,
          agentId: node.agentId,
          agentSnapshotId,
          agentRole: node.agentRole,
          required: node.required,
        });
        insertNodeStateRecord(tx.db, nodeId, {
          from: null,
          to: "pending",
          step: 1,
          source: "user",
          evidence,
          eventId,
          correlationId: ctx.correlationId,
          occurredAt: at,
        });
      });
      const detail = loadRunDetail(tx.db, runId);
      if (detail === undefined) throw new Error("run vanished inside its own transaction");
      return { data: detail };
    },
  });
  return [start];
}
