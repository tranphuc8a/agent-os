import {
  FILESYSTEM_EVIDENCE_SOURCE,
  PROJECT_ERRORS,
  type CanonicalPathCheck,
  type EvidenceRef,
  type WorkspaceAccessibility,
  type WorkspaceAction,
  type WorkspaceActionTarget,
  type WorkspaceGuardReason,
  type WorkspaceGuardResult,
  workspaceActionSchema,
} from "../../../shared/contracts/index.js";
import { isInsideDataDir } from "../../domain/projects/forbiddenLocations.js";
import { decideForTarget, type GuardVerdict } from "../../domain/projects/guard.js";
import { classifyTarget, codeForAccessibility, type PathObservation } from "../../domain/projects/observation.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { getLiveGrant, getProject } from "../../infrastructure/sqlite/projectRepository.js";
import type { ProjectModuleDeps } from "./ports.js";
import { resolveProtectedLocations } from "./protectedLocations.js";
import { observeRoot } from "./rootInspection.js";

export type WorkspaceGuardDeps = ProjectModuleDeps & {
  db: Db;
  /** UTC ISO-8601 clock for evidence; defaults to the system clock. */
  now?: () => string;
};

export type WorkspaceGuard = {
  checkWorkspaceAccess(target: WorkspaceActionTarget): WorkspaceGuardResult;
};

/**
 * Guard behind MOD-09's `enforce` for any file or process action in a project's workspace
 * (design MOD-03 §4). Other modules must NOT call it directly: it audits nothing and an approved decision
 * can be peeked repeatedly; they call MOD-09 `enforce` (see tests/unit/server/guardUsage.test.ts).
 * Read-only: it rechecks the real filesystem on every call, records nothing and executes nothing.
 * `allow` is returned only when scope, existence, permission and symlinks are positively established
 * and the action is a normal in-scope read/write/create, or when MOD-09 reports an approved decision
 * for the exact request. Unknown is never `allow`.
 */
export function checkWorkspaceAccess(deps: WorkspaceGuardDeps, target: WorkspaceActionTarget): WorkspaceGuardResult {
  const now = (deps.now ?? (() => new Date().toISOString()))();
  const { policy } = deps;

  const evidence = (status: EvidenceRef["status"]): EvidenceRef[] => [
    { source: FILESYSTEM_EVIDENCE_SOURCE, occurredAt: now, status },
  ];
  const blocked = (
    reason: WorkspaceGuardReason,
    accessibility: WorkspaceAccessibility,
    workspaceRoot: string,
    code = codeForAccessibility(accessibility, "ok"),
    ev: EvidenceRef[] = [],
  ): WorkspaceGuardResult => ({
    decision: "blocked",
    reason,
    code,
    check: {
      projectId: target.projectId,
      requestedPath: target.requestedPath,
      workspaceRoot,
      insideWorkspace: false,
      symlink: "unknown",
      accessibility,
      evidence: ev,
    },
  });

  const parsedAction = workspaceActionSchema.safeParse(target.action);
  if (!parsedAction.success) {
    return blocked("action_unsupported", "invalid", "", PROJECT_ERRORS.PROJECT_WORKSPACE_INVALID);
  }
  const action = parsedAction.data;

  const project = getProject(deps.db, target.projectId);
  if (project === undefined) {
    return blocked("project_not_found", "unknown", "", PROJECT_ERRORS.PROJECT_NOT_FOUND);
  }
  if (project.lifecycle === "archived") {
    return blocked("project_archived", "unknown", project.workspacePath, PROJECT_ERRORS.PROJECT_ARCHIVED);
  }
  const grant = getLiveGrant(deps.db, project.projectId);
  if (grant === undefined || grant.lifecycle !== "granted") {
    return blocked(
      "grant_not_granted",
      "unknown",
      grant?.canonicalWorkspaceRoot ?? project.workspacePath,
      PROJECT_ERRORS.PROJECT_WORKSPACE_UNKNOWN,
    );
  }

  const root = observeRoot(deps, {
    projectId: project.projectId,
    workspacePath: project.workspacePath,
    grantedRoot: grant.canonicalWorkspaceRoot,
    now,
  });
  if (root.classification.accessibility !== "available") {
    const { evidence: rootEvidence } = root.describe();
    return blocked(
      "workspace_not_available",
      root.classification.accessibility,
      grant.canonicalWorkspaceRoot,
      root.classification.code,
      [rootEvidence],
    );
  }
  const workspaceRoot = grant.canonicalWorkspaceRoot;

  const form = policy.classify(target.requestedPath);
  if (form === "unsupported_form") {
    return blocked("path_unsupported", "outside_granted_scope", workspaceRoot, PROJECT_ERRORS.PROJECT_OUTSIDE_SCOPE);
  }
  if (form === "malformed" || target.requestedPath === "") {
    return blocked("path_malformed", "invalid", workspaceRoot, PROJECT_ERRORS.PROJECT_WORKSPACE_INVALID);
  }
  // Concatenate instead of path.join: ".." must be resolved physically (after symlinks), not lexically.
  const absolute = form === "absolute" ? target.requestedPath : `${workspaceRoot}${policy.sep}${target.requestedPath}`;
  const observation: PathObservation = deps.inspector.inspect(absolute);
  const classified = classifyTarget(observation, workspaceRoot, action, policy);

  const check: CanonicalPathCheck = {
    projectId: project.projectId,
    requestedPath: target.requestedPath,
    // A canonical path outside the workspace is never shown: it would map the filesystem for the caller.
    ...(classified.insideWorkspace && classified.canonicalPath !== undefined
      ? { canonicalPath: classified.canonicalPath }
      : {}),
    workspaceRoot,
    insideWorkspace: classified.insideWorkspace,
    symlink: classified.symlink,
    accessibility: classified.accessibility,
    evidence: evidence(classified.reason === "scope_unverified" ? "unknown" : "verified"),
  };
  if (
    classified.canonicalPath !== undefined &&
    isInsideDataDir(policy, classified.canonicalPath, resolveProtectedLocations(deps))
  ) {
    return {
      decision: "blocked",
      reason: "target_forbidden",
      code: PROJECT_ERRORS.PROJECT_WORKSPACE_FORBIDDEN,
      check,
    };
  }
  const verdict = decideForTarget(classified, action);
  const scope = { workspaceRoot: check.workspaceRoot, grantId: grant.grantId };
  return { ...applyApproval(deps, target, action, classified.canonicalPath, scope, verdict), check };
}

function applyApproval(
  deps: WorkspaceGuardDeps,
  target: WorkspaceActionTarget,
  action: WorkspaceAction,
  canonicalTarget: string | undefined,
  scope: { workspaceRoot: string; grantId: string },
  verdict: GuardVerdict,
): GuardVerdict {
  if (verdict.decision !== "approval_required" || canonicalTarget === undefined) return verdict;
  const decision = deps.approvalGate.evaluate({
    projectId: target.projectId,
    action,
    canonicalTarget,
    workspaceRoot: scope.workspaceRoot,
    grantId: scope.grantId,
    ...(target.runId === undefined ? {} : { runId: target.runId }),
    ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
    cause: verdict.reason === "outside_scope" ? "outside_scope" : "destructive_action",
  });
  switch (decision.status) {
    case "approved":
      return { decision: "allow", reason: "approved", code: null };
    case "denied":
      return { decision: "blocked", reason: "approval_denied", code: verdict.code };
    case "pending":
      return { ...verdict, reason: "approval_pending" };
    case "none":
      return { ...verdict, reason: "approval_not_decided" };
  }
}

export function createWorkspaceGuard(deps: WorkspaceGuardDeps): WorkspaceGuard {
  return { checkWorkspaceAccess: (target) => checkWorkspaceAccess(deps, target) };
}
