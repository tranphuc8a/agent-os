import { nodeExecutableFs, type ExecutableFs } from "../../infrastructure/filesystem/executableInspector.js";
import { createDefaultRuntimeAdapters } from "../../infrastructure/runtime-adapters/index.js";
import type { RuntimeCliAdapters } from "./adapter.js";

/** Collaborators of the MOD-01 use cases; tests inject fake adapters and filesystems. */
export type RuntimeModuleDeps = {
  adapters: RuntimeCliAdapters;
  platform: NodeJS.Platform;
  files: ExecutableFs;
};

/** Real CLI adapters, the host platform and the real filesystem. Nothing runs until a command asks. */
export function createDefaultRuntimeDeps(platform: NodeJS.Platform = process.platform): RuntimeModuleDeps {
  return { adapters: createDefaultRuntimeAdapters({ platform }), platform, files: nodeExecutableFs };
}
