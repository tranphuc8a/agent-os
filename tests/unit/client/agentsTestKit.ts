import type { AgentConfig, AgentSnapshot } from "../../../src/shared/contracts/index.js";

export const AGENT_ID = "6b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b";
export const PROJECT_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

export function makeAgent(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    agentId: AGENT_ID,
    name: "Reviewer",
    roleDescription: "Reviews pull requests",
    instructions: "Be thorough.\nBe concise.",
    runtimeId: "runtime-a",
    lifecycle: "active",
    createdAt: "2026-12-05T08:00:00.000Z",
    updatedAt: "2026-12-05T08:30:00.000Z",
    ...overrides,
  };
}

export function makeSnapshot(overrides: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    snapshotId: "11111111-2222-4333-8444-555555555555",
    agentId: AGENT_ID,
    createdAt: "2026-12-05T09:00:00.000Z",
    lifecycle: "immutable",
    name: "Reviewer",
    roleDescription: "Reviews pull requests",
    instructions: "Frozen instructions",
    runtimeId: "runtime-a",
    runtimeEvidence: [{ source: "runtime.capabilities", occurredAt: "2026-12-05T09:00:00.000Z", status: "verified" }],
    ...overrides,
  };
}
