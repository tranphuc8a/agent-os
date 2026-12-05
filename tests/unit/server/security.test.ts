import { describe, expect, it } from "vitest";
import { BootstrapToken, resolveBootstrapToken } from "../../../src/server/security/bootstrap.js";
import { redactUrl } from "../../../src/server/security/redact.js";
import { randomToken, safeEqual } from "../../../src/server/security/secrets.js";
import { readCookie, SessionStore } from "../../../src/server/security/session.js";

describe("secrets", () => {
  it("generates distinct 256-bit base64url tokens", () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });

  it("safeEqual is correct and length-safe", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "abc")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});

describe("BootstrapToken", () => {
  it("is consumed only by the correct value, once", () => {
    const token = new BootstrapToken("secret-value");
    expect(token.consume("nope")).toBe(false);
    expect(token.active).toBe(true);
    expect(token.consume("secret-value")).toBe(true);
    expect(token.active).toBe(false);
    expect(token.consume("secret-value")).toBe(false);
    expect(token.reveal()).toBeNull();
  });

  it("resolveBootstrapToken honours a long supplied token and generates otherwise", () => {
    const long = "x".repeat(43);
    expect(resolveBootstrapToken(long)).toMatchObject({ generated: false });
    expect(resolveBootstrapToken(`  ${long}  `).token.reveal()).toBe(long);
    for (const bad of [undefined, "", "short", "   "]) {
      expect(resolveBootstrapToken(bad).generated).toBe(true);
    }
  });
});

describe("SessionStore", () => {
  it("keeps one active session: creating a new one revokes the previous", () => {
    const store = new SessionStore();
    const first = store.create();
    const second = store.create();
    expect(store.size).toBe(1);
    expect(store.validate(first.id)).toBeNull();
    expect(store.validate(second.id)?.id).toBe(second.id);
    expect(first.id).not.toBe(second.id);
  });

  it("validates CSRF tokens in constant-time helper terms", () => {
    const store = new SessionStore();
    const session = store.create();
    expect(store.checkCsrf(session, session.csrfToken)).toBe(true);
    expect(store.checkCsrf(session, undefined)).toBe(false);
    expect(store.checkCsrf(session, "x")).toBe(false);
  });

  it("ignores empty or undefined ids", () => {
    const store = new SessionStore();
    store.create();
    expect(store.validate(undefined)).toBeNull();
    expect(store.validate("")).toBeNull();
  });
});

describe("readCookie", () => {
  it("finds the named cookie among others", () => {
    expect(readCookie("a=1; agent_os_session=abc; b=2", "agent_os_session")).toBe("abc");
    expect(readCookie("a=1", "agent_os_session")).toBeUndefined();
    expect(readCookie(undefined, "x")).toBeUndefined();
    expect(readCookie("novalue; agent_os_session=z", "agent_os_session")).toBe("z");
  });
});

describe("redactUrl", () => {
  it.each([
    ["/?bootstrap=abc", "/?bootstrap=[redacted]"],
    ["/?x=1&bootstrap=abc&y=2", "/?x=1&bootstrap=[redacted]&y=2"],
    ["/?BOOTSTRAP=abc", "/?BOOTSTRAP=[redacted]"],
    ["/api/health", "/api/health"],
  ])("%s -> %s", (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });
});
