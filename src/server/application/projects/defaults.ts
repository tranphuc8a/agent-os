import { createPathPolicy } from "../../domain/projects/pathPolicy.js";
import { createWorkspaceInspector } from "../../infrastructure/filesystem/workspaceInspector.js";
import { undecidedApprovalGate, type ProjectModuleDeps } from "./ports.js";

/** Real filesystem + the host platform's path rules + no approval decisions. */
export function createDefaultProjectDeps(platform: NodeJS.Platform = process.platform): ProjectModuleDeps {
  const policy = createPathPolicy(platform);
  return { policy, inspector: createWorkspaceInspector(policy), approvalGate: undecidedApprovalGate };
}
