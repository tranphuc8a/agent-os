import {
  ORCHESTRATION_ERROR_CODES as CODES,
  WORKFLOW_RUN_STOP,
  stopRunInputSchema,
  type RunControlResult,
} from "../../../shared/contracts/index.js";
import { checkRunStop } from "../../domain/orchestration/controls.js";
import { findControl, findLatestControl, findRun, readGate } from "../../infrastructure/sqlite/orchestrationRepository.js";
import { defineCommand, type Command, type CommandOutcome } from "../commands.js";
import { orchestrationFailure, type OrchestrationContext } from "./orchestrationSupport.js";
import { toControl, toGate, toRun } from "./orchestrationViews.js";
import { announceStopRedrive, requestStop, settleStopControl } from "./runStop.js";
import type { GateObserver } from "./runControlCommands.js";

/**
 * `workflow.run.stop`: asks to stop a run. The request is recorded (`pending`), the dispatch gate is closed with
 * evidence, and the sessions of the run's live attempts are stopped by the scheduler through the sessions module
 * (never from here, never from the browser). The run is cancelled only once every attempt ended with evidence; a
 * session that cannot be proven stopped leaves the control `unknown` and the run where it was. A second request
 * while a stop is unsettled does not make a second control: it asks the first one to be tried again.
 */
export function createRunStopCommand(observe: GateObserver): Command {
  return defineCommand({
    name: WORKFLOW_RUN_STOP,
    payloadSchema: stopRunInputSchema,
    handler: (tx, input, ctx): CommandOutcome<RunControlResult> => {
      const run = findRun(tx.db, input.runId);
      if (run === undefined) return orchestrationFailure(CODES.runNotFound, "Run not found", input.runId);
      const latest = findLatestControl(tx.db, run.runId);
      const verdict = checkRunStop(
        run.status,
        input.confirmed,
        latest === undefined ? undefined : { operation: latest.operation, origin: latest.origin, outcome: latest.outcome },
      );
      if (!verdict.ok) return orchestrationFailure(verdict.code, verdict.reason, run.runId);
      const at = ctx.now();
      const opCtx: OrchestrationContext = { now: () => at, correlationId: ctx.correlationId };
      let controlId: string;
      if (verdict.redrive && latest !== undefined) {
        controlId = latest.controlId;
        announceStopRedrive(tx, opCtx, latest);
      } else {
        controlId = requestStop(tx, opCtx, run, { origin: "user", ...(input.reason === undefined ? {} : { reason: input.reason }) });
      }
      const control = settleStopControl(tx, opCtx, controlId, observe) ?? findControl(tx.db, controlId);
      const after = findRun(tx.db, run.runId);
      if (control === undefined || after === undefined) throw new Error("run control vanished inside its own transaction");
      return { data: { control: toControl(control), run: toRun(after), gate: toGate(readGate(tx.db, run.runId)) } };
    },
  });
}
