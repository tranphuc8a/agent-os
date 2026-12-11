import { randomUUID } from "node:crypto";
import { ORCHESTRATION_EVENT_TYPES as EVENTS } from "../../../shared/contracts/index.js";
import type { RunControlOrigin } from "../../../shared/contracts/index.js";
import { decideStopSettlement, stopEnd, timeLimitDue } from "../../domain/orchestration/controls.js";
import { isTerminalNodeState, isTerminalRunState, type GateObservation } from "../../domain/orchestration/stateMachine.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  appendControlOutcome,
  appendGateChange,
  appendNodeTransition,
  appendRunTransition,
  countActiveAttempts,
  findControl,
  findLatestControl,
  findRun,
  insertControl,
  listRunNodes,
  readGate,
  type StoredControl,
  type StoredRun,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { withTransaction, type Tx, type UnitOfWorkDeps } from "../unitOfWork.js";
import { announceRunEvent, ownerEvidence, type OrchestrationContext } from "./orchestrationSupport.js";
import { lostOnRestartAttempts } from "./abandonFacts.js";
import type { GateObserver } from "./runControlCommands.js";

function observeSafely(observe: GateObserver, db: Db, runId: string): GateObservation {
  try {
    return observe(db, runId);
  } catch {
    return "unknown";
  }
}

export type StopRequest = { origin: RunControlOrigin; reason?: string };

/** Records a stop as asked (`pending`): nothing is stopped, the gate is not touched, no state of the run changes. */
export function requestStop(tx: Tx, ctx: OrchestrationContext, run: StoredRun, request: StopRequest): string {
  const controlId = randomUUID();
  const at = ctx.now();
  const eventId = announceRunEvent(tx, ctx, run.runId, EVENTS.runControlRecorded, {
    runId: run.runId,
    controlId,
    operation: "stop",
    origin: request.origin,
    outcome: "pending",
  });
  insertControl(
    tx.db,
    {
      controlId,
      runId: run.runId,
      operation: "stop",
      origin: request.origin,
      ...(request.reason === undefined ? {} : { reason: request.reason }),
      eventId,
      correlationId: ctx.correlationId,
      requestedAt: at,
    },
    { evidence: [ownerEvidence(at, eventId, "pending")], eventId },
  );
  return controlId;
}

/** Asks the scheduler to try the sessions of an unsettled stop again (the user asked a second time). */
export function announceStopRedrive(tx: Tx, ctx: OrchestrationContext, control: StoredControl): void {
  announceRunEvent(tx, ctx, control.runId, EVENTS.runControlRecorded, {
    runId: control.runId,
    controlId: control.controlId,
    operation: "stop",
    origin: control.origin,
    outcome: control.outcome,
    redrive: true,
  });
}

function rejectControl(tx: Tx, ctx: OrchestrationContext, control: StoredControl, reason: string): void {
  const eventId = announceRunEvent(tx, ctx, control.runId, EVENTS.runControlRecorded, {
    runId: control.runId,
    controlId: control.controlId,
    operation: control.operation,
    outcome: "rejected",
  });
  appendControlOutcome(tx.db, control.controlId, {
    outcome: "rejected",
    evidence: [ownerEvidence(ctx.now(), eventId)],
    reason,
    eventId,
    correlationId: ctx.correlationId,
    occurredAt: ctx.now(),
  });
}

/** The stop could not be verified (the gate, or a session): the control becomes `unknown`, once, and nothing is claimed. */
function markUnknown(tx: Tx, ctx: OrchestrationContext, control: StoredControl, reason: string): void {
  if (control.outcome !== "pending") return;
  const eventId = announceRunEvent(tx, ctx, control.runId, EVENTS.runControlRecorded, {
    runId: control.runId,
    controlId: control.controlId,
    operation: "stop",
    origin: control.origin,
    outcome: "unknown",
  });
  appendControlOutcome(tx.db, control.controlId, {
    outcome: "unknown",
    evidence: [ownerEvidence(ctx.now(), eventId, "unknown")],
    reason,
    eventId,
    correlationId: ctx.correlationId,
    occurredAt: ctx.now(),
  });
}

/**
 * Takes one unsettled `stop` as far as the evidence goes. The dispatch gate is closed first (evidence: the gate row);
 * the control is `confirmed`, and the run ended, ONLY when the gate is observed closed, no attempt of the run is alive
 * and none was lost on a restart (an end that is only the backend's restart proves nothing about the process). Until then the control stays `pending` (sessions
 * are being stopped) or `unknown` (something could not be verified) and the run keeps its state.
 */
export function settleStopControl(tx: Tx, ctx: OrchestrationContext, controlId: string, observe: GateObserver): StoredControl | undefined {
  const control = findControl(tx.db, controlId);
  if (control === undefined || (control.outcome !== "pending" && control.outcome !== "unknown")) return control;
  const run = findRun(tx.db, control.runId);
  if (run === undefined || isTerminalRunState(run.status)) {
    rejectControl(tx, ctx, control, "the run ended before the stop could be confirmed");
    return findControl(tx.db, controlId);
  }
  let observed = observeSafely(observe, tx.db, run.runId);
  if (observed !== "unknown" && observed.state === "open") {
    const eventId = announceRunEvent(tx, ctx, run.runId, EVENTS.runGateChanged, { runId: run.runId, controlId, to: "closed" });
    appendGateChange(tx.db, run.runId, {
      to: "closed",
      controlId,
      source: control.origin === "time_limit" ? "scheduler" : "user",
      evidence: [ownerEvidence(ctx.now(), eventId)],
      eventId,
      correlationId: ctx.correlationId,
      occurredAt: ctx.now(),
    });
    observed = observeSafely(observe, tx.db, run.runId);
  }
  const settlement = decideStopSettlement(observed, countActiveAttempts(tx.db, run.runId), lostOnRestartAttempts(tx.db, run.runId).length);
  if (settlement.kind === "unverified") {
    markUnknown(tx, ctx, control, "the dispatch gate could not be verified closed");
    return findControl(tx.db, controlId);
  }
  if (settlement.kind === "unverified_process") {
    markUnknown(tx, ctx, control, "an attempt of the run was lost on a restart: nothing proves its process stopped");
    return findControl(tx.db, controlId);
  }
  if (settlement.kind === "wait") return control;

  const gate = readGate(tx.db, run.runId);
  const confirmedEvent = announceRunEvent(tx, ctx, run.runId, EVENTS.runControlRecorded, {
    runId: run.runId,
    controlId,
    operation: "stop",
    origin: control.origin,
    outcome: "confirmed",
  });
  const evidence = [ownerEvidence(ctx.now(), confirmedEvent), ...gate.evidence];
  appendControlOutcome(tx.db, controlId, {
    outcome: "confirmed",
    gateStep: gate.step,
    evidence,
    eventId: confirmedEvent,
    correlationId: ctx.correlationId,
    occurredAt: ctx.now(),
  });
  endRun(tx, ctx, run, control, evidence);
  return findControl(tx.db, controlId);
}

/** The run ends with its stop: nodes that had not ended are cancelled with the reason, then the run itself (task claims are released by the database). */
function endRun(tx: Tx, ctx: OrchestrationContext, run: StoredRun, control: StoredControl, controlEvidence: StoredControl["evidence"]): void {
  const end = stopEnd(control.origin);
  const at = ctx.now();
  const eventId = announceRunEvent(tx, ctx, run.runId, EVENTS.runStateChanged, {
    runId: run.runId,
    from: run.status,
    to: end.to,
    lifecycle: end.to,
    cause: end.cause.kind,
    controlId: control.controlId,
  });
  const evidence = [ownerEvidence(at, eventId), ...controlEvidence];
  const source = control.origin === "time_limit" ? "scheduler" : "user";
  const reason = control.origin === "time_limit" ? "the time limit of the run passed" : (control.reason ?? "stopped by the user");
  for (const node of listRunNodes(tx.db, run.runId)) {
    if (isTerminalNodeState(node.state)) continue;
    appendNodeTransition(tx.db, node.nodeId, {
      to: "cancelled",
      source,
      evidence,
      reason,
      eventId,
      correlationId: ctx.correlationId,
      occurredAt: at,
    });
  }
  const record = { source, evidence, reason, cause: end.cause, eventId, correlationId: ctx.correlationId, occurredAt: at } as const;
  if (end.to === "failed") appendRunTransition(tx.db, run.runId, { to: "failed", ...record });
  else appendRunTransition(tx.db, run.runId, { to: "cancelled", ...record });
}

/**
 * The time limit of a run the user confirmed has passed (by the injected clock): the scheduler asks for a stop of its own
 * (origin `time_limit`), which follows the very same path as the user's stop and ends the run `failed` with the cause
 * `time_limit`, never `completed`. An earlier pause or resume that had not reached a verdict is rejected: the limit wins.
 */
export function expireRunIfDue(uow: UnitOfWorkDeps, clock: () => number, runId: string, observe: GateObserver): void {
  const run = findRun(uow.db, runId);
  if (run === undefined || isTerminalRunState(run.status)) return;
  if (!timeLimitDue(Date.parse(run.confirmedAt), run.timeLimitMs, clock())) return;
  const earlier = findLatestControl(uow.db, runId);
  if (earlier !== undefined && earlier.operation === "stop" && (earlier.outcome === "pending" || earlier.outcome === "unknown")) return;
  withTransaction(uow, (tx) => {
    const fresh = findRun(tx.db, runId);
    if (fresh === undefined || isTerminalRunState(fresh.status)) return;
    const at = new Date(clock()).toISOString();
    const ctx: OrchestrationContext = { now: () => at, correlationId: randomUUID() };
    const open = findLatestControl(tx.db, runId);
    if (open !== undefined && (open.outcome === "pending" || open.outcome === "unknown")) {
      if (open.operation === "stop") return;
      rejectControl(tx, ctx, open, "superseded by the time limit of the run");
    }
    const controlId = requestStop(tx, ctx, fresh, { origin: "time_limit", reason: "time limit reached" });
    settleStopControl(tx, ctx, controlId, observe);
  });
}

/** A session of the run did not confirm that it stopped: the stop becomes `unknown` (never `confirmed`, the run is not ended). */
export function noteStopUnconfirmed(uow: UnitOfWorkDeps, clock: () => number, controlId: string, code: string): void {
  withTransaction(uow, (tx) => {
    const control = findControl(tx.db, controlId);
    if (control === undefined || control.outcome !== "pending") return;
    const at = new Date(clock()).toISOString();
    markUnknown(tx, { now: () => at, correlationId: randomUUID() }, control, `a session of the run did not confirm that it stopped (${code})`);
  });
}
