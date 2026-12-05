import {
  NO_PROTECTED_LOCATIONS,
  type ProtectedLocations,
} from "../../domain/projects/forbiddenLocations.js";
import type { ProjectModuleDeps } from "./ports.js";

function spellings(deps: ProjectModuleDeps, value: string | undefined): string[] {
  if (value === undefined || deps.policy.classify(value) !== "absolute") return [];
  const found = [deps.policy.displayPath(value)];
  const observation = deps.inspector.inspect(value);
  if (observation.kind === "resolved") found.push(observation.canonicalPath);
  else if (observation.kind === "missing" && !observation.remainder.includes("..")) {
    found.push([observation.canonicalAncestor, ...observation.remainder].reduce((acc, part) => deps.policy.path.join(acc, part)));
  }
  return found.filter((spelling, index) => found.findIndex((other) => deps.policy.equal(other, spelling)) === index);
}

/** The protected locations as both typed and canonical (symlinks resolved) spellings. */
export function resolveProtectedLocations(deps: ProjectModuleDeps): ProtectedLocations {
  const { protectedPaths } = deps;
  if (protectedPaths === undefined) return NO_PROTECTED_LOCATIONS;
  return {
    dataDirs: spellings(deps, protectedPaths.dataDir),
    homeDirs: spellings(deps, protectedPaths.homedir),
  };
}
