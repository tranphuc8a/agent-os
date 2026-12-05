import type { AuthenticationState } from "../../../shared/contracts/index.js";

const CLAUDE_VERSION = /^(\d+\.\d+\.\d+)/;
const GENERIC_VERSION = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/;

/** `claude --version` prints `2.1.332 (Claude Code)`. */
export function parseClaudeVersion(stdout: string): string | undefined {
  return CLAUDE_VERSION.exec(stdout.trim())?.[1];
}

/** Only this much of the first line is searched: a version string is short, and the pattern backtracks on long digit runs. */
const GENERIC_VERSION_SCAN_CHARS = 200;

/** Unverified output format for gemini/agy: first line, first semver-looking token. */
export function parseGenericVersion(stdout: string): string | undefined {
  const firstLine = (stdout.trim().split(/\r?\n/, 1)[0] ?? "").slice(0, GENERIC_VERSION_SCAN_CHARS);
  return GENERIC_VERSION.exec(firstLine)?.[1];
}

export type AuthFacts = { authentication: AuthenticationState; check: "ok" | "failed" };

const UNREADABLE: AuthFacts = { authentication: "unknown", check: "failed" };

/**
 * `claude auth status` (JSON): exit 0 + loggedIn:true -> valid (or expired when loginExpiresAt is
 * in the past); loggedIn:false -> required; anything else (timeout, bad JSON, contradictory exit
 * code) -> unknown. Only the boolean and the expiry are read; email/org fields are never kept.
 */
export function parseClaudeAuthStatus(exitCode: number | null, stdout: string, nowMs: number): AuthFacts {
  if (exitCode !== 0 && exitCode !== 1) return UNREADABLE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return UNREADABLE;
  }
  if (typeof parsed !== "object" || parsed === null || !("loggedIn" in parsed)) return UNREADABLE;
  if (parsed.loggedIn === false) return { authentication: "required", check: "ok" };
  if (parsed.loggedIn !== true || exitCode !== 0) return UNREADABLE;
  const expiresAt = "loginExpiresAt" in parsed ? parsed.loginExpiresAt : undefined;
  if (typeof expiresAt === "string" || typeof expiresAt === "number") {
    const at = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
    const atMs = typeof expiresAt === "number" && expiresAt < 1e12 ? expiresAt * 1000 : at;
    if (Number.isFinite(atMs) && atMs <= nowMs) return { authentication: "expired", check: "ok" };
  }
  return { authentication: "valid", check: "ok" };
}
