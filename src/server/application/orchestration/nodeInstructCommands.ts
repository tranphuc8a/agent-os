import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_TYPES as EVENTS,
  WORKFLOW_NODE_INSTRUCT,
  instructNodeInputSchema,
  type EvidenceRef,
  type InstructionOutcome,
} from "../../../shared/contracts/index.js";
import { checkInstruction, type InstructionCapability } from "../../domain/orchestration/controls.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  findRun,
  insertInstruction,
  listRunAttempts,
  listRunNodes,
  type StoredAttempt,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { payloadHashOf } from "../canonicalJson.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { announceRunEvent, orchestrationFailure, ownerEvidence, type OrchestrationContext } from "./orchestrationSupport.js";
import type { InstructionDelivery, SessionInstructionPort } from "./schedulerPorts.js";

type Prepared =
  | { kind: "skipped" }
  | { kind: "capability"; capability: InstructionCapability }
  | { kind: "delivered"; attemptId: string; sessionId: string; delivery: InstructionDelivery };

const isLive = (attempt: StoredAttempt | undefined): attempt is StoredAttempt =>
  attempt !== undefined && (attempt.state === "pending" || attempt.state === "running");

function liveAttemptOf(db: Db, runId: string, nodeKey: string): { attempt: StoredAttempt | undefined; nodeId: string } | undefined {
  const node = listRunNodes(db, runId).find((candidate) => candidate.nodeKey === nodeKey);
  if (node === undefined) return undefined;
  return { nodeId: node.nodeId, attempt: listRunAttempts(db, runId).filter((candidate) => candidate.nodeId === node.nodeId).at(-1) };
}

/**
 * `workflow.node.instruct` (WO-014): an additional instruction for the live session of a node, handed over through
 * the sessions module's send path and only when the runtime's input capability is VERIFIED. Without that evidence,
 * or without a live session that takes input, nothing is sent and nothing is claimed. The answer is `sent` (the
 * runtime accepted the message, never "the agent read it"), `failed` or `unknown`. The text is delivered and then
 * forgotten: the record keeps its sha256 and length, no event, evidence or log carries it.
 */
export function createNodeInstructCommand(instruction: SessionInstructionPort | undefined): Command {
  return defineCommand({
    name: WORKFLOW_NODE_INSTRUCT,
    payloadSchema: instructNodeInputSchema,
    prepare: async (input, { db }): Promise<Prepared> => {
      if (instruction === undefined) return { kind: "capability", capability: "unknown" };
      const run = findRun(db, input.runId);
      const found = run === undefined ? undefined : liveAttemptOf(db, run.runId, input.nodeKey);
      if (run === undefined || found === undefined || !isLive(found.attempt)) return { kind: "skipped" };
      const { attempt } = found;
      if (!checkInstruction({ runState: run.status, nodeState: "running", attemptLive: true }).ok) return { kind: "skipped" };
      const capability = instruction.capability(attempt.sessionId);
      if (capability !== "verified") return { kind: "capability", capability };
      return { kind: "delivered", attemptId: attempt.attemptId, sessionId: attempt.sessionId, delivery: await instruction.deliver(attempt.sessionId, input.message) };
    },
    handler: (tx, input, ctx, prepared): CommandOutcome<InstructionOutcome> => {
      const run = findRun(tx.db, input.runId);
      if (run === undefined) return orchestrationFailure(CODES.runNotFound, "Run not found", input.runId);
      const found = liveAttemptOf(tx.db, run.runId, input.nodeKey);
      if (found === undefined) return orchestrationFailure(CODES.nodeNotFound, `The run has no node "${input.nodeKey}"`, run.runId);
      const verdict = checkInstruction({ runState: run.status, nodeState: "running", attemptLive: isLive(found.attempt) });
      if (!verdict.ok && prepared.kind !== "delivered") return orchestrationFailure(verdict.code, `Node "${input.nodeKey}": ${verdict.reason}`, run.runId);
      if (prepared.kind === "capability") {
        return orchestrationFailure(
          CODES.capabilityUnverified,
          `The runtime's ability to take additional input is ${prepared.capability}, not verified: nothing was sent`,
          run.runId,
        );
      }
      if (prepared.kind === "skipped") {
        return orchestrationFailure(CODES.instructionNotAccepted, `Node "${input.nodeKey}": no live attempt takes an instruction`, run.runId);
      }
      if (prepared.delivery.kind === "not_accepting") {
        return orchestrationFailure(CODES.instructionNotAccepted, `The session does not take input now (${prepared.delivery.code}): nothing was sent`, run.runId);
      }
      const at = ctx.now();
      const opCtx: OrchestrationContext = { now: () => at, correlationId: ctx.correlationId };
      const { delivery } = prepared;
      const instructionId = randomUUID();
      const outcome: InstructionOutcome["delivery"] = delivery.kind;
      const eventId = announceRunEvent(tx, opCtx, run.runId, EVENTS.nodeInstructionRecorded, {
        runId: run.runId,
        nodeKey: input.nodeKey,
        instructionId,
        attemptId: prepared.attemptId,
        delivery: outcome,
        length: input.message.length,
      });
      const evidence: EvidenceRef[] =
        delivery.kind === "unknown"
          ? [ownerEvidence(at, eventId, "unknown")]
          : [ownerEvidence(at, eventId), ...delivery.evidence];
      insertInstruction(tx.db, {
        instructionId,
        runId: run.runId,
        nodeId: found.nodeId,
        attemptId: prepared.attemptId,
        sessionId: prepared.sessionId,
        delivery: outcome,
        contentSha256: payloadHashOf(input.message),
        length: input.message.length,
        evidence,
        eventId,
        correlationId: ctx.correlationId,
        recordedAt: at,
      });
      return {
        data: {
          instructionId,
          runId: run.runId,
          nodeKey: input.nodeKey,
          attemptId: prepared.attemptId,
          sessionId: prepared.sessionId,
          delivery: outcome,
          length: input.message.length,
          recordedAt: at,
          evidence,
        },
      };
    },
  });
}
