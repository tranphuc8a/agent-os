import { describe, expect, it } from "vitest";
import {
  ALL_UNKNOWN,
  deriveProbeBase,
  resolveLifecycle,
  type CliProbeFacts,
} from "../../../src/server/domain/runtime/lifecycle.js";

const cli = (overrides: Partial<CliProbeFacts> = {}): CliProbeFacts => ({
  execution: "ok",
  version: "2.1.332",
  authentication: "valid",
  authenticationCheck: "ok",
  ...overrides,
});

const SUPPORTED = { start: "supported", output: "supported", stop: "supported" } as const;

describe("deriveProbeBase", () => {
  it("valid login is only 'authenticated': never ready by itself", () => {
    expect(deriveProbeBase("manual", { cli: cli() })).toEqual({ state: "authenticated", authenticationState: "valid" });
  });

  it("login required or expired -> authentication_required with a next step", () => {
    for (const authentication of ["required", "expired"] as const) {
      const base = deriveProbeBase("manual", { cli: cli({ authentication }) });
      expect(base).toMatchObject({ state: "authentication_required", authenticationState: authentication });
      if (base.state !== "authenticated") {
        expect(base.reason).toMatchObject({ code: "RUNTIME_AUTH_REQUIRED" });
        expect(base.reason.nextAction).toBeDefined();
      }
    }
  });

  it("unverifiable login is unknown: PROBE_FAILED when the check errored, CAPABILITY_UNKNOWN when none exists", () => {
    const failed = deriveProbeBase("manual", { cli: cli({ authentication: "unknown", authenticationCheck: "failed" }) });
    const none = deriveProbeBase("manual", { cli: cli({ authentication: "unknown", authenticationCheck: "not_supported" }) });
    expect(failed).toMatchObject({ state: "unknown", reason: { code: "RUNTIME_PROBE_FAILED" } });
    expect(none).toMatchObject({ state: "unknown", reason: { code: "RUNTIME_CAPABILITY_UNKNOWN" } });
  });

  it("a missing file is not_installed for a discovered runtime and error for a manual one", () => {
    const missing = { pathProblem: { code: "RUNTIME_PATH_NOT_FOUND", message: "gone" } };
    expect(deriveProbeBase("discovered", missing)).toMatchObject({ state: "not_installed", reason: { code: "RUNTIME_NOT_INSTALLED" } });
    expect(deriveProbeBase("manual", missing)).toMatchObject({ state: "error", reason: { code: "RUNTIME_PATH_NOT_FOUND" } });
    expect(deriveProbeBase("manual", { cli: cli({ execution: "not_found" }) })).toMatchObject({ state: "error" });
  });

  it("other path and execution problems are errors with their own code", () => {
    expect(
      deriveProbeBase("manual", { pathProblem: { code: "RUNTIME_PATH_NOT_ALLOWED", message: "no" } }),
    ).toMatchObject({ state: "error", reason: { code: "RUNTIME_PATH_NOT_ALLOWED" } });
    expect(deriveProbeBase("manual", { cli: cli({ execution: "denied" }) })).toMatchObject({
      state: "error",
      reason: { code: "RUNTIME_ACCESS_DENIED" },
    });
    expect(deriveProbeBase("manual", { cli: cli({ execution: "failed" }) })).toMatchObject({
      state: "error",
      reason: { code: "RUNTIME_PROBE_FAILED" },
    });
  });
});

describe("resolveLifecycle", () => {
  const authenticated = { state: "authenticated", authenticationState: "valid" } as const;

  it("ready needs all three capabilities supported", () => {
    expect(resolveLifecycle(authenticated, SUPPORTED)).toEqual({ lifecycle: "ready" });
  });

  it("no evidence at all, or any one capability missing, is unready and names what is missing", () => {
    expect(resolveLifecycle(authenticated, ALL_UNKNOWN)).toMatchObject({
      lifecycle: "unready",
      reason: { code: "RUNTIME_CAPABILITY_UNKNOWN", message: expect.stringContaining("start, output, stop") as string },
    });
    for (const missing of ["start", "output", "stop"] as const) {
      const result = resolveLifecycle(authenticated, { ...SUPPORTED, [missing]: "unknown" });
      expect(result.lifecycle).toBe("unready");
      expect(result.reason?.message).toContain(missing);
    }
  });

  it("a verified unsupported capability is unready with its own code", () => {
    expect(resolveLifecycle(authenticated, { ...SUPPORTED, stop: "unsupported" })).toMatchObject({
      lifecycle: "unready",
      reason: { code: "RUNTIME_CAPABILITY_UNSUPPORTED" },
    });
  });

  it("without a valid login, supported capabilities never make a runtime ready", () => {
    const base = deriveProbeBase("manual", { cli: cli({ authentication: "required" }) });
    expect(resolveLifecycle(base, SUPPORTED).lifecycle).toBe("authentication_required");
    const unknownAuth = deriveProbeBase("manual", { cli: cli({ authentication: "unknown", authenticationCheck: "not_supported" }) });
    expect(resolveLifecycle(unknownAuth, SUPPORTED).lifecycle).toBe("unknown");
  });
});
