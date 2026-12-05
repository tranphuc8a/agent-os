import type { RuntimeCliAdapter } from "../../application/runtime/adapter.js";
import { createCliAdapter, type CliAdapterDeps } from "./cliAdapter.js";
import { parseGenericVersion } from "./parsers.js";

/**
 * Gemini CLI (`gemini`) and Antigravity CLI (`agy`) are two separate runtimes (ADR 0009). Only
 * discovery and `--version` are implemented: their login check and capabilities stay unknown
 * until a probe on a machine with the CLI installed and logged in produces evidence (ADR 0008).
 */
export function createGeminiCliAdapter(deps: CliAdapterDeps = {}): RuntimeCliAdapter {
  return createCliAdapter(
    { kind: "gemini-cli", versionArgs: ["--version"], parseVersion: parseGenericVersion, strictVersion: false },
    deps,
  );
}

export function createAntigravityCliAdapter(deps: CliAdapterDeps = {}): RuntimeCliAdapter {
  return createCliAdapter(
    { kind: "antigravity-cli", versionArgs: ["--version"], parseVersion: parseGenericVersion, strictVersion: false },
    deps,
  );
}
