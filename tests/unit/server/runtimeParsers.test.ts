import { describe, expect, it } from "vitest";
import {
  parseClaudeAuthStatus,
  parseClaudeVersion,
  parseGenericVersion,
} from "../../../src/server/infrastructure/runtime-adapters/parsers.js";

const NOW = Date.parse("2026-12-05T12:00:00Z");

describe("version parsers", () => {
  it("reads the claude version from the first characters only", () => {
    expect(parseClaudeVersion("2.1.332 (Claude Code)\n")).toBe("2.1.332");
    expect(parseClaudeVersion("  10.20.30")).toBe("10.20.30");
    expect(parseClaudeVersion("Claude Code 2.1.332")).toBeUndefined();
    expect(parseClaudeVersion("")).toBeUndefined();
  });

  it("reads the first semver-looking token of the first line for gemini/agy", () => {
    expect(parseGenericVersion("gemini 0.5.1\nupdate available 9.9.9")).toBe("0.5.1");
    expect(parseGenericVersion("agy v1.2.3-beta.1")).toBe("1.2.3-beta.1");
    expect(parseGenericVersion("no version here")).toBeUndefined();
  });

  it("does not backtrack on a huge digit run (ReDoS): 64,000 digits are answered at once", () => {
    for (const hostile of ["1".repeat(64_000), `${"1".repeat(64_000)}.2.3`, "1.".repeat(32_000)]) {
      const started = performance.now();
      parseGenericVersion(hostile);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });

  it("looks only at the start of the first line", () => {
    expect(parseGenericVersion(`${"x".repeat(500)} 1.2.3`)).toBeUndefined();
    expect(parseGenericVersion(`tool ${"x".repeat(100)} 1.2.3`)).toBe("1.2.3");
  });
});

describe("parseClaudeAuthStatus", () => {
  const loggedIn = JSON.stringify({ loggedIn: true, authMethod: "oauth_token", email: "a@example.com" });

  it("maps loggedIn:true with exit 0 to valid", () => {
    expect(parseClaudeAuthStatus(0, loggedIn, NOW)).toEqual({ authentication: "valid", check: "ok" });
  });

  it("maps loggedIn:false (exit 1, or 0) to required", () => {
    const out = JSON.stringify({ loggedIn: false, authMethod: "none" });
    expect(parseClaudeAuthStatus(1, out, NOW)).toEqual({ authentication: "required", check: "ok" });
    expect(parseClaudeAuthStatus(0, out, NOW)).toEqual({ authentication: "required", check: "ok" });
  });

  it("maps a past loginExpiresAt to expired and a future one to valid", () => {
    const past = JSON.stringify({ loggedIn: true, loginExpiresAt: "2026-12-01T00:00:00Z" });
    const future = JSON.stringify({ loggedIn: true, loginExpiresAt: "2027-01-01T00:00:00Z" });
    expect(parseClaudeAuthStatus(0, past, NOW).authentication).toBe("expired");
    expect(parseClaudeAuthStatus(0, future, NOW).authentication).toBe("valid");
  });

  it("treats everything unreadable as unknown/failed, never as required or valid", () => {
    const unknown = { authentication: "unknown", check: "failed" };
    expect(parseClaudeAuthStatus(null, loggedIn, NOW)).toEqual(unknown);
    expect(parseClaudeAuthStatus(2, loggedIn, NOW)).toEqual(unknown);
    expect(parseClaudeAuthStatus(0, "not json", NOW)).toEqual(unknown);
    expect(parseClaudeAuthStatus(0, "[]", NOW)).toEqual(unknown);
    expect(parseClaudeAuthStatus(0, JSON.stringify({ loggedIn: "yes" }), NOW)).toEqual(unknown);
    expect(parseClaudeAuthStatus(1, loggedIn, NOW)).toEqual(unknown);
  });
});
