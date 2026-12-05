import type { RuntimeKind, RuntimeReason } from "../../../shared/contracts/index.js";
import { RUNTIME_ERROR_CODES } from "../../../shared/contracts/index.js";
import { checkPathPolicy, checkResolvedExecutable, pathKeyOf } from "../../domain/runtime/executablePolicy.js";
import { inspectExecutable } from "../../infrastructure/filesystem/executableInspector.js";
import type { RuntimeModuleDeps } from "./ports.js";

export type ValidatedExecutable =
  | {
      ok: true;
      /** Canonical spelling of the path (lexically normalized, parent directory resolved): the one stored and keyed. */
      normalizedPath: string;
      pathKey: string;
      /** The file that is actually run (links resolved). */
      realPath: string;
      /** `dev:ino:size:mtimeNs` of `realPath` now. */
      identity: string;
    }
  | { ok: false; reason: RuntimeReason };

type PathDeps = Pick<RuntimeModuleDeps, "platform" | "files">;

function canonicalSpelling(normalizedPath: string, deps: PathDeps): string {
  const separator = deps.platform === "win32" ? "\\" : "/";
  const cut = Math.max(normalizedPath.lastIndexOf("/"), normalizedPath.lastIndexOf("\\"));
  if (cut < 0) return normalizedPath;
  try {
    const directory = deps.files.realpathSync(normalizedPath.slice(0, cut + 1));
    const joined = directory.endsWith(separator) ? directory : directory + separator;
    return joined + normalizedPath.slice(cut + 1);
  } catch {
    return normalizedPath;
  }
}

/**
 * The one gate before any runtime file is run for a path the user supplied: policy checks first
 * (absolute local path, allow-listed name, no Windows shim: no filesystem access yet), then the
 * filesystem checks (exists, regular file, executable), then the same allow-list on the file the
 * path finally resolves to (a link to a shell is refused). The returned `realPath` and `identity`
 * are what must be run and pinned; a path is stored and keyed in its canonical spelling.
 */
export function validateExecutable(kind: RuntimeKind, rawPath: string, deps: PathDeps): ValidatedExecutable {
  const policy = checkPathPolicy(kind, rawPath, deps.platform);
  if (!policy.ok) return { ok: false, reason: policy.reason };
  const inspected = inspectExecutable(policy.normalizedPath, deps.platform, deps.files);
  if (!inspected.ok) return { ok: false, reason: inspected.reason };
  const resolved = checkResolvedExecutable(kind, inspected.realPath, inspected.viaSymlink, deps.platform);
  if (resolved !== undefined) return { ok: false, reason: resolved };
  const normalizedPath = canonicalSpelling(policy.normalizedPath, deps);
  return {
    ok: true,
    normalizedPath,
    pathKey: pathKeyOf(normalizedPath, deps.platform),
    realPath: inspected.realPath,
    identity: inspected.identity,
  };
}

export const EXECUTABLE_CHANGED_REASON: RuntimeReason = {
  code: RUNTIME_ERROR_CODES.reprobeRequired,
  message: "The runtime executable is not the file that was last checked (it changed, or it was never pinned).",
  nextAction: "Run the check (probe) again before starting sessions or verifying capabilities.",
};

/**
 * `validateExecutable` plus the pin: the stored identity must equal the file's identity now. A row
 * with no pin (written before the pin existed) fails too, so it has to be probed once.
 */
export function validatePinnedExecutable(
  kind: RuntimeKind,
  rawPath: string,
  pinnedIdentity: string | null,
  deps: PathDeps,
): ValidatedExecutable {
  const checked = validateExecutable(kind, rawPath, deps);
  if (!checked.ok) return checked;
  if (pinnedIdentity === null || pinnedIdentity !== checked.identity) {
    return { ok: false, reason: EXECUTABLE_CHANGED_REASON };
  }
  return checked;
}
