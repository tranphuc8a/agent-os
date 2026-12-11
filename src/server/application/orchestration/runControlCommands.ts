import { randomUUID } from "node:crypto";
import {
  ORCHESTRATION_ERROR_CODES as CODES,
  ORCHESTRATION_EVENT_SOURCE,
  ORCHESTRATION_EVENT_TYPES as EVENTS,
  WORKFLOW_RUN_PAUSE,
  WORKFLOW_RUN_RESUME,
  pauseRunInputSchema,
  resumeRunInputSchema,
  type EvidenceRef,
  type RunControlOperation,
  type RunControlResult,
  type RunState,
} from "../../../shared/contracts/index.js";
import { runStepsTo } from "../../domain/orchestration/scheduling.js";
import {
  GATE_STATE_OF_OPERATION,
  decideControlOutcome,
  isTerminalRunState,
  type GateObservation,
} from "../../domain/orchestration/stateMachine.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import {
  appendControlOutcome,
  appendGateChange,
  appendRunTransition,
  findControl,
  findLatestControl,
  findRun,
  insertControl,
  readGate,
  type StoredControl,
} from "../../infrastructure/sqlite/orchestrationRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { withTransaction, type Tx, type UnitOfWorkDeps } from "../unitOfWork.js";
import { appendOrchestrationEvent, orchestrationFailure, type OrchestrationContext } from "./orchestrationSupport.js";
import { createRunStopCommand } from "./runStopCommands.js";
import { settleStopControl } from "./runStop.js";
import { toControl, toGate, toRun } from "./orchestrationViews.js";

/** Reads the dispatch gate as the scheduler would see it; `unknown` when it cannot be read (nothing is then confirmed). */
export type GateObserver = (db: Db, runId: string) => GateObservation;

export const readGateObservation: GateObserver = (db, runId) => ({ state: readGate(db, runId).state });

/** Run states a pause may be asked in: the table reaches `paused` only from `running`, the others pass through it. */
const PAUSABLE_STATES: readonly RunState[] = ["queued", "running", "waiting"];

const ownerEvidence = (at: string, eventId: string, status: EvidenceRef["status"] = "verified"): EvidenceRef => ({
  source: ORCHESTRATION_EVENT_SOURCE,
  occurredAt: at,
  eventId,
  status,
});

function announce(
  tx: Tx,
  ctx: OrchestrationContext,
  runId: string,
  type: string,
  payload: Record<string, string | number | boolean | null>,
): string {
  const eventId = randomUUID();
  appendOrchestrationEvent(tx, ctx, "run", runId, type, payload, eventId);
  return eventId;
}

function observeSafely(observe: GateObserver, db: Db, runId: string): GateObservation {
  try {
    return observe(db, runId);
  } catch {
    return "unknown";
  }
}

function reject(tx: Tx, ctx: OrchestrationContext, control: StoredControl, reason: string): void {
  const eventId = announce(tx, ctx, control.runId, EVENTS.runControlRecorded, {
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

/**
 * Takes one pending or unknown control as far as the evidence goes. The control is `confirmed` only when the
 * dispatch gate is observed in the state the operation asks for and that state was written by this very control; the
 * run changes state only after that, and no session is touched (a pause stops dispatching, never a process). A gate
 * that cannot be observed leaves the control `unknown` and the run where it was; a later call settles it.
 */
export function settleControl(tx: Tx, ctx: OrchestrationContext, controlId: string, observe: GateObserver): StoredControl | undefined {
  const control = findControl(tx.db, controlId);
  if (control === undefined || (control.outcome !== "pending" && control.outcome !== "unknown")) return control;
  if (control.operation === "stop") return settleStopControl(tx, ctx, controlId, observe);
  const run = findRun(tx.db, control.runId);
  if (run === undefined || isTerminalRunState(run.status)) {
    reject(tx, ctx, control, "the run ended before the control could be confirmed");
    return findControl(tx.db, controlId);
  }
  const target = GATE_STATE_OF_OPERATION[control.operation];
  let observed = observeSafely(observe, tx.db, run.runId);
  if (observed !== "unknown" && observed.state !== target) {
    const eventId = announce(tx, ctx, run.runId, EVENTS.runGateChanged, { runId: run.runId, controlId, to: target });
    appendGateChange(tx.db, run.runId, {
      to: target,
      controlId,
      source: "user",
      evidence: [ownerEvidence(ctx.now(), eventId)],
      eventId,
      correlationId: ctx.correlationId,
      occurredAt: ctx.now(),
    });
    observed = observeSafely(observe, tx.db, run.runId);
  }
  const gate = readGate(tx.db, run.runId);
  const verdict = decideControlOutcome(control.operation, observed);
  if (verdict === "unknown" || gate.controlId !== controlId) {
    if (control.outcome === "pending") {
      const eventId = announce(tx, ctx, run.runId, EVENTS.runControlRecorded, {
        runId: run.runId,
        controlId,
        operation: control.operation,
        outcome: "unknown",
      });
      appendControlOutcome(tx.db, controlId, {
        outcome: "unknown",
        evidence: [ownerEvidence(ctx.now(), eventId, "unknown")],
        reason: "the dispatch gate could not be verified",
        eventId,
        correlationId: ctx.correlationId,
        occurredAt: ctx.now(),
      });
    }
    return findControl(tx.db, controlId);
  }
  const eventId = announce(tx, ctx, run.runId, EVENTS.runControlRecorded, {
    runId: run.runId,
    controlId,
    operation: control.operation,
    outcome: "confirmed",
  });
  const evidence = [ownerEvidence(ctx.now(), eventId), ...gate.evidence];
  appendControlOutcome(tx.db, controlId, {
    outcome: "confirmed",
    gateStep: gate.step,
    evidence,
    eventId,
    correlationId: ctx.correlationId,
    occurredAt: ctx.now(),
  });
  const to: RunState = control.operation === "resume" ? "running" : "paused";
  const steps = runStepsTo(run.status, to);
  if (steps !== undefined && steps.length > 0) {
    const stateEventId = announce(tx, ctx, run.runId, EVENTS.runStateChanged, {
      runId: run.runId,
      from: run.status,
      to,
      lifecycle: to,
    });
    for (const step of steps) {
      appendRunTransition(tx.db, run.runId, {
        to: step.to,
        source: "user",
        evidence: [ownerEvidence(ctx.now(), stateEventId), ...evidence],
        ...(step.cause === undefined ? {} : { cause: step.cause }),
        eventId: stateEventId,
        correlationId: ctx.correlationId,
        occurredAt: ctx.now(),
      });
    }
  }
  return findControl(tx.db, controlId);
}

/** The controls that did not reach a verdict, settled again (a gate that could not be read before may be readable now). */
export function reconcileControls(uow: UnitOfWorkDeps, observe: GateObserver, clock: () => number, unsettled: readonly string[]): void {
  for (const controlId of unsettled) {
    withTransaction(uow, (tx) => {
      const at = new Date(clock()).toISOString();
      settleControl(tx, { now: () => at, correlationId: randomUUID() }, controlId, observe);
    });
  }
}

function controlCommand(operation: RunControlOperation, observe: GateObserver): Command {
  const schema = operation === "pause" ? pauseRunInputSchema : resumeRunInputSchema;
  return defineCommand({
    name: operation === "pause" ? WORKFLOW_RUN_PAUSE : WORKFLOW_RUN_RESUME,
    payloadSchema: schema,
    handler: (tx, input, ctx): CommandOutcome<RunControlResult> => {
      const run = findRun(tx.db, input.runId);
      if (run === undefined) return orchestrationFailure(CODES.runNotFound, "Run not found", input.runId);
      const code = operation === "pause" ? CODES.notPausable : CODES.notResumable;
      const allowed = operation === "pause" ? PAUSABLE_STATES.includes(run.status) : run.status === "paused";
      if (!allowed) {
        return orchestrationFailure(
          code,
          operation === "pause"
            ? `A run that is ${run.status} cannot be paused; only a queued, running or waiting run can`
            : `A run that is ${run.status} cannot be resumed; only a paused run can`,
          run.runId,
        );
      }
      const open = findLatestControl(tx.db, run.runId);
      if (open !== undefined && (open.outcome === "pending" || open.outcome === "unknown")) {
        return orchestrationFailure(code, "An earlier control of this run is still waiting for confirmation", run.runId);
      }
      const at = ctx.now();
      const opCtx: OrchestrationContext = { now: () => at, correlationId: ctx.correlationId };
      const controlId = randomUUID();
      const eventId = announce(tx, opCtx, run.runId, EVENTS.runControlRecorded, {
        runId: run.runId,
        controlId,
        operation,
        outcome: "pending",
      });
      insertControl(
        tx.db,
        {
          controlId,
          runId: run.runId,
          operation,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          eventId,
          correlationId: ctx.correlationId,
          requestedAt: at,
        },
        { evidence: [ownerEvidence(at, eventId, "pending")], eventId },
      );
      const settled = settleControl(tx, opCtx, controlId, observe);
      const control = settled ?? findControl(tx.db, controlId);
      const after = findRun(tx.db, run.runId);
      if (control === undefined || after === undefined) throw new Error("run control vanished inside its own transaction");
      return { data: { control: toControl(control), run: toRun(after), gate: toGate(readGate(tx.db, run.runId)) } };
    },
  });
}

/** `workflow.run.pause`, `workflow.run.resume` and `workflow.run.stop`: the scheduler-level controls of a run. */
export function createRunControlCommands(observe: GateObserver = readGateObservation): Command[] {
  return [controlCommand("pause", observe), controlCommand("resume", observe), createRunStopCommand(observe)];
}
