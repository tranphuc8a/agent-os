import type { EvidenceRef, RuntimeStopResult } from "../../../shared/contracts/index.js";
import type { StopCoverage, StopEvidence } from "../process/index.js";

export const CLAUDE_STOP_EVIDENCE_SOURCE = "runtime.claude-code.stop";

/**
 * Coverage that is the best the platform can do without a process table (macOS: the group; Windows: the root pid
 * after `taskkill /T`). A stop confirmed at that scope is `verified` FOR THAT SCOPE and says so in its source.
 * Linux has a process table: there, anything short of the full coverage is not enough to call a stop verified.
 */
function isBestEffortScope(evidence: StopEvidence): boolean {
  const { coverage, scanSupported } = evidence.verification;
  if (evidence.platform === "win32") return coverage === "pid";
  return coverage === "process_group" && !scanSupported;
}

/** The scope appended to the evidence source when the stop did not cover descendants. */
const SCOPE_SUFFIX: Readonly<Record<StopCoverage, string>> = {
  process_group_and_descendants: "",
  process_group_and_process_table: ".process_table",
  process_group: ".process_group",
  pid: ".pid",
};

export function stopDetailOf(evidence: StopEvidence): string {
  const { coverage, descendants } = evidence.verification;
  const counts =
    descendants === undefined
      ? ""
      : `;tracked=${String(descendants.tracked)};survivors=${String(descendants.survivors)};unreadable=${String(descendants.unreadable)}`;
  return `coverage=${coverage}${counts}`;
}

/**
 * `verified` only when the tree is confirmed dead AND the coverage is the full one for a platform that can scan
 * (`process_group_and_descendants`), or the best the platform offers (the scope is then named in `source`).
 * A confirmed-dead group on Linux whose scan could not run to the end is `unknown`: it may have left a survivor.
 */
export function stopEvidenceRef(evidence: StopEvidence): EvidenceRef {
  const { coverage } = evidence.verification;
  const full = coverage === "process_group_and_descendants";
  const verified = evidence.confirmedDead && (full || isBestEffortScope(evidence));
  return {
    source: `${CLAUDE_STOP_EVIDENCE_SOURCE}${SCOPE_SUFFIX[coverage]}`,
    occurredAt: evidence.completedAt,
    status: verified ? "verified" : "unknown",
    detail: stopDetailOf(evidence),
  };
}

export function stopLifecycleOf(evidence: StopEvidence, ref: EvidenceRef): RuntimeStopResult["lifecycle"] {
  if (ref.status === "verified") return "stopped";
  if (evidence.confirmedDead) return "unknown";
  return evidence.signals.some((signal) => signal.outcome === "failed") ? "failed" : "unknown";
}
