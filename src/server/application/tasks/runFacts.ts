import type { EvidenceRef } from "../../../shared/contracts/index.js";
import { checkCompletion } from "../../domain/tasks/acceptance.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { listCriteria, listPrerequisiteRows } from "../../infrastructure/sqlite/taskRepository.js";
import { buildDependencies } from "./taskViews.js";

/**
 * MOD-04's verdict on a task's required acceptance criteria, from its stored criteria and with MOD-04's own rule
 * (at least one required criterion, every required one verified): a task without a required criterion is never
 * `verified`. The evidence is what the owners recorded, each item verified.
 */
export function readAcceptanceEvidence(db: Db, taskId: string): { verified: boolean; evidence: EvidenceRef[] } {
  const criteria = listCriteria(db, taskId);
  const evidence = criteria.filter((criterion) => criterion.required).flatMap((criterion) => criterion.evidence);
  const verified = checkCompletion(criteria).ok && evidence.some((item) => item.status === "verified");
  return { verified, evidence };
}

/** The prerequisites of a task that are not part of the run (the run's own are nodes), evaluated now by MOD-04. */
export function externalPrerequisites(
  db: Db,
  taskId: string,
  inside: ReadonlySet<string>,
): { taskId: string; lifecycle: "unsatisfied" | "satisfied" | "failed" | "blocked" }[] {
  const rows = listPrerequisiteRows(db, taskId).filter((row) => !inside.has(row.predecessorTaskId));
  return buildDependencies(db, rows).map((dependency) => ({ taskId: dependency.predecessorTaskId, lifecycle: dependency.lifecycle }));
}
