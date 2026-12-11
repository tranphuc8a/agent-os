import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_TYPES as EVENTS,
  WORKFLOW_NODE_INSTRUCT,
  instructNodeInputSchema,
  type EvidenceRef,
  type InstructionOutcome,
} from "../../../shared/contracts/index.js";
import { checkInstruction, isStopUnsettled, type ControlVerdict, type InstructionCapability } from "../../domain/orchestration/controls.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  findLatestControl,
  findRun,
  insertInstruction,
  listRunAttempts,
  listRunNodes,
  readGate,
  type StoredAttempt,
  type StoredRun,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { payloadHashOf } from "../canonicalJson.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { announceRunEvent, orchestrationFailure, ownerEvidence, type OrchestrationContext } from "./orchestrationSupport.js";
import type { InstructionDelivery, SessionInstructionPort } from "./schedulerPorts.js";

type Prepared =
  | { kind: "skipped" }
  | { kind: "capability"; capability: InstructionCapability }
  | { kind: "delivered"; attemptId: string; sessionId: string; delivery: InstructionDelivery };

type Target = { run: StoredRun; nodeId: string; attempt: StoredAttempt | undefined; verdict: ControlVerdict };

const isLive = (attempt: StoredAttempt | undefined): attempt is StoredAttempt =>
  attempt !== undefined && (attempt.state === "pending" || attempt.state === "running");

/** The run, the node and its latest attempt as they are now, with what the domain says about instructing them. */
function targetOf(db: Db, runId: string, nodeKey: string): { run: StoredRun } | { run: StoredRun; node: Target } | undefined {
  const run = findRun(db, runId);
  if (run === undefined) return undefined;
  const node = listRunNodes(db, runId).find((candidate) => candidate.nodeKey === nodeKey);
  if (node === undefined) return { run };
  const attempt = listRunAttempts(db, runId).filter((candidate) => candidate.nodeId === node.nodeId).at(-1);
  const verdict = checkInstruction({
    runState: run.status,
    nodeState: node.state,
    attemptLive: isLive(attempt),
    gate: readGate(db, runId).state,
    stopping: isStopUnsettled(findLatestControl(db, runId)),
  });
  return { run, node: { run, nodeId: node.nodeId, attempt, verdict } };
}

/**
 * `workflow.node.instruct` (WO-014): an additional instruction for the live session of a node, handed over through
 * the sessions module's send path and only when the runtime's input capability is VERIFIED. Without that evidence,
 * or without a live session that takes input, or while the run is paused or being stopped, nothing is sent and
 * nothing is claimed. The answer is `sent` (the runtime accepted the message, never "the agent read it"), `failed` or
 * `unknown`. The text is delivered and then forgotten: the record keeps its sha256 and length, no event, evidence or
 * log carries it.
 *
 * The send happens in `prepare`, outside the transaction (ADR 0010), where the framework's replay check cannot see a
 * request that is still being served. So the same request (same commandId and payload) arriving while the first is in
 * flight, or before its transaction committed, shares the first one's delivery: the message goes out once. A delivery
 * is remembered (without any text) for a bounded number of requests; refusals are not, so they are decided afresh.
 */
export function createNodeInstructCommand(instruction: SessionInstructionPort | undefined): Command {
  const inflight = new Map<string, Promise<Prepared>>();
  const REMEMBERED_DELIVERIES = 256;

  const prepareOnce = async (runId: string, nodeKey: string, message: string, db: Db): Promise<Prepared> => {
    if (instruction === undefined) return { kind: "capability", capability: "unknown" };
    const found = targetOf(db, runId, nodeKey);
    if (found === undefined || !("node" in found) || !found.node.verdict.ok || !isLive(found.node.attempt)) return { kind: "skipped" };
    const { attempt } = found.node;
    const capability = instruction.capability(attempt.sessionId);
    if (capability !== "verified") return { kind: "capability", capability };
    return { kind: "delivered", attemptId: attempt.attemptId, sessionId: attempt.sessionId, delivery: await instruction.deliver(attempt.sessionId, message) };
  };

  return defineCommand({
    name: WORKFLOW_NODE_INSTRUCT,
    payloadSchema: instructNodeInputSchema,
    prepare: (input, { db, commandId }): Promise<Prepared> => {
      const key = `${commandId}:${payloadHashOf(input)}`;
      const shared = inflight.get(key);
      if (shared !== undefined) return shared;
      const task = prepareOnce(input.runId, input.nodeKey, input.message, db);
      void task.then(
        (result) => {
          if (result.kind !== "delivered" || result.delivery.kind === "not_accepting") inflight.delete(key);
        },
        () => inflight.delete(key),
      );
      inflight.set(key, task);
      if (inflight.size > REMEMBERED_DELIVERIES) inflight.delete(inflight.keys().next().value as string);
      return task;
    },
    handler: (tx, input, ctx, prepared): CommandOutcome<InstructionOutcome> => {
      const found = targetOf(tx.db, input.runId, input.nodeKey);
      if (found === undefined) return orchestrationFailure(CODES.runNotFound, "Run not found", input.runId);
      if (!("node" in found)) return orchestrationFailure(CODES.nodeNotFound, `The run has no node "${input.nodeKey}"`, found.run.runId);
      const { run, nodeId, verdict } = found.node;
      if (prepared.kind !== "delivered") {
        if (!verdict.ok) return orchestrationFailure(verdict.code, `Node "${input.nodeKey}": ${verdict.reason}`, run.runId);
        if (prepared.kind === "capability") {
          return orchestrationFailure(
            CODES.capabilityUnverified,
            `The runtime's ability to take additional input is ${prepared.capability}, not verified: nothing was sent`,
            run.runId,
          );
        }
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
        delivery.kind === "unknown" ? [ownerEvidence(at, eventId, "unknown")] : [ownerEvidence(at, eventId), ...delivery.evidence];
      insertInstruction(tx.db, {
        instructionId,
        runId: run.runId,
        nodeId,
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
