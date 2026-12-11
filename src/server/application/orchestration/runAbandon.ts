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
import { checkAbandon, type AbandonFacts } from "../../domain/orchestration/controls.js";
import { isTerminalNodeState } from "../../domain/orchestration/stateMachine.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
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
  type StoredControl,
  type StoredRun,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import type { Tx } from "../unitOfWork.js";
import { announceRunEvent, orchestrationFailure, ownerEvidence, type OrchestrationContext } from "./orchestrationSupport.js";
import { toRun } from "./orchestrationViews.js";

/** What the abandon decision rests on, read from stored state: the same facts `recovery` in a run's view uses. */
export function abandonFactsOf(db: Db, run: StoredRun, nowMs: number): AbandonFacts {
  const latest = findLatestControl(db, run.runId);
  return {
    runState: run.status,
    latest:
      latest === undefined
        ? undefined
        : { operation: latest.operation, origin: latest.origin, outcome: latest.outcome, requestedAtMs: Date.parse(latest.requestedAt) },
    liveAttempts: listLiveAttempts(db, run.runId).length,
    nowMs,
  };
}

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
 * Closes a run whose stop has no proof that its process ended, because the USER said so (and acknowledged that nothing
 * proves it). Nothing here pretends the session stopped: the session is not touched (its owner, MOD-05, keeps whatever it
 * knows and the user can still stop it there), the abandoned attempts are `cancelled` with the reason
 * `abandoned_unverified` and `unknown` evidence, the stop control is `rejected` (not `confirmed`), the nodes that had not
 * ended are cancelled, and the run is `cancelled` with the cause `abandoned_unverified`. The database releases the task
 * claims with the run and accepts this end only for a run with a recorded abandonment. Never `completed`.
 */
export function abandonRun(
  tx: Tx,
  ctx: OrchestrationContext,
  run: StoredRun,
  control: StoredControl,
  reason: string | undefined,
): AbandonOutcome {
  const at = ctx.now();
  const live = listLiveAttempts(tx.db, run.runId);
  const nodes = listRunNodes(tx.db, run.runId);
  const attempts = listRunAttempts(tx.db, run.runId);
  const abandonmentId = randomUUID();
  const eventId = announceRunEvent(tx, ctx, run.runId, EVENTS.runAbandoned, {
    runId: run.runId,
    controlId: control.controlId,
    abandonmentId,
    unresolvedAttempts: live.length,
    processStopUnverified: true,
  });
  const decision = decisionEvidence(at, eventId);
  const unverified = unverifiedStopEvidence(at, eventId);
  insertAbandonment(tx.db, {
    abandonmentId,
    runId: run.runId,
    controlId: control.controlId,
    unresolvedAttempts: live.length,
    ...(reason === undefined ? {} : { reason }),
    evidence: [decision, unverified],
    eventId,
    correlationId: ctx.correlationId,
    abandonedAt: at,
  });
  const abandoned = live.map((attempt) => {
    const node = nodes.find((candidate) => candidate.nodeId === attempt.nodeId);
    appendAttemptTransition(tx.db, attempt.attemptId, {
      to: "cancelled",
      source: "user",
      evidence: [unverified],
      reason: ABANDONED_UNVERIFIED_REASON,
      eventId,
      correlationId: ctx.correlationId,
      occurredAt: at,
    });
    const stored = attempts.find((candidate) => candidate.attemptId === attempt.attemptId);
    return { nodeKey: node?.nodeKey ?? "?", attemptId: attempt.attemptId, attemptNumber: stored?.attemptNumber ?? 1 };
  });
  appendControlOutcome(tx.db, control.controlId, {
    outcome: "rejected",
    evidence: [decision],
    reason: "abandoned by the user: the stop was never verified",
    eventId,
    correlationId: ctx.correlationId,
    occurredAt: at,
  });
  const why = reason ?? "abandoned by the user; the process was not proven stopped";
  for (const node of nodes) {
    if (isTerminalNodeState(node.state)) continue;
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
  return { run: toRun(after), abandonmentId, abandonedAttempts: abandoned, processStopUnverified: true, abandonedAt: at, evidence: [decision, unverified] };
}

/**
 * `workflow.run.abandon`: the way out of a stop the runtime never proved. Valid only while the run's newest control is
 * a stop (the user's or the time limit's) that has had no verdict for ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS and an
 * attempt is still alive, and only with `confirmed` and `acknowledgeUnverifiedStop` both true. The browser sends the run
 * and an optional reason, nothing else: it cannot write a state, an evidence item or a time.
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
      const control = findLatestControl(tx.db, run.runId);
      if (control === undefined) throw new Error("an abandonable run has a stop control");
      const opCtx: OrchestrationContext = { now: () => at, correlationId: ctx.correlationId };
      return { data: abandonRun(tx, opCtx, run, control, input.reason) };
    },
  });
}
