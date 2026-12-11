import { z } from "zod";
import { RUN_TERMINAL_STATES, type RunState } from "../../../shared/contracts/index.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findRun, listRunAgentIds, listRunNodes } from "../../infrastructure/sqlite/orchestrationRepository.js";
import { getProject } from "../../infrastructure/sqlite/projectRepository.js";
import type { RunLookupPort } from "../collaboration/ports.js";
import type { RunPolicyPort } from "../permissions/ports.js";

const uuid = z.uuid();

/**
 * The states in which a run's own policy may still authorize dispatching work (WO-009: pause stops dispatch, and
 * `blocked` and `awaiting_approval` are stops of their own). `waiting` is a run with no live attempt that the scheduler
 * takes back to `running` with its next dispatch (7b); the dispatch gate, not this state, is what pause closes.
 * Everything else, an ended run included, does not.
 */
const DISPATCHABLE_RUN_STATES: readonly RunState[] = ["queued", "running", "waiting"];

/**
 * MOD-09's view of a run: its policy counts as confirmed only for a run that exists, belongs to the project of the
 * action being gated, sits in a state that may dispatch and whose project is not archived. A run only ever exists
 * after the user's confirmation (`workflow.run.start` writes `confirmed_at` and the policy in the same transaction), so
 * existence is the confirmation; a run id that is unknown, malformed or from another project is never confirmed.
 */
export function createRunPolicyPort(db: Db): RunPolicyPort {
  return {
    statusOf: (runId, context) => {
      if (!uuid.safeParse(runId).success) return "unknown";
      const run = findRun(db, runId);
      if (run === undefined) return "unknown";
      if (run.projectId !== context.projectId) return "not_confirmed";
      if (!DISPATCHABLE_RUN_STATES.includes(run.status)) return "not_confirmed";
      return getProject(db, run.projectId)?.lifecycle === "archived" ? "not_confirmed" : "confirmed";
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
        agentIds: listRunAgentIds(db, runId),
      };
    },
  };
}
