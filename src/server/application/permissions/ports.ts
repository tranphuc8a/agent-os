/**
 * MOD-07 owns the Run and the user-confirmed run policy (concurrency, retry, time limit). MOD-09 only
 * gates dispatch on "the user confirmed a policy for this run" and never invents a value.
 */
export type RunPolicyStatus = "confirmed" | "not_confirmed" | "unknown";

export type RunPolicyPort = {
  statusOf(runId: string): RunPolicyStatus;
};

/** Until MOD-07 exists nothing is confirmed, so no run-bound action is ever dispatched (deny by default). */
export const unconfirmedRunPolicy: RunPolicyPort = { statusOf: () => "unknown" };
