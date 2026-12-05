import type { AcceptanceCriterion } from "../../../shared/contracts/index.js";

export type CompletionVerdict =
  | { ok: true }
  | { ok: false; kind: "missing" | "unavailable"; criterionIds: string[]; message: string };

/**
 * Completion gate (TK-002, contracts.md "Transaction and publication rules"): every REQUIRED
 * criterion must be `verified`, and at least one required criterion must exist, because a task
 * with nothing to verify has no evidence that it is done. Optional criteria never substitute for
 * required evidence.
 */
export function checkCompletion(criteria: readonly AcceptanceCriterion[]): CompletionVerdict {
  const required = criteria.filter((criterion) => criterion.required);
  if (required.length === 0) {
    return {
      ok: false,
      kind: "missing",
      criterionIds: [],
      message: "The task has no required acceptance criterion, so there is no verified evidence it is done",
    };
  }
  const unavailable = required.filter((criterion) => criterion.lifecycle === "unavailable");
  const notVerified = required.filter((criterion) => criterion.lifecycle !== "verified");
  if (unavailable.length > 0) {
    return {
      ok: false,
      kind: "unavailable",
      criterionIds: unavailable.map((criterion) => criterion.acceptanceCriterionId),
      message: `Required acceptance evidence is unavailable for criteria: ${unavailable
        .map((criterion) => criterion.acceptanceCriterionId)
        .join(", ")}`,
    };
  }
  if (notVerified.length > 0) {
    return {
      ok: false,
      kind: "missing",
      criterionIds: notVerified.map((criterion) => criterion.acceptanceCriterionId),
      message: `Required acceptance criteria are not verified: ${notVerified
        .map((criterion) => criterion.acceptanceCriterionId)
        .join(", ")}`,
    };
  }
  return { ok: true };
}
