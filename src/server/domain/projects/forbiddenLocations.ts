import type { PathPolicy } from "./pathPolicy.js";

/**
 * Locations the application itself owns, given as absolute paths (lexical and, when it could be
 * resolved, canonical spellings). Supplied by the bootstrap; this module never reads the environment.
 */
export type ProtectedLocations = {
  dataDirs: readonly string[];
  homeDirs: readonly string[];
};

export const NO_PROTECTED_LOCATIONS: ProtectedLocations = { dataDirs: [], homeDirs: [] };

const POSIX_SYSTEM_TOPLEVEL: ReadonlySet<string> = new Set([
  "etc",
  "bin",
  "sbin",
  "lib",
  "lib64",
  "boot",
  "proc",
  "sys",
  "dev",
  "root",
]);
const POSIX_USR_SYSTEM: ReadonlySet<string> = new Set([
  "bin",
  "sbin",
  "lib",
  "lib32",
  "lib64",
  "libexec",
  "include",
  "share",
]);
const WIN32_SYSTEM_TOPLEVEL: ReadonlySet<string> = new Set([
  "windows",
  "program files",
  "program files (x86)",
  "programdata",
]);

function isSystemDirectory(policy: PathPolicy, canonical: string): boolean {
  const parts = policy.split(canonical.slice(policy.rootOf(canonical).length));
  const [first, second] = parts.map((part) => (policy.platform === "win32" ? part.toLowerCase() : part));
  if (first === undefined) return false;
  if (policy.platform === "win32") {
    return WIN32_SYSTEM_TOPLEVEL.has(first) || (first === "users" && parts.length === 1);
  }
  if (POSIX_SYSTEM_TOPLEVEL.has(first)) return true;
  if (first === "usr") return second === undefined || POSIX_USR_SYSTEM.has(second);
  return first === "private" && second === "etc";
}

/**
 * True when a canonical directory must never be a project workspace: a system directory, the
 * user's home directory or one of its ancestors, or the application data directory itself, one
 * of its ancestors or anything below it. (Filesystem roots are rejected separately.)
 */
export function isForbiddenWorkspaceRoot(
  policy: PathPolicy,
  canonical: string,
  protectedLocations: ProtectedLocations = NO_PROTECTED_LOCATIONS,
): boolean {
  if (isSystemDirectory(policy, canonical)) return true;
  for (const home of protectedLocations.homeDirs) {
    if (policy.isInside(canonical, home)) return true;
  }
  for (const dataDir of protectedLocations.dataDirs) {
    if (policy.isInside(canonical, dataDir) || policy.isInside(dataDir, canonical)) return true;
  }
  return false;
}

/** True when any canonical target lies on or below the application data directory. */
export function isInsideDataDir(
  policy: PathPolicy,
  canonical: string,
  protectedLocations: ProtectedLocations = NO_PROTECTED_LOCATIONS,
): boolean {
  return protectedLocations.dataDirs.some((dataDir) => policy.isInside(dataDir, canonical));
}
