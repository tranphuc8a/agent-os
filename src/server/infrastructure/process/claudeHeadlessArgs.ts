import path from "node:path";

export const CLAUDE_PERMISSION_MODES = ["plan", "dontAsk", "acceptEdits", "manual", "auto"] as const;
export type ClaudePermissionMode = (typeof CLAUDE_PERMISSION_MODES)[number];

export const CLAUDE_MODEL_ALIASES = ["haiku", "sonnet", "opus"] as const;

/**
 * How much of the user's own Claude Code configuration (hooks, MCP servers, plugins, CLAUDE.md)
 * is allowed into a headless session.
 * - `safe-mode` (default): `--safe-mode --strict-mcp-config`; keeps OAuth login, drops all customizations.
 * - `exclude-user-settings`: `--setting-sources project,local --strict-mcp-config`; keeps the
 *   project's own settings but never the user-level ones.
 * - `none`: no isolation flags (the user's hooks and MCP servers run).
 */
export type ClaudeIsolation = "safe-mode" | "exclude-user-settings" | "none";

export type ClaudeSessionSelector =
  | { readonly mode: "new"; readonly sessionId: string }
  | { readonly mode: "resume"; readonly sessionId: string };

export type ClaudeHeadlessOptions = {
  readonly session: ClaudeSessionSelector;
  /** Alias (`haiku`, `sonnet`, `opus`) or a full model id such as `claude-sonnet-4-5`. */
  readonly model?: string;
  /** Defaults to `dontAsk`; `bypassPermissions` is deliberately not accepted. */
  readonly permissionMode?: ClaudePermissionMode;
  readonly isolation?: ClaudeIsolation;
  readonly maxBudgetUsd?: number;
  /** Absolute directories the session may access besides its working directory. */
  readonly addDirs?: readonly string[];
  /** Defaults to true. */
  readonly includePartialMessages?: boolean;
};

export class ClaudeArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeArgsError";
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FULL_MODEL_PATTERN = /^claude-[a-z0-9][a-z0-9.-]{0,63}(\[1m\])?$/;
const MAX_BUDGET_USD = 10000;

function validateModel(model: string): void {
  const isAlias = (CLAUDE_MODEL_ALIASES as readonly string[]).includes(model);
  if (!isAlias && !FULL_MODEL_PATTERN.test(model)) {
    throw new ClaudeArgsError("model is not an allowed alias or Claude model id");
  }
}

function validateDir(dir: string): void {
  if (typeof dir !== "string" || dir.length === 0 || dir.includes("\0") || !path.isAbsolute(dir)) {
    throw new ClaudeArgsError("addDirs entries must be absolute paths");
  }
}

/** Builds the argument array (without the executable) for a stream-json headless session. The prompt is never part of it: send it with `encodeUserMessage` on stdin. */
export function buildClaudeHeadlessArgs(options: ClaudeHeadlessOptions): string[] {
  const { session } = options;
  if (typeof session.sessionId !== "string" || !UUID_PATTERN.test(session.sessionId)) {
    throw new ClaudeArgsError("sessionId must be a UUID");
  }
  if (session.mode !== "new" && session.mode !== "resume") {
    throw new ClaudeArgsError("session.mode must be new or resume");
  }

  const permissionMode = options.permissionMode ?? "dontAsk";
  if (!(CLAUDE_PERMISSION_MODES as readonly string[]).includes(permissionMode)) {
    throw new ClaudeArgsError("permissionMode is not allowed");
  }

  const isolation = options.isolation ?? "safe-mode";
  if (isolation !== "safe-mode" && isolation !== "exclude-user-settings" && isolation !== "none") {
    throw new ClaudeArgsError("isolation is not allowed");
  }

  const args = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
  ];
  if (options.includePartialMessages !== false) args.push("--include-partial-messages");

  args.push(session.mode === "new" ? "--session-id" : "--resume", session.sessionId.toLowerCase());

  if (options.model !== undefined) {
    validateModel(options.model);
    args.push("--model", options.model);
  }

  args.push("--permission-mode", permissionMode);

  if (isolation === "safe-mode") {
    args.push("--safe-mode", "--strict-mcp-config");
  } else if (isolation === "exclude-user-settings") {
    args.push("--setting-sources", "project,local", "--strict-mcp-config");
  }

  if (options.maxBudgetUsd !== undefined) {
    const budget = options.maxBudgetUsd;
    if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0 || budget > MAX_BUDGET_USD) {
      throw new ClaudeArgsError("maxBudgetUsd must be a positive number within limits");
    }
    args.push("--max-budget-usd", String(budget));
  }

  const addDirs = options.addDirs ?? [];
  if (addDirs.length > 0) {
    for (const dir of addDirs) validateDir(dir);
    // --add-dir is variadic, so it must stay last.
    args.push("--add-dir", ...addDirs);
  }

  return args;
}

/** One stream-json user turn, newline-terminated, ready to write to the child's stdin. */
export function encodeUserMessage(text: string): string {
  if (typeof text !== "string" || text.length === 0) {
    throw new ClaudeArgsError("message text must be a non-empty string");
  }
  return `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`;
}
