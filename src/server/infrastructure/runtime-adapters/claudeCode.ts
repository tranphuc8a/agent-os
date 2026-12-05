import type { RuntimeCliAdapter } from "../../application/runtime/adapter.js";
import { createCliAdapter, type CliAdapterDeps } from "./cliAdapter.js";
import { parseClaudeAuthStatus, parseClaudeVersion } from "./parsers.js";

/**
 * Claude Code CLI (spike §1.1): `claude --version` and `claude auth status` (JSON), both cheap,
 * local and token-free. Neither proves start/output/stop: those need a verified run.
 */
export function createClaudeCodeAdapter(deps: CliAdapterDeps = {}): RuntimeCliAdapter {
  return createCliAdapter(
    {
      kind: "claude-code",
      versionArgs: ["--version"],
      parseVersion: parseClaudeVersion,
      strictVersion: true,
      readAuthentication: async (run, nowMs) => {
        const result = await run(["auth", "status"]);
        if (result.status !== "exited") return { authentication: "unknown", authenticationCheck: "failed" };
        const facts = parseClaudeAuthStatus(result.exitCode, result.stdout, nowMs);
        return { authentication: facts.authentication, authenticationCheck: facts.check };
      },
    },
    deps,
  );
}
