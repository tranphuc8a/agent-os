import { describe, expect, it } from "vitest";
import {
  COMPATIBILITY_ALERT_TYPES,
  LIFECYCLE_TONES,
  buildCreateInput,
  buildUpdateInput,
  describeCompatibility,
  describeLifecycle,
  diffChanges,
  EMPTY_FORM,
  fieldOfErrorCode,
  formFromAgent,
  isDirty,
  latestAgentEventSeq,
  latestProjectEventSeq,
  projectOptions,
  toListFilter,
  type AgentFormValues,
} from "../../../src/client/features/agents/agentsView.js";
import { makeAgent, PROJECT_ID } from "./agentsTestKit.js";

const filled: AgentFormValues = {
  ...EMPTY_FORM,
  name: "  Reviewer  ",
  roleDescription: "Reviews",
  instructions: "Do it",
  runtimeId: "runtime-a",
  lifecycle: "active",
};

describe("lifecycle labels", () => {
  it("uses a text label and a distinct shape for every lifecycle", () => {
    const views = (["draft", "active", "disabled", "deleted"] as const).map(describeLifecycle);
    expect(views.map((view) => view.label)).toEqual(["Bản nháp", "Đang bật", "Đã tắt", "Đã xóa"]);
    expect(new Set(views.map((view) => view.icon)).size).toBe(4);
  });

  it("gives every lifecycle a tone; an active agent is the only success and a deleted one is an error", () => {
    expect(LIFECYCLE_TONES).toEqual({ draft: "warning", active: "success", disabled: "neutral", deleted: "error" });
  });

  it("never shows an unknown compatibility verdict as success", () => {
    expect(COMPATIBILITY_ALERT_TYPES).toEqual({ compatible: "success", incompatible: "error", unknown: "warning" });
  });

  it("maps the filter to the API filter: default hides deleted by sending no lifecycle", () => {
    expect(toListFilter("x", "visible")).toEqual({ q: "x", lifecycle: undefined });
    expect(toListFilter("", "all")).toEqual({ q: "", lifecycle: "all" });
    expect(toListFilter("", "deleted")).toEqual({ q: "", lifecycle: "deleted" });
  });
});

describe("compatibility wording", () => {
  const base = { runtimeId: "runtime-a", evidence: [], reason: "r" };

  it("never words unknown as compatible and says there is no evidence", () => {
    const view = describeCompatibility({ ...base, compatible: "unknown" });
    expect(view.label).toBe("Chưa xác định");
    expect(`${view.label} ${view.summary}`.toLowerCase()).not.toContain("tương thích");
    expect(view.summary).toContain("Chưa có bằng chứng");
    expect(view.tone).toBe("unknown");
  });

  it("words the two definite verdicts", () => {
    expect(describeCompatibility({ ...base, compatible: "compatible" }).label).toBe("Tương thích");
    const incompatible = describeCompatibility({ ...base, compatible: "incompatible" });
    expect(incompatible.label).toBe("Không tương thích");
    expect(incompatible.summary).toContain("đổi runtime");
  });
});

describe("create payload", () => {
  it("trims, omits empty optionals and keeps the chosen lifecycle", () => {
    const built = buildCreateInput(filled);
    expect(built).toEqual({
      ok: true,
      value: { name: "Reviewer", roleDescription: "Reviews", instructions: "Do it", runtimeId: "runtime-a", lifecycle: "active" },
    });
  });

  it("includes model, output format and default project when set", () => {
    const built = buildCreateInput({ ...filled, model: " m-1 ", outputFormat: "markdown", defaultProjectId: PROJECT_ID });
    expect(built).toMatchObject({
      ok: true,
      value: { model: "m-1", limits: { outputFormat: "markdown" }, defaultProjectId: PROJECT_ID },
    });
  });

  it("maps contract violations to per-field Vietnamese messages", () => {
    const built = buildCreateInput({ ...EMPTY_FORM, name: "bad\nname", runtimeId: "", roleDescription: "r".repeat(2001), outputFormat: "o".repeat(201) });
    if (built.ok) throw new Error("expected errors");
    expect(built.errors.name).toContain("ký tự điều khiển");
    expect(built.errors.runtimeId).toBe("Không được để trống.");
    expect(built.errors.roleDescription).toBe("Tối đa 2000 ký tự.");
    expect(built.errors.outputFormat).toBe("Tối đa 200 ký tự.");
  });

  it("flags an empty name", () => {
    const built = buildCreateInput({ ...filled, name: "   " });
    expect(built).toMatchObject({ ok: false, errors: { name: "Không được để trống." } });
  });

  it("leaves role and instructions to the server for active agents (business rule)", () => {
    const built = buildCreateInput({ ...filled, roleDescription: "", instructions: "" });
    expect(built.ok).toBe(true);
  });
});

describe("update payload", () => {
  const agent = makeAgent({ model: "m-1", limits: { outputFormat: "json" }, defaultProjectId: PROJECT_ID });

  it("reports no change for an untouched form", () => {
    const values = formFromAgent(agent);
    expect(isDirty(agent, values)).toBe(false);
    expect(buildUpdateInput(agent, values)).toEqual({ ok: false, errors: {}, unchanged: true });
  });

  it("sends only changed fields with expectedUpdatedAt and never lifecycle", () => {
    const built = buildUpdateInput(agent, { ...formFromAgent(agent), name: " New ", lifecycle: "active" });
    expect(built).toEqual({
      ok: true,
      value: { agentId: agent.agentId, expectedUpdatedAt: agent.updatedAt, changes: { name: "New" } },
    });
  });

  it("clears emptied optional fields with null", () => {
    const values = { ...formFromAgent(agent), model: "", outputFormat: "", defaultProjectId: "" };
    expect(diffChanges(agent, values)).toEqual({ model: null, limits: null, defaultProjectId: null });
    expect(buildUpdateInput(agent, values)).toMatchObject({ ok: true, value: { changes: { model: null, limits: null, defaultProjectId: null } } });
  });

  it("uses the given expectedUpdatedAt (the form's base) and maps field errors", () => {
    const base = "2026-12-05T08:00:00.000Z";
    expect(buildUpdateInput(agent, { ...formFromAgent(agent), roleDescription: "x" }, base)).toMatchObject({
      ok: true,
      value: { expectedUpdatedAt: base },
    });
    const bad = buildUpdateInput(agent, { ...formFromAgent(agent), name: "  ", model: "m".repeat(201) });
    if (bad.ok) throw new Error("expected errors");
    expect(bad.errors.name).toBe("Không được để trống.");
    expect(bad.errors.model).toBe("Tối đa 200 ký tự.");
  });
});

describe("error code to field", () => {
  it("links the field-specific MOD-02 codes", () => {
    expect(fieldOfErrorCode("AGENT_NAME_TAKEN")).toBe("name");
    expect(fieldOfErrorCode("AGENT_ROLE_REQUIRED")).toBe("roleDescription");
    expect(fieldOfErrorCode("AGENT_INSTRUCTIONS_REQUIRED")).toBe("instructions");
    expect(fieldOfErrorCode("AGENT_PROJECT_UNAVAILABLE")).toBe("defaultProjectId");
    expect(fieldOfErrorCode("AGENT_UPDATE_CONFLICT")).toBeUndefined();
    expect(fieldOfErrorCode(undefined)).toBeUndefined();
  });
});

describe("event triggers", () => {
  it("takes the highest seq of agent events only", () => {
    const events = [
      { eventType: "system.pinged", seq: 9 },
      { eventType: "AgentUpdated", seq: 7 },
      { eventType: "AgentCreated", seq: 3 },
    ];
    expect(latestAgentEventSeq(events)).toBe(7);
    expect(latestAgentEventSeq([])).toBe(0);
    for (const type of ["AgentCreated", "AgentUpdated", "AgentCopied", "AgentEnabled", "AgentDisabled", "AgentDeleted"]) {
      expect(latestAgentEventSeq([{ eventType: type, seq: 4 }]), type).toBe(4);
    }
  });

  it("tracks project events separately", () => {
    expect(latestProjectEventSeq([{ eventType: "ProjectArchived", seq: 5 }, { eventType: "AgentCreated", seq: 8 }])).toBe(5);
  });
});

describe("project options", () => {
  const projects = [
    { projectId: PROJECT_ID, name: "Live", lifecycle: "active" },
    { projectId: "aaaaaaaa-5e4f-4a3b-8c2d-1e0f9a8b7c6d", name: "Old", lifecycle: "archived" },
  ];

  it("disables archived projects and says why", () => {
    const options = projectOptions(projects, "");
    expect(options[0]).toMatchObject({ label: "Live", disabled: false });
    expect(options[1]?.disabled).toBe(true);
    expect(options[1]?.label).toContain("đã lưu trữ");
  });

  it("keeps the stored archived project selectable and adds a missing stored one", () => {
    expect(projectOptions(projects, "aaaaaaaa-5e4f-4a3b-8c2d-1e0f9a8b7c6d")[1]?.disabled).toBe(false);
    const missing = projectOptions(projects, "bbbbbbbb-5e4f-4a3b-8c2d-1e0f9a8b7c6d");
    expect(missing[0]).toMatchObject({ projectId: "bbbbbbbb-5e4f-4a3b-8c2d-1e0f9a8b7c6d", disabled: false });
    expect(missing[0]?.label).toContain("bbbbbbbb");
  });
});
