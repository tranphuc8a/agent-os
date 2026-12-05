import type { WorkspaceAction } from "../../../shared/contracts/index.js";
import type { PathPolicy } from "../../domain/projects/pathPolicy.js";
import type { WorkspaceInspector } from "../../infrastructure/filesystem/workspaceInspector.js";

/** What MOD-03 asks MOD-09 about: always bound to action, canonical target, scope and run. */
export type ApprovalRequest = {
  projectId: string;
  action: WorkspaceAction;
  /** Canonical target (verified filesystem evidence), never the requested spelling. */
  canonicalTarget: string;
  workspaceRoot: string;
  /** The live grant the check ran under; an approval for another (revoked and re-issued) grant never applies. */
  grantId: string;
  runId?: string;
  agentId?: string;
  /** Additive: a caller that acts for one session binds the approval to it. */
  sessionId?: string;
  /** Why approval is needed. */
  cause: "outside_scope" | "destructive_action";
};

/**
 * `none`: no decision exists yet (the caller must obtain one; nothing may execute).
 * Only `approved` ever turns approval_required into allow.
 */
export type ApprovalDecision =
  | { status: "none" }
  | { status: "pending"; approvalId: string }
  | { status: "approved"; approvalId: string }
  | { status: "denied"; approvalId: string };

/**
 * Port to MOD-09 (`application/permissions/approvalGate.ts`).
 *
 * Principle (review C2/L6): this peek can answer `approved` any number of times, so it is NOT an enforcement
 * point. The raw guard (`checkWorkspaceAccess`) may only be called by the modules listed in
 * tests/unit/server/guardUsage.test.ts (today: the guard itself and MOD-09's authorization service). Every
 * module that acts on the workspace (sessions, runs, tools) must call MOD-09's `enforce`, which audits the
 * decision and consumes an approval once.
 *
 * MOD-09 owns approval persistence and decisions;
 * MOD-03 only asks whether an exact, already decided approval covers this request. Must be synchronous and
 * side-effect free from MOD-03's point of view: it is a peek, and it never consumes an approval (executors
 * consume through MOD-09's `enforce`).
 */
export type ApprovalGate = {
  evaluate(request: ApprovalRequest): ApprovalDecision;
};

/** Default when no MOD-09 module is wired (unit tests): never a decision, so approval_required never becomes allow. */
export const undecidedApprovalGate: ApprovalGate = { evaluate: () => ({ status: "none" }) };

/** Absolute locations the application owns; supplied by the bootstrap, never read from the environment here. */
export type ProtectedPaths = { dataDir?: string; homedir?: string };

export type ProjectModuleDeps = {
  policy: PathPolicy;
  inspector: WorkspaceInspector;
  approvalGate: ApprovalGate;
  /** The data directory and the user's home are never a workspace (nor is anything inside the data directory). */
  protectedPaths?: ProtectedPaths;
};
