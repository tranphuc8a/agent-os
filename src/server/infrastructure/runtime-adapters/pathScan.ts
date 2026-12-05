import path from "node:path";
import type { RuntimeKind } from "../../../shared/contracts/index.js";
import { scanFileNames, shimFileNames } from "../../domain/runtime/executablePolicy.js";
import { inspectExecutable, type ExecutableFs } from "../filesystem/executableInspector.js";

export type PathScanResult = {
  /** First executable on PATH, spelled as found (not the realpath). */
  executablePath?: string;
  /** Windows only: a .cmd/.bat shim exists but no usable .exe (it cannot be spawned without a shell). */
  shimFound?: boolean;
};

/**
 * Walks the PATH entries itself (no shell, no `which`): absolute directories only, first regular
 * executable file wins, like a shell would resolve it. Relative and empty entries are skipped.
 */
export function scanPath(
  kind: RuntimeKind,
  pathEnv: string | undefined,
  platform: NodeJS.Platform,
  files: ExecutableFs,
): PathScanResult {
  if (pathEnv === undefined || pathEnv === "") return {};
  const p = platform === "win32" ? path.win32 : path.posix;
  const directories = pathEnv.split(p.delimiter).filter((entry) => entry !== "" && p.isAbsolute(entry));
  const names = scanFileNames(kind, platform);
  for (const directory of directories) {
    for (const name of names) {
      const candidate = p.join(directory, name);
      if (inspectExecutable(candidate, platform, files).ok) return { executablePath: candidate };
    }
  }
  const shims = shimFileNames(kind, platform);
  for (const directory of directories) {
    for (const name of shims) {
      if (inspectExecutable(p.join(directory, name), platform, files).ok) return { shimFound: true };
    }
  }
  return {};
}

export function pathEnvOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") return env["PATH"];
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH");
  return key === undefined ? undefined : env[key];
}
