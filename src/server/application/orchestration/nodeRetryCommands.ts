import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_TYPES as EVENTS,
  WORKFLOW_NODE_RETRY,
  retryNodeInputSchema,
  type RetryOutcome,
} from "../../../shared/contracts/index.js";
import { checkRetry } from "../../domain/orchestration/controls.js";
import {
  findLatestControl,
  findRun,
  insertRetryAuthorization,
  listRetryAuthorizedAttemptIds,
  listRunAttempts,
  listRunNodes,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { announceRunEvent, orchestrationFailure, ownerEvidence, type OrchestrationContext } from "./orchestrationSupport.js";

/**
 * `workflow.node.retry` (WO-010): the user's confirmed decision to give a node one more attempt after its latest one
 * failed or was cancelled, within the run's retry policy. It only records that decision; the scheduler then
 * dispatches the linked attempt through the one dispatch path (plan facts, MOD-09, concurrency, gate). Nothing retries
 * by itself: without this command a failed attempt stays failed.
 */
export function createNodeRetryCommand(): Command {
  return defineCommand({
    name: WORKFLOW_NODE_RETRY,
    payloadSchema: retryNodeInputSchema,
    handler: (tx, input, ctx): CommandOutcome<RetryOutcome> => {
      const run = findRun(tx.db, input.runId);
      if (run === undefined) return orchestrationFailure(CODES.runNotFound, "Run not found", input.runId);
      const node = listRunNodes(tx.db, run.runId).find((candidate) => candidate.nodeKey === input.nodeKey);
      if (node === undefined) return orchestrationFailure(CODES.nodeNotFound, `The run has no node "${input.nodeKey}"`, run.runId);
      const attempts = listRunAttempts(tx.db, run.runId).filter((attempt) => attempt.nodeId === node.nodeId);
      const latest = attempts.at(-1);
      const control = findLatestControl(tx.db, run.runId);
      const verdict = checkRetry(
        {
          runState: run.status,
          nodeState: node.state,
          maxRetriesPerNode: run.maxRetriesPerNode,
          attempts: attempts.map((attempt) => attempt.state),
          alreadyAuthorized: latest !== undefined && listRetryAuthorizedAttemptIds(tx.db, run.runId).has(latest.attemptId),
          stopping: control !== undefined && control.operation === "stop" && (control.outcome === "pending" || control.outcome === "unknown"),
        },
        input.confirmed,
      );
      if (!verdict.ok) return orchestrationFailure(verdict.code, `Node "${input.nodeKey}": ${verdict.reason}`, run.runId);
      if (latest === undefined) throw new Error("a retry that passed the checks has an attempt");
      const at = ctx.now();
      const opCtx: OrchestrationContext = { now: () => at, correlationId: ctx.correlationId };
      const retriesUsed = attempts.length - 1;
      const eventId = announceRunEvent(tx, opCtx, run.runId, EVENTS.nodeRetryAuthorized, {
        runId: run.runId,
        nodeKey: node.nodeKey,
        previousAttemptId: latest.attemptId,
        retriesUsed,
        retriesAllowed: run.maxRetriesPerNode,
      });
      insertRetryAuthorization(tx.db, {
        retryId: randomUUID(),
        runId: run.runId,
        nodeId: node.nodeId,
        previousAttemptId: latest.attemptId,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        eventId,
        correlationId: ctx.correlationId,
        requestedAt: at,
      });
      return {
        data: {
          runId: run.runId,
          nodeKey: node.nodeKey,
          previousAttemptId: latest.attemptId,
          decision: "authorized",
          retriesUsed,
          retriesAllowed: run.maxRetriesPerNode,
          authorizedAt: at,
          evidence: [ownerEvidence(at, eventId)],
        },
      };
    },
  });
}
