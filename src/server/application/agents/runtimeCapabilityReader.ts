import type { RuntimeCapabilityReport } from "../../domain/agents/compatibility.js";

/**
 * Port to the backend-owned MOD-01 capability use cases. MOD-02 never reads runtime processes.
 * Implementations must be synchronous (they run inside request handling and transactions) and
 * must return only evidence that exists; a capability they cannot vouch for is left out (= unknown).
 */
export interface RuntimeCapabilityReader {
  read(runtimeId: string): RuntimeCapabilityReport;
}

export const NO_CAPABILITY_EVIDENCE_SOURCE = "runtime.capabilities";

/** Default until MOD-01 exists: every capability is unknown and the evidence says so. */
export function createUnknownCapabilityReader(clock: () => number = Date.now): RuntimeCapabilityReader {
  return {
    read: () => ({
      capabilities: {},
      evidence: [
        {
          source: NO_CAPABILITY_EVIDENCE_SOURCE,
          occurredAt: new Date(clock()).toISOString(),
          status: "unknown",
        },
      ],
    }),
  };
}
