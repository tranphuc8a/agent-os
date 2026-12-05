import { z } from "zod";
import type { CapabilityReport } from "../../../shared/contracts/index.js";
import type { CapabilityStatus, RuntimeCapabilityReport } from "../../domain/agents/compatibility.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findRuntime, latestCapabilities } from "../../infrastructure/sqlite/runtimeRepository.js";
import type { RuntimeCapabilityReader } from "../agents/runtimeCapabilityReader.js";
import { NO_CAPABILITY_EVIDENCE_SOURCE } from "../agents/runtimeCapabilityReader.js";

const uuid = z.uuid();

/**
 * MOD-02's port backed by MOD-01's persisted evidence: `supported` (which always carries a
 * verified evidence reference) -> verified, `unsupported` -> unsupported, everything else -> unknown.
 * A runtime id that is not a registered runtime is entirely unknown.
 */
export function createDbCapabilityReader(db: Db, clock: () => number = Date.now): RuntimeCapabilityReader {
  return {
    read: (runtimeId): RuntimeCapabilityReport => {
      const unknown: RuntimeCapabilityReport = {
        capabilities: {},
        evidence: [
          { source: NO_CAPABILITY_EVIDENCE_SOURCE, occurredAt: new Date(clock()).toISOString(), status: "unknown" },
        ],
      };
      if (!uuid.safeParse(runtimeId).success || findRuntime(db, runtimeId) === undefined) return unknown;
      const latest = latestCapabilities(db, runtimeId);
      if (latest.evidence.length === 0) return unknown;
      const status = (state: CapabilityReport["capabilities"]["start"]): CapabilityStatus =>
        state === "supported" ? "verified" : state;
      return {
        capabilities: {
          start: status(latest.states.start),
          output: status(latest.states.output),
          stop: status(latest.states.stop),
        },
        evidence: latest.evidence,
      };
    },
  };
}
