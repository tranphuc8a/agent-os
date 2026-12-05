import {
  TASK_EVENT_SOURCE,
  type DependencyLifecycle,
  type EvidenceRef,
  type TaskLifecycle,
} from "../../../shared/contracts/index.js";

/** What the evaluation knows about the predecessor; `outcome*` come from its status history. */
export type PredecessorFacts = {
  taskId: string;
  title: string;
  lifecycle: TaskLifecycle;
  /** The committed transition into the predecessor's current terminal state, when it is terminal. */
  terminalTransition?: { eventId: string; occurredAt: string };
};

export type DependencyEvaluation = {
  lifecycle: DependencyLifecycle;
  evidence: EvidenceRef[];
  reason?: string;
};

const label = (facts: PredecessorFacts) => `prerequisite "${facts.title}" (${facts.taskId})`;

/**
 * Design MOD-04 §4. `satisfied` only with verified completion evidence of the predecessor (the
 * MOD-04 completion gate committed it, referenced by its event); a failed predecessor makes the
 * dependency `failed` WITHOUT failing the dependent; a cancelled or blocked predecessor can not
 * lead to a valid dispatch (`blocked`); anything else is `unsatisfied`.
 */
export function evaluateDependency(facts: PredecessorFacts): DependencyEvaluation {
  const reference = facts.terminalTransition;
  const evidenceOf = (status: EvidenceRef["status"]): EvidenceRef[] =>
    reference === undefined
      ? []
      : [{ source: TASK_EVENT_SOURCE, occurredAt: reference.occurredAt, eventId: reference.eventId, status }];
  switch (facts.lifecycle) {
    case "completed":
      if (reference === undefined) {
        return {
          lifecycle: "unsatisfied",
          evidence: [],
          reason: `${label(facts)} is completed but has no verified completion evidence`,
        };
      }
      return { lifecycle: "satisfied", evidence: evidenceOf("verified") };
    case "failed":
      return {
        lifecycle: "failed",
        evidence: evidenceOf("verified"),
        reason: `${label(facts)} failed${reference === undefined ? "" : ` (event ${reference.eventId})`}`,
      };
    case "cancelled":
      return {
        lifecycle: "blocked",
        evidence: evidenceOf("verified"),
        reason: `${label(facts)} was cancelled and can never be satisfied`,
      };
    case "blocked":
      return {
        lifecycle: "blocked",
        evidence: [],
        reason: `${label(facts)} is itself blocked`,
      };
    default:
      return {
        lifecycle: "unsatisfied",
        evidence: [],
        reason: `${label(facts)} is ${facts.lifecycle}, not completed`,
      };
  }
}

/** Dispatch needs every prerequisite satisfied; the first failed/blocked/unsatisfied one decides the code. */
export type PrerequisiteVerdict =
  | { ok: true }
  | { ok: false; kind: "failed" | "unsatisfied"; reasons: string[] };

export function judgePrerequisites(
  evaluations: readonly { evaluation: DependencyEvaluation }[],
): PrerequisiteVerdict {
  const open = evaluations.filter((entry) => entry.evaluation.lifecycle !== "satisfied");
  if (open.length === 0) return { ok: true };
  const reasons = open.map((entry) => entry.evaluation.reason ?? "prerequisite not satisfied");
  const failed = open.some((entry) => entry.evaluation.lifecycle === "failed");
  return { ok: false, kind: failed ? "failed" : "unsatisfied", reasons };
}
