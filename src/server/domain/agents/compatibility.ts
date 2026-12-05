import type {
  AgentCompatibilityRequest,
  AgentCompatibilityResult,
  EvidenceRef,
} from "../../../shared/contracts/index.js";

export type CapabilityName = "start" | "output" | "stop";
export type CapabilityStatus = "verified" | "unsupported" | "unknown";

/** What MOD-01 knows about a runtime. A capability that is absent here is `unknown`. */
export type RuntimeCapabilityReport = {
  capabilities: Partial<Record<CapabilityName, CapabilityStatus>>;
  evidence: EvidenceRef[];
};

const CAPABILITY_NAMES: readonly CapabilityName[] = ["start", "output", "stop"];

export function requiredCapabilityNames(required: AgentCompatibilityRequest["requiredCapabilities"]): CapabilityName[] {
  return CAPABILITY_NAMES.filter((name) => required[name] === true);
}

/**
 * Compatible only when EVERY required capability is verified AND the report carries at least one
 * verified evidence reference. Any unsupported capability is incompatible. Everything else
 * (missing, unknown, verified-without-evidence) is unknown: compatibility is never inferred.
 */
export function evaluateCompatibility(
  runtimeId: string,
  required: AgentCompatibilityRequest["requiredCapabilities"],
  report: RuntimeCapabilityReport,
): Omit<AgentCompatibilityResult, "evidence"> {
  const names = requiredCapabilityNames(required);
  const statusOf = (name: CapabilityName): CapabilityStatus => report.capabilities[name] ?? "unknown";
  const unsupported = names.filter((name) => statusOf(name) === "unsupported");
  if (unsupported.length > 0) {
    return {
      compatible: "incompatible",
      runtimeId,
      reason: `Runtime does not support: ${unsupported.join(", ")}. Change the agent configuration or choose another runtime.`,
    };
  }
  const unverified = names.filter((name) => statusOf(name) !== "verified");
  if (unverified.length > 0) {
    return {
      compatible: "unknown",
      runtimeId,
      reason: `No verified evidence for: ${unverified.join(", ")}. Compatibility is not assumed.`,
    };
  }
  if (!report.evidence.some((evidence) => evidence.status === "verified")) {
    return {
      compatible: "unknown",
      runtimeId,
      reason: "Capabilities are reported as verified but no verified evidence reference was supplied.",
    };
  }
  return { compatible: "compatible", runtimeId, reason: "All required capabilities are verified." };
}
