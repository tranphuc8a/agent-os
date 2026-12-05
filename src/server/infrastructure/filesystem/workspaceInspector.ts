import fs from "node:fs";
import type {
  LinkCrossing,
  PathObservation,
  UnresolvableReason,
} from "../../domain/projects/observation.js";
import type { PathPolicy } from "../../domain/projects/pathPolicy.js";

/** The only filesystem operations the inspector uses (all synchronous; injectable for tests). */
export type FsOps = {
  lstat(target: string): { isSymbolicLink(): boolean; isDirectory(): boolean };
  readlink(target: string): string;
  /** Throws when the process may not use `target` with `mode` (fs.constants.R_OK / W_OK). */
  access(target: string, mode: number): void;
  /** Actually opens the directory for listing; throws when that is not permitted. */
  probeDirectory(target: string): void;
};

export const nodeFsOps: FsOps = {
  lstat: (target) => fs.lstatSync(target),
  readlink: (target) => fs.readlinkSync(target),
  access: (target, mode) => {
    fs.accessSync(target, mode);
  },
  probeDirectory: (target) => {
    fs.opendirSync(target).closeSync();
  },
};

/** Measures the real filesystem for an absolute path; never throws for filesystem conditions. */
export type WorkspaceInspector = {
  inspect(absolutePath: string): PathObservation;
};

/** Kernel-like bound on symlink expansions while resolving one path (Linux SYMLOOP_MAX is 40). */
export const MAX_LINK_HOPS = 40;
const R_OK = fs.constants.R_OK;
const W_OK = fs.constants.W_OK;

type Pending = { name: string; fromLink: boolean };

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}

/** Win32 symlink/junction targets may come back as `\\?\C:\x`, the same local path as `C:\x`. */
function normalizeLinkTarget(target: string, policy: PathPolicy): string {
  if (policy.platform !== "win32") return target;
  return /^\\\\\?\\([A-Za-z]:[\\/].*)$/.exec(target)?.[1] ?? target;
}

export function createWorkspaceInspector(policy: PathPolicy, ops: FsOps = nodeFsOps): WorkspaceInspector {
  const p = policy.path;

  function parentOf(current: string): string {
    const parent = p.dirname(current);
    return parent === current ? current : parent;
  }

  function writable(target: string): boolean {
    try {
      ops.access(target, W_OK);
      return true;
    } catch {
      return false;
    }
  }

  function readableDirectory(target: string): boolean {
    try {
      ops.probeDirectory(target);
      return true;
    } catch {
      return false;
    }
  }

  function readableFile(target: string): boolean {
    try {
      ops.access(target, R_OK);
      return true;
    } catch {
      return false;
    }
  }

  function inspect(absolutePath: string): PathObservation {
    const links: LinkCrossing[] = [];
    let current = policy.rootOf(absolutePath);
    let currentIsDirectory = true;
    let hops = 0;
    let queue: Pending[] = policy
      .split(absolutePath.slice(current.length))
      .map((name) => ({ name, fromLink: false }));

    const unresolvable = (reason: UnresolvableReason): PathObservation => ({ kind: "unresolvable", reason, links });

    for (;;) {
      const item = queue.shift();
      if (item === undefined) break;
      if (item.name === ".") continue;
      if (item.name === "..") {
        current = parentOf(current);
        currentIsDirectory = true;
        continue;
      }
      if (!currentIsDirectory) {
        return {
          kind: "missing",
          canonicalAncestor: current,
          ancestorIsDirectory: false,
          ancestorWritable: false,
          remainder: [item.name, ...queue.map((rest) => rest.name)],
          links,
        };
      }
      const next = p.join(current, item.name);
      let stat: ReturnType<FsOps["lstat"]>;
      try {
        stat = ops.lstat(next);
      } catch (error) {
        const code = errorCode(error);
        if (code === "ENOENT" || code === "ENOTDIR") {
          if (item.fromLink) return unresolvable("dangling_symlink");
          return {
            kind: "missing",
            canonicalAncestor: current,
            ancestorIsDirectory: true,
            ancestorWritable: writable(current),
            remainder: [item.name, ...queue.map((rest) => rest.name)],
            links,
          };
        }
        if (code === "EACCES" || code === "EPERM") return { kind: "denied", links };
        if (code === "ELOOP") return unresolvable("symlink_loop");
        return unresolvable("io_error");
      }

      if (stat.isSymbolicLink()) {
        hops += 1;
        if (hops > MAX_LINK_HOPS) return unresolvable("symlink_loop");
        let rawTarget: string;
        try {
          rawTarget = ops.readlink(next);
        } catch (error) {
          const code = errorCode(error);
          return code === "EACCES" || code === "EPERM" ? { kind: "denied", links } : unresolvable("io_error");
        }
        links.push({ at: next, target: rawTarget });
        const target = normalizeLinkTarget(rawTarget, policy);
        const form = policy.classify(target);
        if (form === "unsupported_form" || form === "malformed") return unresolvable("unsupported_link_target");
        const expanded: Pending[] = [];
        if (form === "absolute") {
          current = policy.rootOf(target);
          currentIsDirectory = true;
          for (const name of policy.split(target.slice(current.length))) expanded.push({ name, fromLink: true });
        } else {
          for (const name of policy.split(target)) expanded.push({ name, fromLink: true });
        }
        queue = [...expanded, ...queue];
        continue;
      }
      current = next;
      currentIsDirectory = stat.isDirectory();
    }

    if (!currentIsDirectory) {
      return {
        kind: "resolved",
        canonicalPath: current,
        entry: "other",
        readable: readableFile(current),
        writable: writable(current),
        links,
      };
    }
    return {
      kind: "resolved",
      canonicalPath: current,
      entry: "directory",
      readable: readableDirectory(current),
      writable: writable(current),
      links,
    };
  }

  return { inspect };
}
