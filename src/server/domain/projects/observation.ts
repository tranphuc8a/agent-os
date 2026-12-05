import {
  PROJECT_ERRORS,
  type ProjectErrorCode,
  type SymlinkState,
  type WorkspaceAccessibility,
  type WorkspaceAction,
  type WorkspaceReason,
} from "../../../shared/contracts/index.js";
import { isForbiddenWorkspaceRoot, type ProtectedLocations } from "./forbiddenLocations.js";
import type { PathPolicy } from "./pathPolicy.js";

/** One symlink followed while resolving a path: where it lives and what it pointed at (as read). */
export type LinkCrossing = { at: string; target: string };

export type UnresolvableReason = "symlink_loop" | "dangling_symlink" | "unsupported_link_target" | "io_error";

/** Facts measured on the real filesystem for one absolute path. The inspector produces it; this module only interprets it. */
export type PathObservation =
  | {
      kind: "resolved";
      canonicalPath: string;
      entry: "directory" | "other";
      readable: boolean;
      writable: boolean;
      links: LinkCrossing[];
    }
  | {
      kind: "missing";
      /** Deepest existing, fully resolved ancestor. */
      canonicalAncestor: string;
      ancestorIsDirectory: boolean;
      ancestorWritable: boolean;
      /** Components below the ancestor that do not exist (may contain ".."). */
      remainder: string[];
      links: LinkCrossing[];
    }
  | { kind: "denied"; links: LinkCrossing[] }
  | { kind: "unresolvable"; reason: UnresolvableReason; links: LinkCrossing[] };

export type RootClassification = {
  accessibility: WorkspaceAccessibility;
  reason: WorkspaceReason;
  code: ProjectErrorCode | null;
  /** Set when the root resolved to a directory (even if it is not readable or has changed). */
  canonicalRoot?: string;
  symlink: SymlinkState;
};

const UNRESOLVABLE_REASON: Record<UnresolvableReason, WorkspaceReason> = {
  symlink_loop: "symlink_loop",
  dangling_symlink: "dangling_symlink",
  unsupported_link_target: "unsupported_link_target",
  io_error: "io_error",
};

export function codeForAccessibility(
  accessibility: WorkspaceAccessibility,
  reason: WorkspaceReason,
): ProjectErrorCode | null {
  switch (accessibility) {
    case "available":
      return null;
    case "invalid":
      return reason === "forbidden_location"
        ? PROJECT_ERRORS.PROJECT_WORKSPACE_FORBIDDEN
        : PROJECT_ERRORS.PROJECT_WORKSPACE_INVALID;
    case "inaccessible":
      return PROJECT_ERRORS.PROJECT_WORKSPACE_INACCESSIBLE;
    case "outside_granted_scope":
      return reason === "path_changed" ? PROJECT_ERRORS.PROJECT_PATH_CHANGED : PROJECT_ERRORS.PROJECT_OUTSIDE_SCOPE;
    case "unknown":
      return reason === "symlink_loop" || reason === "dangling_symlink" || reason === "unsupported_link_target"
        ? PROJECT_ERRORS.PROJECT_SYMLINK_BLOCKED
        : PROJECT_ERRORS.PROJECT_WORKSPACE_UNKNOWN;
  }
}

function symlinkStateOf(links: readonly LinkCrossing[], unresolved: boolean): SymlinkState {
  if (unresolved) return "unknown";
  return links.length > 0 ? "resolved" : "none";
}

/**
 * Interprets the observation of a project's workspace root. `grantedRoot` is the canonical root
 * the user granted earlier: a root that now resolves elsewhere is NOT silently re-granted, it is
 * reported as outside the granted scope (PR-007: no implicit scope change).
 */
export function classifyRoot(
  observation: PathObservation,
  policy: PathPolicy,
  grantedRoot?: string,
  protectedLocations?: ProtectedLocations,
): RootClassification {
  const make = (
    accessibility: WorkspaceAccessibility,
    reason: WorkspaceReason,
    symlink: SymlinkState,
    canonicalRoot?: string,
  ): RootClassification => ({
    accessibility,
    reason,
    code: codeForAccessibility(accessibility, reason),
    symlink,
    ...(canonicalRoot === undefined ? {} : { canonicalRoot }),
  });

  switch (observation.kind) {
    case "missing":
      return make("invalid", "missing", symlinkStateOf(observation.links, false));
    case "denied":
      return make("inaccessible", "permission_denied", "unknown");
    case "unresolvable":
      return make("unknown", UNRESOLVABLE_REASON[observation.reason], "unknown");
    case "resolved": {
      const symlink = symlinkStateOf(observation.links, false);
      if (observation.entry !== "directory") return make("invalid", "not_directory", symlink);
      if (policy.equal(policy.rootOf(observation.canonicalPath), observation.canonicalPath)) {
        return make("invalid", "filesystem_root", symlink);
      }
      if (isForbiddenWorkspaceRoot(policy, observation.canonicalPath, protectedLocations)) {
        return make("invalid", "forbidden_location", symlink);
      }
      if (!observation.readable) {
        return make("inaccessible", "permission_denied", symlink, observation.canonicalPath);
      }
      if (grantedRoot !== undefined && !policy.equal(grantedRoot, observation.canonicalPath)) {
        return make("outside_granted_scope", "path_changed", symlink, observation.canonicalPath);
      }
      return make("available", "ok", symlink, observation.canonicalPath);
    }
  }
}

export type TargetClassification = {
  canonicalPath?: string;
  insideWorkspace: boolean;
  symlink: SymlinkState;
  accessibility: WorkspaceAccessibility;
  reason: "ok" | "target_missing" | "target_inaccessible" | "outside_scope" | "scope_unverified";
};

/**
 * Whether the target is inside the workspace could not be established (denied, unresolvable, or an
 * unresolvable ".."). One uniform answer: it never says WHY, so a caller cannot probe what lies outside.
 */
const SCOPE_UNVERIFIED: TargetClassification = {
  insideWorkspace: false,
  symlink: "unknown",
  accessibility: "outside_granted_scope",
  reason: "scope_unverified",
};

/**
 * Interprets the observation of a requested path against the canonical workspace root.
 * Scope is judged first (so existence outside the workspace is not disclosed), then existence,
 * then the permission the action needs. Anything not positively established is not `available`.
 */
export function classifyTarget(
  observation: PathObservation,
  root: string,
  action: WorkspaceAction,
  policy: PathPolicy,
): TargetClassification {
  const needsWrite = action !== "read";
  switch (observation.kind) {
    case "denied":
    case "unresolvable":
      return SCOPE_UNVERIFIED;
    case "resolved": {
      const inside = policy.isInside(root, observation.canonicalPath);
      const base = { canonicalPath: observation.canonicalPath, insideWorkspace: inside };
      const hasLinks = observation.links.length > 0;
      if (!inside) {
        return {
          ...base,
          symlink: hasLinks ? "blocked" : "none",
          accessibility: "outside_granted_scope",
          reason: "outside_scope",
        };
      }
      const symlink: SymlinkState = hasLinks ? "resolved" : "none";
      const permitted = needsWrite ? observation.writable : observation.readable;
      return permitted
        ? { ...base, symlink, accessibility: "available", reason: "ok" }
        : { ...base, symlink, accessibility: "inaccessible", reason: "target_inaccessible" };
    }
    case "missing": {
      if (observation.remainder.includes("..")) return SCOPE_UNVERIFIED;
      const canonicalPath = [observation.canonicalAncestor, ...observation.remainder].reduce((acc, part) =>
        policy.path.join(acc, part),
      );
      const inside = policy.isInside(root, observation.canonicalAncestor);
      const hasLinks = observation.links.length > 0;
      if (!inside) {
        return {
          canonicalPath,
          insideWorkspace: false,
          symlink: hasLinks ? "blocked" : "none",
          accessibility: "outside_granted_scope",
          reason: "outside_scope",
        };
      }
      const symlink: SymlinkState = hasLinks ? "resolved" : "none";
      const base = { canonicalPath, insideWorkspace: true, symlink };
      const creates = action === "create" || action === "write";
      if (!creates || !observation.ancestorIsDirectory) {
        return { ...base, accessibility: "invalid", reason: "target_missing" };
      }
      return observation.ancestorWritable
        ? { ...base, accessibility: "available", reason: "ok" }
        : { ...base, accessibility: "inaccessible", reason: "target_inaccessible" };
    }
  }
}
