import { z } from "zod";
import { RUN_TERMINAL_STATES } from "../../../shared/contracts/index.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findRun, listRunNodes } from "../../infrastructure/sqlite/orchestrationRepository.js";
import type { RunLookupPort } from "../collaboration/ports.js";
import type { RunPolicyPort } from "../permissions/ports.js";

const uuid = z.uuid();

/**
 * MOD-09's view of a run: its policy counts as confirmed only for a run that exists, belongs to the project of the
 * action being gated and has not ended. A run only ever exists after the user's confirmation (`workflow.run.start`
 * writes `confirmed_at` and the policy in the same transaction), so existence is the confirmation; a run id that is
 * unknown, malformed or from another project is never confirmed.
 */
export function createRunPolicyPort(db: Db): RunPolicyPort {
  return {
    statusOf: (runId, context) => {
      if (!uuid.safeParse(runId).success) return "unknown";
      const run = findRun(db, runId);
      if (run === undefined) return "unknown";
      if (run.projectId !== context.projectId) return "not_confirmed";
      return RUN_TERMINAL_STATES.includes(run.status) ? "not_confirmed" : "confirmed";
    },
  };
}

/** MOD-06's lookup: a run is verified from stored state, with the project and the tasks of its steps. */
export function createRunLookupPort(db: Db): RunLookupPort {
  return {
    lookup: (runId) => {
      if (!uuid.safeParse(runId).success) return { status: "not_found" };
      const run = findRun(db, runId);
      if (run === undefined) return { status: "not_found" };
      if (RUN_TERMINAL_STATES.includes(run.status)) return { status: "closed" };
      return {
        status: "verified",
        projectId: run.projectId,
        taskIds: listRunNodes(db, runId).map((node) => node.taskId),
      };
    },
  };
}
