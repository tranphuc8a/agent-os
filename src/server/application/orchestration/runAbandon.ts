import { randomUUID } from "node:crypto";
import {
  ABANDONED_UNVERIFIED_REASON,
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_SOURCE,
  ORCHESTRATION_EVENT_TYPES as EVENTS,
  WORKFLOW_RUN_ABANDON,
  abandonRunInputSchema,
  type AbandonOutcome,
  type EvidenceRef,
} from "../../../shared/contracts/index.js";
import { checkAbandon, isStopUnsettled, isUnsettled } from "../../domain/orchestration/controls.js";
import { isTerminalNodeState } from "../../domain/orchestration/stateMachine.js";
import {
  appendAttemptTransition,
  appendControlOutcome,
  appendNodeTransition,
  appendRunTransition,
  findLatestControl,
  findRun,
  insertAbandonment,
  listLiveAttempts,
  listRunAttempts,
  listRunNodes,
  type StoredRun,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import type { Tx } from "../unitOfWork.js";
import { announceRunEvent, orchestrationFailure, ownerEvidence, type OrchestrationContext } from "./orchestrationSupport.js";
import { abandonFactsOf, lostOnRestartAttempts } from "./abandonFacts.js";
import { toRun } from "./orchestrationViews.js";

/**
 * Evidence that is what it says: the user's decision was recorded (verified), and nothing proved the process stopped
 * (unknown). The second item is the only one an abandoned attempt carries, so no reader can take that attempt for one
 * whose end was verified.
 */
const decisionEvidence = (at: string, eventId: string): EvidenceRef => ownerEvidence(at, eventId, "verified");
const unverifiedStopEvidence = (at: string, eventId: string): EvidenceRef => ({
  source: ORCHESTRATION_EVENT_SOURCE,
  occurredAt: at,
  eventId,
  status: "unknown",
  detail: "abandoned by the user; the process was not proven stopped",
});

/**
 * Closes a run whose process nothing proves ended, because the USER said so (and acknowledged that nothing proves it):
 * either its stop never got proof, or an attempt was lost on a restart. Nothing here pretends the session stopped: the
 * session is not touched (its owner, MOD-05, keeps whatever it knows and the user can still stop it there), the live
 * attempts are `cancelled` with the reason `abandoned_unverified` and `unknown` evidence, the attempts lost on a restart
 * stay `failed` (that is what is known about them), an unsettled control is `rejected` (never `confirmed`), the nodes
 * that had not ended are cancelled, and the run is `cancelled` with the cause `abandoned_unverified`. The database
 * releases the task claims with the run and accepts this end only for a run with a recorded abandonment. Never
 * `completed`. The same events as a stop's end are published (attempt, node, control, run), after the commit.
 */
export function abandonRun(tx: Tx, ctx: OrchestrationContext, run: StoredRun, reason: string | undefined): AbandonOutcome {
  const at = ctx.now();
  const live = listLiveAttempts(tx.db, run.runId);
  const lost = lostOnRestartAttempts(tx.db, run.runId);
  const nodes = listRunNodes(tx.db, run.runId);
  const attempts = listRunAttempts(tx.db, run.runId);
  const latest = findLatestControl(tx.db, run.runId);
  const unsettled = isUnsettled(latest) ? latest : undefined;
  const stop = isStopUnsettled(latest) ? latest : undefined;
  const nodeKeyOf = (nodeId: string): string => nodes.find((candidate) => candidate.nodeId === nodeId)?.nodeKey ?? "?";
  const lostSummary = lost.map((attempt) => ({ nodeKey: nodeKeyOf(attempt.nodeId), attemptNumber: attempt.attemptNumber }));
  const abandonmentId = randomUUID();
  const eventId = announceRunEvent(tx, ctx, run.runId, EVENTS.runAbandoned, {
    runId: run.runId,
    ...(stop === undefined ? {} : { controlId: stop.controlId }),
    abandonmentId,
    unresolvedAttempts: live.length,
    lostAttempts: lost.length,
    processStopUnverified: true,
  });
  const decision = decisionEvidence(at, eventId);
  const unverified = unverifiedStopEvidence(at, eventId);
  insertAbandonment(tx.db, {
    abandonmentId,
    runId: run.runId,
    ...(stop === undefined ? {} : { controlId: stop.controlId }),
    unresolvedAttempts: live.length,
    lostAttempts: lost.length,
    ...(reason === undefined ? {} : { reason }),
    evidence: [decision, unverified],
    eventId,
    correlationId: ctx.correlationId,
    abandonedAt: at,
  });
  const abandoned = live.map((attempt) => {
    const stored = attempts.find((candidate) => candidate.attemptId === attempt.attemptId);
    const nodeKey = nodeKeyOf(attempt.nodeId);
    const attemptNumber = stored?.attemptNumber ?? 1;
    announceRunEvent(tx, ctx, run.runId, EVENTS.attemptStateChanged, {
      runId: run.runId,
      nodeKey,
      attemptId: attempt.attemptId,
      attemptNumber,
      from: stored?.state ?? "running",
      to: "cancelled",
      reasonCode: ABANDONED_UNVERIFIED_REASON,
    });
    appendAttemptTransition(tx.db, attempt.attemptId, {
      to: "cancelled",
      source: "user",
      evidence: [unverified],
      reason: ABANDONED_UNVERIFIED_REASON,
      eventId,
      correlationId: ctx.correlationId,
      occurredAt: at,
    });
    return { nodeKey, attemptId: attempt.attemptId, attemptNumber };
  });
  if (unsettled !== undefined) {
    announceRunEvent(tx, ctx, run.runId, EVENTS.runControlRecorded, {
      runId: run.runId,
      controlId: unsettled.controlId,
      operation: unsettled.operation,
      outcome: "rejected",
    });
    appendControlOutcome(tx.db, unsettled.controlId, {
      outcome: "rejected",
      evidence: [decision],
      reason: "abandoned by the user: the process was never verified stopped",
      eventId,
      correlationId: ctx.correlationId,
      occurredAt: at,
    });
  }
  const why = reason ?? "abandoned by the user; the process was not proven stopped";
  for (const node of nodes) {
    if (isTerminalNodeState(node.state)) continue;
    announceRunEvent(tx, ctx, run.runId, EVENTS.nodeStateChanged, {
      runId: run.runId,
      nodeKey: node.nodeKey,
      from: node.state,
      to: "cancelled",
      cause: ABANDONED_UNVERIFIED_REASON,
    });
    appendNodeTransition(tx.db, node.nodeId, {
      to: "cancelled",
      source: "user",
      evidence: [decision],
      reason: why,
      eventId,
      correlationId: ctx.correlationId,
      occurredAt: at,
    });
  }
  announceRunEvent(tx, ctx, run.runId, EVENTS.runStateChanged, {
    runId: run.runId,
    from: run.status,
    to: "cancelled",
    lifecycle: "cancelled",
    cause: ABANDONED_UNVERIFIED_REASON,
    ...(stop === undefined ? {} : { controlId: stop.controlId }),
  });
  appendRunTransition(tx.db, run.runId, {
    to: "cancelled",
    source: "user",
    evidence: [decision, unverified],
    reason: why,
    cause: { kind: "abandoned_unverified" },
    eventId,
    correlationId: ctx.correlationId,
    occurredAt: at,
  });
  const after = findRun(tx.db, run.runId);
  if (after === undefined) throw new Error("run vanished inside its own transaction");
  return {
    run: toRun(after),
    abandonmentId,
    abandonedAttempts: abandoned,
    lostAttempts: lostSummary,
    processStopUnverified: true,
    abandonedAt: at,
    evidence: [decision, unverified],
  };
}

/**
 * `workflow.run.abandon`: the way out of a run whose process nothing proves ended. Valid only (see `abandonAvailability`)
 * while a stop (the user's or the time limit's) has had no verdict for ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS and an
 * attempt is alive or lost on a restart, or while an attempt is lost on a restart, nothing is alive and no stop waits;
 * and only with `confirmed` and `acknowledgeUnverifiedStop` both true. The browser sends the run and an optional reason,
 * nothing else: it cannot write a state, an evidence item or a time.
 */
export function createRunAbandonCommand(): Command {
  return defineCommand({
    name: WORKFLOW_RUN_ABANDON,
    payloadSchema: abandonRunInputSchema,
    handler: (tx, input, ctx): CommandOutcome<AbandonOutcome> => {
      const run = findRun(tx.db, input.runId);
      if (run === undefined) return orchestrationFailure(CODES.runNotFound, "Run not found", input.runId);
      const at = ctx.now();
      const verdict = checkAbandon(abandonFactsOf(tx.db, run, Date.parse(at)), input.confirmed, input.acknowledgeUnverifiedStop);
      if (!verdict.ok) return orchestrationFailure(verdict.code, verdict.reason, run.runId);
      const opCtx: OrchestrationContext = { now: () => at, correlationId: ctx.correlationId };
      return { data: abandonRun(tx, opCtx, run, input.reason) };
    },
  });
}
