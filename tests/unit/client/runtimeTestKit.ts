import type { CapabilityReport, RuntimeDescriptor } from "../../../src/shared/contracts/index.js";
import type { RuntimeEntry } from "../../../src/client/features/runtime/runtimeApi.js";

export const RUNTIME_ID = "6b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b";
export const OTHER_RUNTIME_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

export function makeRuntime(overrides: Partial<RuntimeDescriptor> = {}): RuntimeDescriptor {
  return {
    runtimeId: RUNTIME_ID,
    kind: "claude-code",
    name: "Claude Code",
    executablePath: "/opt/tools/claude",
    installedVersion: "2.1.332",
    lifecycle: "discovered",
    source: "discovered",
    checkedAt: "2026-12-05T08:00:00.000Z",
    evidence: [{ source: "runtime.manager", occurredAt: "2026-12-05T08:00:00.000Z", eventId: "evt-0001-abcdef", status: "verified" }],
    ...overrides,
  };
}

export function makeReport(
  capabilities: CapabilityReport["capabilities"] = { start: "unknown", output: "unknown", stop: "unknown" },
  overrides: Partial<CapabilityReport> = {},
): CapabilityReport {
  return {
    runtimeId: RUNTIME_ID,
    checkedAt: "2026-12-05T08:05:00.000Z",
    capabilities,
    evidence: [{ source: "runtime.capabilities", occurredAt: "2026-12-05T08:05:00.000Z", status: "unknown" }],
    ...overrides,
  };
}

export function makeEntry(runtime: Partial<RuntimeDescriptor> = {}, report: CapabilityReport = makeReport()): RuntimeEntry {
  return { runtime: makeRuntime(runtime), capabilities: { status: "ready", report: { ...report, runtimeId: runtime.runtimeId ?? RUNTIME_ID } } };
}
