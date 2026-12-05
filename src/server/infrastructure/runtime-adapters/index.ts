import type { RuntimeCliAdapters } from "../../application/runtime/adapter.js";
import type { CliAdapterDeps } from "./cliAdapter.js";
import { createClaudeCodeAdapter } from "./claudeCode.js";
import { createAntigravityCliAdapter, createGeminiCliAdapter } from "./googleCli.js";

export function createDefaultRuntimeAdapters(deps: CliAdapterDeps = {}): RuntimeCliAdapters {
  return {
    "claude-code": createClaudeCodeAdapter(deps),
    "gemini-cli": createGeminiCliAdapter(deps),
    "antigravity-cli": createAntigravityCliAdapter(deps),
  };
}
