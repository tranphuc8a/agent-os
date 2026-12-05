import {
  FILESYSTEM_EVIDENCE_SOURCE,
  type EvidenceRef,
  type WorkspaceInspection,
} from "../../../shared/contracts/index.js";
import { classifyRoot, type PathObservation, type RootClassification } from "../../domain/projects/observation.js";
import type { ProjectModuleDeps } from "./ports.js";
import { resolveProtectedLocations } from "./protectedLocations.js";

export type RootObservation = {
  classification: RootClassification;
  /** Builds the evidence ref (optionally linked to the event that records it) and the full inspection DTO. */
  describe(eventId?: string): { evidence: EvidenceRef; inspection: WorkspaceInspection };
};

/**
 * One real filesystem inspection of a workspace root. `grantedRoot` is the canonical root the user
 * granted earlier (omit for a first/explicitly re-granted path).
 */
export function observeRoot(
  deps: ProjectModuleDeps,
  input: { projectId: string; workspacePath: string; grantedRoot?: string; now: string },
): RootObservation {
  // A stored path that is not absolute on this platform (data moved between machines) cannot be inspected.
  const observation: PathObservation =
    deps.policy.classify(input.workspacePath) === "absolute"
      ? deps.inspector.inspect(input.workspacePath)
      : { kind: "missing", canonicalAncestor: "", ancestorIsDirectory: false, ancestorWritable: false, remainder: [], links: [] };
  const classification = classifyRoot(observation, deps.policy, input.grantedRoot, resolveProtectedLocations(deps));
  return {
    classification,
    describe: (eventId) => {
      const evidence: EvidenceRef = {
        source: FILESYSTEM_EVIDENCE_SOURCE,
        occurredAt: input.now,
        status: classification.accessibility === "unknown" ? "unknown" : "verified",
        ...(eventId === undefined ? {} : { eventId }),
      };
      const inspection: WorkspaceInspection = {
        check: {
          projectId: input.projectId,
          requestedPath: input.workspacePath,
          ...(classification.canonicalRoot === undefined ? {} : { canonicalPath: classification.canonicalRoot }),
          workspaceRoot: input.grantedRoot ?? classification.canonicalRoot ?? input.workspacePath,
          insideWorkspace: classification.accessibility === "available",
          symlink: classification.symlink,
          accessibility: classification.accessibility,
          evidence: [evidence],
        },
        code: classification.code,
        reason: classification.reason,
      };
      return { evidence, inspection };
    },
  };
}
