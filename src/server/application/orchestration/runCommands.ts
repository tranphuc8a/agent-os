import { lostOnRestartAttempts } from "./abandonFacts.js";
import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_SOURCE,
  ORCHESTRATION_EVENT_TYPES,
  WORKFLOW_RUN_CANCEL,
  WORKFLOW_RUN_START,
  cancelRunInputSchema,
  startRunInputSchema,
  type EvidenceRef,
  type PlanRequest,
  type RunDetail,
  type RunSnapshotContent,
} from "../../../shared/contracts/index.js";
import { checkRunCancel, isTerminalNodeState } from "../../domain/orchestration/stateMachine.js";
import {
  appendNodeTransition,
  appendRunTransition,
  countActiveAttempts,
  findActiveRunOfTask,
  findRun,
  insertRun,
  insertRunNode,
  insertRunSnapshot,
  listRunNodes,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { payloadHashOf } from "../canonicalJson.js";
import { createAgentSnapshot } from "../agents/agentSnapshots.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { appendOrchestrationEvent, orchestrationFailure } from "./orchestrationSupport.js";
import { loadRunDetail } from "./orchestrationViews.js";
import { agentConfigHash, computePlan } from "./planService.js";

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
      for (const node of version.nodes) {
        const holder = findActiveRunOfTask(tx.db, node.taskId);
        if (holder !== undefined) {
          return orchestrationFailure(
            CODES.taskAlreadyActive,
            `Node "${node.key}": the task already belongs to a run that has not ended`,
            node.taskId,
          );
        }
      }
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
        if (agentConfigHash(captured.data) !== fact.configHash) throw new Error("an agent changed inside the start transaction");
        snapshotOfAgent.set(agent.agentId, captured.data.snapshotId);
        agents.push({
          agentId: agent.agentId,
          agentSnapshotId: captured.data.snapshotId,
          name: captured.data.name,
          runtimeId: captured.data.runtimeId,
          ...(captured.data.model === undefined ? {} : { model: captured.data.model }),
          configHash: fact.configHash,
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
          nodes: body.nodes.map((node) => {
            if (node.taskContentHash === undefined) throw new Error("a startable plan has a node without its task content");
            return { key: node.key, taskId: node.taskId, stage: node.stage, taskContentHash: node.taskContentHash };
          }),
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
        appendNodeTransition(tx.db, nodeId, {
          to: "pending",
          source: "user",
          evidence,
          eventId,
          correlationId: ctx.correlationId,
          occurredAt: at,
        });
      });
      appendRunTransition(tx.db, runId, {
        to: "queued",
        source: "user",
        evidence,
        eventId,
        correlationId: ctx.correlationId,
        occurredAt: at,
      });
      const detail = loadRunDetail(tx.db, runId);
      if (detail === undefined) throw new Error("run vanished inside its own transaction");
      return { data: detail };
    },
  });

  const cancel = defineCommand({
    name: WORKFLOW_RUN_CANCEL,
    payloadSchema: cancelRunInputSchema,
    handler: (tx, input, ctx): CommandOutcome<RunDetail> => {
      const run = findRun(tx.db, input.runId);
      if (run === undefined) return orchestrationFailure(CODES.runNotFound, "Run not found", input.runId);
      const verdict = checkRunCancel(run.status, countActiveAttempts(tx.db, run.runId));
      if (!verdict.ok) {
        return orchestrationFailure(
          verdict.code === "active_attempt" ? CODES.hasActiveAttempt : CODES.notCancellable,
          `Run ${run.runId}: ${verdict.reason}`,
          run.runId,
        );
      }
      if (lostOnRestartAttempts(tx.db, run.runId).length > 0) {
        return orchestrationFailure(
          CODES.hasUnverifiedProcess,
          `Run ${run.runId}: an attempt was lost on a restart and nothing proves its process ended; cancelling would release the tasks over it. Retry the node, or abandon the run (workflow.run.abandon)`,
          run.runId,
        );
      }
      const eventId = randomUUID();
      const at = ctx.now();
      appendOrchestrationEvent(
        tx,
        ctx,
        "run",
        run.runId,
        ORCHESTRATION_EVENT_TYPES.runCancelled,
        { runId: run.runId, workflowId: run.workflowId, projectId: run.projectId, from: run.status, lifecycle: "cancelled" },
        eventId,
      );
      const evidence: EvidenceRef[] = [{ source: ORCHESTRATION_EVENT_SOURCE, occurredAt: at, eventId, status: "verified" }];
      const reason = input.reason ?? "cancelled by the user";
      for (const node of listRunNodes(tx.db, run.runId)) {
        if (isTerminalNodeState(node.state)) continue;
        appendNodeTransition(tx.db, node.nodeId, {
          to: "cancelled",
          source: "user",
          evidence,
          reason,
          eventId,
          correlationId: ctx.correlationId,
          occurredAt: at,
        });
      }
      appendRunTransition(tx.db, run.runId, {
        to: "cancelled",
        source: "user",
        evidence,
        reason,
        eventId,
        correlationId: ctx.correlationId,
        occurredAt: at,
      });
      const detail = loadRunDetail(tx.db, run.runId);
      if (detail === undefined) throw new Error("run vanished inside its own transaction");
      return { data: detail };
    },
  });
  return [start, cancel];
}
