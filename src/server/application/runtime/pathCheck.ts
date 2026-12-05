import type { RuntimeKind, RuntimeReason } from "../../../shared/contracts/index.js";
import { checkPathPolicy } from "../../domain/runtime/executablePolicy.js";
import { inspectExecutable } from "../../infrastructure/filesystem/executableInspector.js";
import type { RuntimeModuleDeps } from "./ports.js";

export type ValidatedExecutable =
  | { ok: true; normalizedPath: string; pathKey: string; realPath: string }
  | { ok: false; reason: RuntimeReason };

/**
 * The one gate before any runtime file is run for a path the user supplied: policy checks first
 * (absolute, allow-listed name, no Windows shim: no filesystem access yet), then the filesystem
 * checks (exists, regular file, executable).
 */
export function validateExecutable(
  kind: RuntimeKind,
  rawPath: string,
  deps: Pick<RuntimeModuleDeps, "platform" | "files">,
): ValidatedExecutable {
  const policy = checkPathPolicy(kind, rawPath, deps.platform);
  if (!policy.ok) return { ok: false, reason: policy.reason };
  const inspected = inspectExecutable(policy.normalizedPath, deps.platform, deps.files);
  if (!inspected.ok) return { ok: false, reason: inspected.reason };
  return { ok: true, normalizedPath: policy.normalizedPath, pathKey: policy.pathKey, realPath: inspected.realPath };
}
