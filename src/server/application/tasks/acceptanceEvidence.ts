import {
  BROWSER_EVIDENCE_SOURCE,
  TASK_ERROR_CODES,
  TASK_EVENT_TYPES,
  type AcceptanceCriterion,
  type EvidenceRef,
} from "../../../shared/contracts/index.js";
import { canTransitionCriterion, isTerminalTask } from "../../domain/tasks/taskRules.js";
import { findTask, listCriteria, saveCriterion } from "../../infrastructure/sqlite/taskRepository.js";
import type { Tx } from "../unitOfWork.js";
import { appendTaskEvent, taskFailure, type TaskEventContext, type TaskOutcome } from "./taskSupport.js";

export type AcceptanceOutcome = "verified" | "failed" | "unavailable";

export type RecordAcceptanceOutcomeInput = {
  taskId: string;
  acceptanceCriterionId: string;
  outcome: AcceptanceOutcome;
  evidence: readonly EvidenceRef[];
};

/**
 * BACKEND-INTERNAL use case for the modules that really own a fact (MOD-07 runs, MOD-14 artifacts):
 * not reachable from the browser. `verified` needs at least one evidence item, every item
 * `verified`, and none sourced from the browser (`user.claimed`). Only a `pending` criterion can
 * change (contracts.md transition map); verified/failed/unavailable are final.
 */
export function recordAcceptanceOutcome(
  tx: Tx,
  ctx: TaskEventContext,
  input: RecordAcceptanceOutcomeInput,
): TaskOutcome<AcceptanceCriterion> {
  const task = findTask(tx.db, input.taskId);
  if (task === undefined) return taskFailure(TASK_ERROR_CODES.notFound, "Task not found", input.taskId);
  if (isTerminalTask(task.lifecycle)) {
    return taskFailure(TASK_ERROR_CODES.terminalImmutable, `The task is ${task.lifecycle}`, task.taskId);
  }
  const criterion = listCriteria(tx.db, task.taskId).find(
    (candidate) => candidate.acceptanceCriterionId === input.acceptanceCriterionId,
  );
  if (criterion === undefined) {
    return taskFailure(TASK_ERROR_CODES.criterionNotFound, "Acceptance criterion not found", task.taskId);
  }
  const to: AcceptanceCriterion["lifecycle"] = input.outcome;
  if (!canTransitionCriterion(criterion.lifecycle, to)) {
    return taskFailure(
      TASK_ERROR_CODES.criterionFinal,
      `The criterion is already ${criterion.lifecycle}`,
      task.taskId,
    );
  }
  if (input.outcome === "verified") {
    const trusted =
      input.evidence.length > 0 &&
      input.evidence.every((item) => item.status === "verified" && item.source !== BROWSER_EVIDENCE_SOURCE);
    if (!trusted) {
      return taskFailure(
        TASK_ERROR_CODES.evidenceNotOwnerVerified,
        "A criterion is verified only by owner evidence with status verified; browser claims never verify",
        task.taskId,
      );
    }
  }
  const at = ctx.now();
  const updated: AcceptanceCriterion = {
    ...criterion,
    lifecycle: to,
    evidence: [...criterion.evidence, ...input.evidence],
    ...(input.outcome === "verified" ? { verifiedAt: at } : {}),
  };
  saveCriterion(tx.db, updated, at);
  appendTaskEvent(
    tx,
    ctx,
    task.taskId,
    input.outcome === "verified" ? TASK_EVENT_TYPES.criterionVerified : TASK_EVENT_TYPES.criterionChanged,
    {
      taskId: task.taskId,
      projectId: task.projectId,
      acceptanceCriterionId: criterion.acceptanceCriterionId,
      from: criterion.lifecycle,
      to,
      evidenceCount: input.evidence.length,
    },
  );
  return { ok: true, data: updated };
}

/** Shorthand used by owners that only ever verify (see recordAcceptanceOutcome). */
export function recordVerifiedAcceptanceEvidence(
  tx: Tx,
  ctx: TaskEventContext,
  input: Omit<RecordAcceptanceOutcomeInput, "outcome">,
): TaskOutcome<AcceptanceCriterion> {
  return recordAcceptanceOutcome(tx, ctx, { ...input, outcome: "verified" });
}
