import { describe, expect, it } from "vitest";
import {
  applyChanges,
  checkRunnableContent,
  copyNameFor,
  nameKeyOf,
  nextTimestamp,
  snapshotOf,
  transitionOf,
} from "../../../src/server/domain/agents/agentRules.js";
import { evaluateCompatibility, type RuntimeCapabilityReport } from "../../../src/server/domain/agents/compatibility.js";
import {
  createUnknownCapabilityReader,
  NO_CAPABILITY_EVIDENCE_SOURCE,
} from "../../../src/server/application/agents/runtimeCapabilityReader.js";
import type { AgentConfig, EvidenceRef } from "../../../src/shared/contracts/index.js";

const t0 = "2026-12-01T10:00:00.000Z";
const agent: AgentConfig = {
  agentId: "3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f607",
  name: "Reviewer",
  roleDescription: "role",
  instructions: "instructions",
  runtimeId: "rt",
  model: "m-1",
  limits: { outputFormat: "markdown" },
  lifecycle: "active",
  createdAt: t0,
  updatedAt: t0,
};

describe("nameKeyOf", () => {
  it("ignores case and Unicode composition", () => {
    expect(nameKeyOf("ĐẠO DIỄN")).toBe(nameKeyOf("đạo diễn"));
    expect(nameKeyOf("é")).toBe(nameKeyOf("é"));
    expect(nameKeyOf("a")).not.toBe(nameKeyOf("b"));
  });
});

describe("nextTimestamp", () => {
  it("is strictly later than the previous value", () => {
    expect(nextTimestamp(t0, "2026-12-01T10:00:05.000Z")).toBe("2026-12-01T10:00:05.000Z");
    expect(nextTimestamp(t0, t0)).toBe("2026-12-01T10:00:00.001Z");
    expect(nextTimestamp(t0, "2026-12-01T09:00:00.000Z")).toBe("2026-12-01T10:00:00.001Z");
  });
});

describe("checkRunnableContent", () => {
  it("needs a role first, then instructions", () => {
    expect(checkRunnableContent(agent)).toBeUndefined();
    expect(checkRunnableContent({ roleDescription: " ", instructions: "" })?.code).toBe("AGENT_ROLE_REQUIRED");
    expect(checkRunnableContent({ roleDescription: "r", instructions: "\n" })?.code).toBe("AGENT_INSTRUCTIONS_REQUIRED");
  });
});

describe("applyChanges", () => {
  it("applies edits without mutating the input and lists only real changes", () => {
    const frozen = structuredClone(agent);
    const result = applyChanges(agent, { name: "Reviewer", instructions: "new", model: null }, "2026-12-01T10:01:00.000Z");
    expect(agent).toEqual(frozen);
    expect(result.changedFields).toEqual(["instructions", "model"]);
    expect(result.config.model).toBeUndefined();
    expect("model" in result.config).toBe(false);
    expect(result.config.instructions).toBe("new");
    expect(result.config.updatedAt).toBe("2026-12-01T10:01:00.000Z");
    expect(result.config.createdAt).toBe(t0);
    expect(result.config.lifecycle).toBe("active");
  });

  it("treats clearing an absent field and re-setting an equal limits object as no change", () => {
    expect(applyChanges(agent, { defaultProjectId: null }, t0).changedFields).toEqual([]);
    expect(applyChanges(agent, { limits: { outputFormat: "markdown" } }, t0).changedFields).toEqual([]);
    expect(applyChanges(agent, { limits: null }, t0).changedFields).toEqual(["limits"]);
  });
});

describe("transitionOf", () => {
  it("allows exactly the documented moves", () => {
    expect(transitionOf("draft", "enable")).toEqual({ to: "active" });
    expect(transitionOf("disabled", "enable")).toEqual({ to: "active" });
    expect(transitionOf("active", "disable")).toEqual({ to: "disabled" });
    for (const from of ["draft", "active", "disabled"] as const) {
      expect(transitionOf(from, "delete")).toEqual({ to: "deleted" });
    }
    expect(transitionOf("active", "enable")).toMatchObject({ code: "AGENT_INVALID_TRANSITION" });
    expect(transitionOf("draft", "disable")).toMatchObject({ code: "AGENT_INVALID_TRANSITION" });
    expect(transitionOf("disabled", "disable")).toMatchObject({ code: "AGENT_INVALID_TRANSITION" });
    for (const action of ["enable", "disable", "delete"] as const) {
      expect(transitionOf("deleted", action)).toMatchObject({ code: "AGENT_DELETED" });
    }
  });
});

describe("copyNameFor", () => {
  it("adds a numbered suffix until the name is free", () => {
    const taken = new Set(["Reviewer (bản sao)", "Reviewer (bản sao 2)"]);
    expect(copyNameFor("Reviewer", (n) => taken.has(n))).toBe("Reviewer (bản sao 3)");
    expect(copyNameFor("Reviewer", () => false)).toBe("Reviewer (bản sao)");
  });

  it("never exceeds 100 characters and gives up when nothing is free", () => {
    const long = "x".repeat(100);
    expect(copyNameFor(long, () => false)?.length).toBeLessThanOrEqual(100);
    expect(copyNameFor("a", () => true)).toBeUndefined();
  });
});

describe("snapshotOf", () => {
  it("copies the configuration deeply and omits absent optional fields", () => {
    const evidence: EvidenceRef[] = [{ source: "s", occurredAt: t0, status: "verified" }];
    const snapshot = snapshotOf(agent, "9b1c2b4a-5d6e-4f70-8a91-b2c3d4e5f609", t0, evidence);
    expect(snapshot).toMatchObject({ lifecycle: "immutable", name: "Reviewer", model: "m-1", agentId: agent.agentId });
    expect(snapshot.limits).toEqual({ outputFormat: "markdown" });
    expect(snapshot.limits).not.toBe(agent.limits);
    expect(snapshot.runtimeEvidence).not.toBe(evidence);
    const bare = snapshotOf({ ...agent, model: undefined, limits: undefined }, "id", t0, []);
    expect("model" in bare).toBe(false);
    expect("limits" in bare).toBe(false);
    expect("defaultProjectId" in bare).toBe(false);
  });
});

describe("evaluateCompatibility", () => {
  const verifiedEvidence: EvidenceRef = { source: "mod-01", occurredAt: t0, status: "verified" };
  const report = (r: Partial<RuntimeCapabilityReport>): RuntimeCapabilityReport => ({
    capabilities: {},
    evidence: [],
    ...r,
  });

  it("is compatible only when every required capability is verified with verified evidence", () => {
    const all = report({ capabilities: { start: "verified", output: "verified" }, evidence: [verifiedEvidence] });
    expect(evaluateCompatibility("rt", { start: true, output: true }, all).compatible).toBe("compatible");
    expect(evaluateCompatibility("rt", { start: true, stop: true }, all).compatible).toBe("unknown");
  });

  it("is unknown when evidence is missing, unknown or not verified", () => {
    expect(evaluateCompatibility("rt", { start: true }, report({})).compatible).toBe("unknown");
    const unknownEvidence = report({
      capabilities: { start: "verified" },
      evidence: [{ source: "mod-01", occurredAt: t0, status: "unknown" }],
    });
    expect(evaluateCompatibility("rt", { start: true }, unknownEvidence).compatible).toBe("unknown");
    expect(evaluateCompatibility("rt", { start: true }, report({ capabilities: { start: "unknown" } })).compatible).toBe("unknown");
  });

  it("is incompatible when a required capability is unsupported, even if others are unknown", () => {
    const result = evaluateCompatibility("rt", { start: true, stop: true }, report({ capabilities: { stop: "unsupported" } }));
    expect(result.compatible).toBe("incompatible");
    expect(result.reason).toContain("stop");
  });

  it("ignores capabilities that are not required", () => {
    const r = report({ capabilities: { start: "verified", stop: "unsupported" }, evidence: [verifiedEvidence] });
    expect(evaluateCompatibility("rt", { start: true, stop: false }, r).compatible).toBe("compatible");
  });
});

describe("createUnknownCapabilityReader", () => {
  it("reports no capability and says so in the evidence", () => {
    const reader = createUnknownCapabilityReader(() => Date.parse(t0));
    expect(reader.read("anything")).toEqual({
      capabilities: {},
      evidence: [{ source: NO_CAPABILITY_EVIDENCE_SOURCE, occurredAt: t0, status: "unknown" }],
    });
  });
});
