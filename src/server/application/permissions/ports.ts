/**
 * MOD-07 owns the Run and the user-confirmed run policy (concurrency, retry, time limit). MOD-09 only
 * gates dispatch on "the user confirmed a policy for this run" and never invents a value.
 */
export type RunPolicyStatus = "confirmed" | "not_confirmed" | "unknown";

/** What MOD-09 knows about the action it is gating; the run must belong to this project to count as confirmed. */
export type RunPolicyContext = { projectId: string };

export type RunPolicyPort = {
  statusOf(runId: string, context: RunPolicyContext): RunPolicyStatus;
};

/** Fallback when no run source is wired: nothing is confirmed, so no run-bound action is ever dispatched (deny by default). */
export const unconfirmedRunPolicy: RunPolicyPort = { statusOf: () => "unknown" };
