import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AGENT_COPY,
  AGENT_CREATE,
  AGENT_DELETE,
  AGENT_DISABLE,
  AGENT_ENABLE,
  AGENT_UPDATE,
  OPERATION_NAME_PATTERN,
  agentChangesSchema,
  agentCompatibilityRequestSchema,
  agentCompatibilityResultSchema,
  agentConfigSchema,
  agentListQuerySchema,
  agentSnapshotSchema,
  copyAgentInputSchema,
  createAgentInputSchema,
  deleteAgentInputSchema,
  updateAgentInputSchema,
} from "../../../src/shared/contracts/index.js";

const now = "2026-12-01T10:00:00.000Z";
const validCreate = {
  name: "Reviewer",
  roleDescription: "role",
  instructions: "do it",
  runtimeId: "rt",
  lifecycle: "draft" as const,
};

describe("operation names", () => {
  it("match the command naming pattern", () => {
    for (const name of [AGENT_CREATE, AGENT_UPDATE, AGENT_COPY, AGENT_ENABLE, AGENT_DISABLE, AGENT_DELETE]) {
      expect(name).toMatch(OPERATION_NAME_PATTERN);
    }
    expect([AGENT_CREATE, AGENT_UPDATE, AGENT_COPY, AGENT_ENABLE, AGENT_DISABLE, AGENT_DELETE]).toEqual([
      "agent.create",
      "agent.update",
      "agent.copy",
      "agent.enable",
      "agent.disable",
      "agent.delete",
    ]);
  });
});

describe("createAgentInputSchema", () => {
  it("accepts the minimum, trims the name and keeps optional fields optional", () => {
    const parsed = createAgentInputSchema.parse({ ...validCreate, name: "  Reviewer  " });
    expect(parsed).toEqual(validCreate);
  });

  it("enforces the documented limits exactly", () => {
    const check = (patch: Record<string, unknown>) => createAgentInputSchema.safeParse({ ...validCreate, ...patch }).success;
    expect(check({ name: "n".repeat(100) })).toBe(true);
    expect(check({ name: "n".repeat(101) })).toBe(false);
    expect(check({ name: " \t " })).toBe(false);
    expect(check({ roleDescription: "r".repeat(2000) })).toBe(true);
    expect(check({ roleDescription: "r".repeat(2001) })).toBe(false);
    expect(check({ instructions: "i".repeat(20000) })).toBe(true);
    expect(check({ instructions: "i".repeat(20001) })).toBe(false);
    expect(check({ runtimeId: "r".repeat(100) })).toBe(true);
    expect(check({ runtimeId: "r".repeat(101) })).toBe(false);
    expect(check({ runtimeId: "  " })).toBe(false);
    expect(check({ model: "m".repeat(200) })).toBe(true);
    expect(check({ model: "m".repeat(201) })).toBe(false);
    expect(check({ limits: { outputFormat: "o".repeat(200) } })).toBe(true);
    expect(check({ limits: { outputFormat: "o".repeat(201) } })).toBe(false);
    expect(check({ limits: {} })).toBe(true);
    expect(check({ defaultProjectId: randomUUID() })).toBe(true);
    expect(check({ defaultProjectId: "project-1" })).toBe(false);
  });

  it("only allows draft or active and rejects unknown keys", () => {
    expect(createAgentInputSchema.safeParse({ ...validCreate, lifecycle: "active" }).success).toBe(true);
    expect(createAgentInputSchema.safeParse({ ...validCreate, lifecycle: "disabled" }).success).toBe(false);
    expect(createAgentInputSchema.safeParse({ ...validCreate, lifecycle: "deleted" }).success).toBe(false);
    expect(createAgentInputSchema.safeParse({ ...validCreate, createdAt: now }).success).toBe(false);
    expect(createAgentInputSchema.safeParse({ ...validCreate, limits: { x: 1 } }).success).toBe(false);
    const without: Record<string, unknown> = { ...validCreate };
    delete without["lifecycle"];
    expect(createAgentInputSchema.safeParse(without).success).toBe(false);
  });
});

describe("update / copy / delete payloads", () => {
  const agentId = randomUUID();

  it("requires expectedUpdatedAt and a non-empty strict changes object", () => {
    const base = { agentId, expectedUpdatedAt: now, changes: { name: "x" } };
    expect(updateAgentInputSchema.safeParse(base).success).toBe(true);
    expect(updateAgentInputSchema.safeParse({ ...base, expectedUpdatedAt: undefined }).success).toBe(false);
    expect(updateAgentInputSchema.safeParse({ ...base, expectedUpdatedAt: "yesterday" }).success).toBe(false);
    expect(updateAgentInputSchema.safeParse({ ...base, changes: {} }).success).toBe(false);
    expect(updateAgentInputSchema.safeParse({ ...base, changes: { lifecycle: "active" } }).success).toBe(false);
    expect(updateAgentInputSchema.safeParse({ ...base, changes: { agentId } }).success).toBe(false);
  });

  it("lets null clear optional fields only", () => {
    expect(agentChangesSchema.safeParse({ model: null, defaultProjectId: null, limits: null }).success).toBe(true);
    expect(agentChangesSchema.safeParse({ name: null }).success).toBe(false);
    expect(agentChangesSchema.safeParse({ runtimeId: null }).success).toBe(false);
  });

  it("copy and delete payloads are strict", () => {
    expect(copyAgentInputSchema.safeParse({ agentId }).success).toBe(true);
    expect(copyAgentInputSchema.safeParse({ agentId, name: "Copy" }).success).toBe(true);
    expect(copyAgentInputSchema.safeParse({ agentId, name: " " }).success).toBe(false);
    expect(copyAgentInputSchema.safeParse({ agentId, lifecycle: "active" }).success).toBe(false);
    expect(deleteAgentInputSchema.safeParse({ agentId, confirm: true }).success).toBe(true);
    expect(deleteAgentInputSchema.safeParse({ agentId, confirm: "true" }).success).toBe(false);
    expect(deleteAgentInputSchema.safeParse({ agentId: "x" }).success).toBe(false);
  });
});

describe("agent and snapshot DTOs", () => {
  const config = { ...validCreate, agentId: randomUUID(), createdAt: now, updatedAt: now };

  it("round-trips an AgentConfig and refuses unknown lifecycle values", () => {
    expect(agentConfigSchema.parse(config)).toEqual(config);
    expect(agentConfigSchema.safeParse({ ...config, lifecycle: "enabled" }).success).toBe(false);
    for (const lifecycle of ["draft", "active", "disabled", "deleted"]) {
      expect(agentConfigSchema.safeParse({ ...config, lifecycle }).success).toBe(true);
    }
  });

  it("describes a snapshot with its evidence", () => {
    const snapshot = {
      snapshotId: randomUUID(),
      agentId: config.agentId,
      createdAt: now,
      lifecycle: "immutable" as const,
      name: "Reviewer",
      roleDescription: "role",
      instructions: "do it",
      runtimeId: "rt",
      runtimeEvidence: [{ source: "mod-01", occurredAt: now, status: "verified" as const }],
    };
    expect(agentSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(agentSnapshotSchema.safeParse({ ...snapshot, runtimeEvidence: [{ source: "x" }] }).success).toBe(false);
  });
});

describe("compatibility and list query", () => {
  const agentId = randomUUID();

  it("requires at least one required capability", () => {
    const base = { agentId, runtimeId: "rt" };
    expect(agentCompatibilityRequestSchema.safeParse({ ...base, requiredCapabilities: {} }).success).toBe(false);
    expect(agentCompatibilityRequestSchema.safeParse({ ...base, requiredCapabilities: { start: false } }).success).toBe(false);
    expect(agentCompatibilityRequestSchema.safeParse({ ...base, requiredCapabilities: { start: true } }).success).toBe(true);
    expect(agentCompatibilityRequestSchema.safeParse({ ...base, requiredCapabilities: { pause: true } }).success).toBe(false);
  });

  it("only knows three verdicts", () => {
    const result = { compatible: "unknown", runtimeId: "rt", evidence: [], reason: "r" };
    expect(agentCompatibilityResultSchema.safeParse(result).success).toBe(true);
    expect(agentCompatibilityResultSchema.safeParse({ ...result, compatible: "yes" }).success).toBe(false);
  });

  it("validates list filters", () => {
    expect(agentListQuerySchema.safeParse({}).success).toBe(true);
    expect(agentListQuerySchema.safeParse({ lifecycle: "deleted", q: "abc" }).success).toBe(true);
    expect(agentListQuerySchema.safeParse({ lifecycle: "enabled" }).success).toBe(false);
    expect(agentListQuerySchema.safeParse({ q: "" }).success).toBe(false);
    expect(agentListQuerySchema.safeParse({ page: "1" }).success).toBe(false);
  });
});
