import os from "node:os";
import { createPathPolicy } from "../../domain/projects/pathPolicy.js";
import { createWorkspaceInspector } from "../../infrastructure/filesystem/workspaceInspector.js";
import { undecidedApprovalGate, type ProjectModuleDeps, type ProtectedPaths } from "./ports.js";

/** Real filesystem + the host platform's path rules + no approval decisions. */
export function createDefaultProjectDeps(
  platform: NodeJS.Platform = process.platform,
  protectedPaths: ProtectedPaths = { homedir: os.homedir() },
): ProjectModuleDeps {
  const policy = createPathPolicy(platform);
  return { policy, inspector: createWorkspaceInspector(policy), approvalGate: undecidedApprovalGate, protectedPaths };
}
