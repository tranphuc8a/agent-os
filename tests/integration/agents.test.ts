import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  agentCompatibilityResultSchema,
  apiResultSchema,
  type AgentConfig,
  type EvidenceRef,
} from "../../src/shared/contracts/index.js";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import type { RuntimeCapabilityReader } from "../../src/server/application/agents/runtimeCapabilityReader.js";
import { startHarness, type Auth, type Harness } from "./helpers/harness.js";
import {
  agentListResult,
  agentResult,
  command,
  createAgent,
  envelope,
  get,
  snapshotListResult,
  seedProject,
  snapshotNow,
  validInput,
} from "./helpers/agentsKit.js";

let h: Harness;
let auth: Auth;
let published: StoredEvent[];

beforeEach(async () => {
  published = [];
  h = await startHarness();
  h.container.bus.subscribe((event) => {
    published.push(event);
  });
  auth = await h.login();
});

afterEach(async () => {
  await h.close();
});

function errorOf(body: { ok: boolean }) {
  if (body.ok) throw new Error("expected failure");
  return (body as { ok: false; error: { code: string; entityId?: string; message: string } }).error;
}

const agentEvents = () => published.filter((event) => event.entityType === "agent");

describe("agent.create (AG-001, AG-002)", () => {
  it("saves an active agent and returns committed evidence", async () => {
    const res = await h.post(auth, "agent.create", envelope(validInput({ model: "m-1", limits: { outputFormat: "markdown" } })));
    expect(res.statusCode).toBe(200);
    const body = agentResult.parse(res.json());
    if (!body.ok) throw new Error("expected ok");
    expect(body.data).toMatchObject({
      name: "Reviewer",
      lifecycle: "active",
      model: "m-1",
      limits: { outputFormat: "markdown" },
    });
    expect(body.data.createdAt).toBe(body.data.updatedAt);
    expect(body.evidence).toHaveLength(1);
    expect(body.evidence[0]).toMatchObject({ status: "verified", source: "agents.registry" });
    const stored = await get(h, auth, `/api/agents/${body.data.agentId}`);
    expect(agentResult.parse(stored.body)).toEqual({ ok: true, data: body.data, evidence: [] });
  });

  it("saves a draft, even without role and instructions", async () => {
    const agent = await createAgent(h, auth, { lifecycle: "draft", roleDescription: "", instructions: "" });
    expect(agent.lifecycle).toBe("draft");
  });

  it("refuses an active agent without role or instructions (domain failure, nothing stored)", async () => {
    const noRole = await command(h, auth, "agent.create", validInput({ roleDescription: "   " }));
    expect(noRole.status).toBe(422);
    expect(errorOf(noRole.body).code).toBe("AGENT_ROLE_REQUIRED");
    const noInstructions = await command(h, auth, "agent.create", validInput({ instructions: "" }));
    expect(errorOf(noInstructions.body).code).toBe("AGENT_INSTRUCTIONS_REQUIRED");
    const listed = agentListResult.parse((await get(h, auth, "/api/agents")).body);
    expect(listed.ok && listed.data.agents).toHaveLength(0);
    expect(published).toHaveLength(0);
  });

  it.each([
    ["empty name", { name: "   " }],
    ["name over 100 chars", { name: "x".repeat(101) }],
    ["name with a control character", { name: "bad\nname" }],
    ["role over 2000 chars", { roleDescription: "r".repeat(2001) }],
    ["instructions over 20000 chars", { instructions: "i".repeat(20001) }],
    ["empty runtimeId", { runtimeId: "" }],
    ["runtimeId over 100 chars", { runtimeId: "r".repeat(101) }],
    ["model over 200 chars", { model: "m".repeat(201) }],
    ["outputFormat over 200 chars", { limits: { outputFormat: "o".repeat(201) } }],
    ["unknown limits key", { limits: { tokens: 5 } }],
    ["defaultProjectId not a uuid", { defaultProjectId: "not-a-uuid" }],
    ["lifecycle disabled", { lifecycle: "disabled" }],
    ["lifecycle deleted", { lifecycle: "deleted" }],
    ["unknown field", { agentId: randomUUID() }],
  ])("rejects %s with a 400 envelope", async (_label, patch) => {
    const res = await h.post(auth, "agent.create", envelope({ ...validInput(), ...patch }));
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.json<{ ok: boolean }>()).code).toBe("VALIDATION_FAILED");
    expect(published).toHaveLength(0);
  });

  it("accepts boundary lengths and trims the name", async () => {
    const agent = await createAgent(h, auth, {
      name: `  ${"n".repeat(100)}  `,
      roleDescription: "r".repeat(2000),
      instructions: "i".repeat(20000),
      runtimeId: "r".repeat(100),
      model: "m".repeat(200),
      limits: { outputFormat: "o".repeat(200) },
    });
    expect(agent.name).toBe("n".repeat(100));
  });

  it("rejects a missing field", async () => {
    const withoutName: Record<string, unknown> = { ...validInput() };
    delete withoutName["name"];
    const res = await h.post(auth, "agent.create", envelope(withoutName));
    expect(res.statusCode).toBe(400);
  });

  it("keeps agent names unique among non-deleted agents, case-insensitively", async () => {
    await createAgent(h, auth, { name: "Đạo diễn" });
    const clash = await command(h, auth, "agent.create", validInput({ name: "  đẠO DIỄN " }));
    expect(clash.status).toBe(409);
    expect(errorOf(clash.body).code).toBe("AGENT_NAME_TAKEN");
    expect(agentEvents()).toHaveLength(1);
  });

  it("frees the name after the agent is deleted", async () => {
    const first = await createAgent(h, auth, { name: "Reusable", lifecycle: "draft" });
    await command(h, auth, "agent.delete", { agentId: first.agentId });
    const second = await createAgent(h, auth, { name: "reusable" });
    expect(second.agentId).not.toBe(first.agentId);
  });

  it("emits AgentCreated after commit without instructions in the payload", async () => {
    const agent = await createAgent(h, auth, { instructions: "SECRET-LOOKING-INSTRUCTIONS" });
    expect(agentEvents()).toHaveLength(1);
    const [event] = agentEvents();
    expect(event).toMatchObject({
      entityType: "agent",
      entityId: agent.agentId,
      eventType: "AgentCreated",
      source: "agents.registry",
      payload: { agentId: agent.agentId, name: "Reviewer", lifecycle: "active", runtimeId: "runtime-a" },
    });
    expect(JSON.stringify(event)).not.toContain("SECRET-LOOKING-INSTRUCTIONS");
  });

  it("replays the same commandId with the same result and no second agent or event", async () => {
    const commandId = randomUUID();
    const input = validInput();
    const first = await command(h, auth, "agent.create", input, commandId);
    const second = await h.post(auth, "agent.create", envelope(input, commandId));
    expect(second.headers["x-idempotent-replay"]).toBe("true");
    expect(second.json()).toEqual(first.body);
    const listed = agentListResult.parse((await get(h, auth, "/api/agents")).body);
    expect(listed.ok && listed.data.agents).toHaveLength(1);
    expect(agentEvents()).toHaveLength(1);
  });

  it("refuses the same commandId with different content", async () => {
    const commandId = randomUUID();
    await command(h, auth, "agent.create", validInput(), commandId);
    const other = await command(h, auth, "agent.create", validInput({ name: "Other" }), commandId);
    expect(other.status).toBe(409);
    expect(errorOf(other.body).code).toBe("COMMAND_ID_REUSED");
  });

  it("replays a stored failure identically", async () => {
    await createAgent(h, auth);
    const commandId = randomUUID();
    const first = await command(h, auth, "agent.create", validInput(), commandId);
    const second = await command(h, auth, "agent.create", validInput(), commandId);
    expect(first.status).toBe(409);
    expect(second.body).toEqual(first.body);
  });
});

describe("agent.update (AG-001, AG-003)", () => {
  it("applies changes, bumps updatedAt and reports changed fields", async () => {
    const agent = await createAgent(h, auth, { model: "m-1" });
    const res = await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { name: "Senior reviewer", model: null, limits: { outputFormat: "json" } },
    });
    expect(res.status).toBe(200);
    const body = agentResult.parse(res.body);
    if (!body.ok) throw new Error("expected ok");
    expect(body.data.name).toBe("Senior reviewer");
    expect(body.data.model).toBeUndefined();
    expect(body.data.limits).toEqual({ outputFormat: "json" });
    expect(body.data.createdAt).toBe(agent.createdAt);
    expect(Date.parse(body.data.updatedAt)).toBeGreaterThan(Date.parse(agent.updatedAt));
    const updated = agentEvents().find((event) => event.eventType === "AgentUpdated");
    expect(updated?.payload).toEqual({
      agentId: agent.agentId,
      name: "Senior reviewer",
      lifecycle: "active",
      changedFields: ["name", "model", "limits"],
    });
  });

  it("rejects a stale expectedUpdatedAt with a stable conflict and writes nothing", async () => {
    const agent = await createAgent(h, auth);
    const first = await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { name: "First edit" },
    });
    expect(first.status).toBe(200);
    const before = published.length;
    const stale = await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { name: "Second edit" },
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body)).toMatchObject({ code: "AGENT_UPDATE_CONFLICT", entityId: agent.agentId });
    expect(published).toHaveLength(before);
    const current = agentResult.parse((await get(h, auth, `/api/agents/${agent.agentId}`)).body);
    expect(current.ok && current.data.name).toBe("First edit");
  });

  it("keeps updatedAt strictly increasing for back-to-back edits", async () => {
    let agent = await createAgent(h, auth);
    for (let i = 0; i < 5; i += 1) {
      const res = agentResult.parse(
        (
          await command(h, auth, "agent.update", {
            agentId: agent.agentId,
            expectedUpdatedAt: agent.updatedAt,
            changes: { roleDescription: `role ${i}` },
          })
        ).body,
      );
      if (!res.ok) throw new Error(res.error.code);
      expect(Date.parse(res.data.updatedAt)).toBeGreaterThan(Date.parse(agent.updatedAt));
      agent = res.data;
    }
  });

  it("refuses to blank the instructions of an active agent but allows it on a draft", async () => {
    const active = await createAgent(h, auth, { name: "A" });
    const refused = await command(h, auth, "agent.update", {
      agentId: active.agentId,
      expectedUpdatedAt: active.updatedAt,
      changes: { instructions: "" },
    });
    expect(errorOf(refused.body).code).toBe("AGENT_INSTRUCTIONS_REQUIRED");
    const draft = await createAgent(h, auth, { name: "B", lifecycle: "draft" });
    const allowed = await command(h, auth, "agent.update", {
      agentId: draft.agentId,
      expectedUpdatedAt: draft.updatedAt,
      changes: { instructions: "" },
    });
    expect(allowed.status).toBe(200);
  });

  it("refuses a name that another agent already uses, but allows changing only the case of its own name", async () => {
    await createAgent(h, auth, { name: "Taken" });
    const mine = await createAgent(h, auth, { name: "Mine" });
    const clash = await command(h, auth, "agent.update", {
      agentId: mine.agentId,
      expectedUpdatedAt: mine.updatedAt,
      changes: { name: "TAKEN" },
    });
    expect(errorOf(clash.body).code).toBe("AGENT_NAME_TAKEN");
    const recase = await command(h, auth, "agent.update", {
      agentId: mine.agentId,
      expectedUpdatedAt: mine.updatedAt,
      changes: { name: "MINE" },
    });
    expect(recase.status).toBe(200);
  });

  it("reports unknown and deleted agents, and rejects malformed changes", async () => {
    const missing = await command(h, auth, "agent.update", {
      agentId: randomUUID(),
      expectedUpdatedAt: new Date().toISOString(),
      changes: { name: "x" },
    });
    expect(errorOf(missing.body).code).toBe("AGENT_NOT_FOUND");
    const agent = await createAgent(h, auth, { lifecycle: "draft" });
    await command(h, auth, "agent.delete", { agentId: agent.agentId });
    const deleted = await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { name: "x" },
    });
    expect(errorOf(deleted.body).code).toBe("AGENT_DELETED");
    for (const changes of [{}, { lifecycle: "disabled" }, { agentId: randomUUID() }, { name: "" }]) {
      const res = await command(h, auth, "agent.update", {
        agentId: agent.agentId,
        expectedUpdatedAt: agent.updatedAt,
        changes,
      });
      expect(res.status).toBe(400);
    }
    const noExpected = await command(h, auth, "agent.update", { agentId: agent.agentId, changes: { name: "x" } });
    expect(noExpected.status).toBe(400);
  });
});

describe("default project (MOD-03 integration)", () => {
  it("rejects a default project that does not exist or is archived, on create and update", async () => {
    const missing = await command(h, auth, "agent.create", validInput({ defaultProjectId: randomUUID() }));
    expect(errorOf(missing.body).code).toBe("AGENT_PROJECT_UNAVAILABLE");
    const archived = await command(h, auth, "agent.create", validInput({ defaultProjectId: seedProject(h, "archived") }));
    expect(errorOf(archived.body).code).toBe("AGENT_PROJECT_UNAVAILABLE");

    const agent = await createAgent(h, auth);
    const bad = await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { defaultProjectId: randomUUID() },
    });
    expect(errorOf(bad.body).code).toBe("AGENT_PROJECT_UNAVAILABLE");
    const stored = agentResult.parse((await get(h, auth, `/api/agents/${agent.agentId}`)).body);
    expect(stored.ok && stored.data.defaultProjectId).toBeUndefined();

    const good = await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { defaultProjectId: seedProject(h) },
    });
    expect(agentResult.parse(good.body).ok).toBe(true);
  });

  it("does not re-check the project when an unrelated field changes", async () => {
    const projectId = seedProject(h);
    const agent = await createAgent(h, auth, { defaultProjectId: projectId });
    h.container.db.prepare("UPDATE projects SET lifecycle = 'archived' WHERE project_id = ?").run(projectId);
    const res = await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { model: "m-2" },
    });
    expect(agentResult.parse(res.body).ok).toBe(true);
  });
});

describe("agent.copy (AG-001)", () => {
  it("creates an independent draft with a new id, copied config and no snapshot history", async () => {
    const source = await createAgent(h, auth, {
      model: "m-1",
      defaultProjectId: seedProject(h),
      limits: { outputFormat: "markdown" },
    });
    snapshotNow(h, source.agentId);
    const res = await command(h, auth, "agent.copy", { agentId: source.agentId });
    const body = agentResult.parse(res.body);
    if (!body.ok) throw new Error("expected ok");
    const copy = body.data;
    expect(copy.agentId).not.toBe(source.agentId);
    expect(copy.lifecycle).toBe("draft");
    expect(copy.name).toBe("Reviewer (bản sao)");
    expect(copy).toMatchObject({
      roleDescription: source.roleDescription,
      instructions: source.instructions,
      runtimeId: source.runtimeId,
      model: "m-1",
      defaultProjectId: source.defaultProjectId,
      limits: { outputFormat: "markdown" },
    });
    const snapshots = snapshotListResult.parse((await get(h, auth, `/api/agents/${copy.agentId}/snapshots`)).body);
    expect(snapshots.ok && snapshots.data.snapshots).toHaveLength(0);
    const event = agentEvents().find((e) => e.eventType === "AgentCopied");
    expect(event?.payload).toEqual({
      agentId: copy.agentId,
      sourceAgentId: source.agentId,
      name: copy.name,
      lifecycle: "draft",
    });
    // independent: editing the copy leaves the source alone
    await command(h, auth, "agent.update", {
      agentId: copy.agentId,
      expectedUpdatedAt: copy.updatedAt,
      changes: { instructions: "changed" },
    });
    const sourceNow = agentResult.parse((await get(h, auth, `/api/agents/${source.agentId}`)).body);
    expect(sourceNow.ok && sourceNow.data.instructions).toBe(source.instructions);
  });

  it("numbers further copies, accepts an explicit name, and refuses a taken one", async () => {
    const source = await createAgent(h, auth);
    const names: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const body = agentResult.parse((await command(h, auth, "agent.copy", { agentId: source.agentId })).body);
      if (body.ok) names.push(body.data.name);
    }
    expect(names).toEqual(["Reviewer (bản sao)", "Reviewer (bản sao 2)", "Reviewer (bản sao 3)"]);
    const named = await command(h, auth, "agent.copy", { agentId: source.agentId, name: "Custom" });
    expect(named.status).toBe(200);
    const taken = await command(h, auth, "agent.copy", { agentId: source.agentId, name: "custom" });
    expect(errorOf(taken.body).code).toBe("AGENT_NAME_TAKEN");
  });

  it("keeps the generated name within 100 characters", async () => {
    const source = await createAgent(h, auth, { name: "n".repeat(100) });
    const body = agentResult.parse((await command(h, auth, "agent.copy", { agentId: source.agentId })).body);
    expect(body.ok && body.data.name.length).toBeLessThanOrEqual(100);
    expect(body.ok && body.data.name.endsWith("(bản sao)")).toBe(true);
  });

  it("refuses unknown and deleted sources", async () => {
    const missing = await command(h, auth, "agent.copy", { agentId: randomUUID() });
    expect(errorOf(missing.body).code).toBe("AGENT_NOT_FOUND");
    const agent = await createAgent(h, auth, { lifecycle: "draft" });
    await command(h, auth, "agent.delete", { agentId: agent.agentId });
    const deleted = await command(h, auth, "agent.copy", { agentId: agent.agentId });
    expect(errorOf(deleted.body).code).toBe("AGENT_DELETED");
  });
});

describe("enable / disable / delete (AG-001, AG-006, AG-007)", () => {
  const stateOf = async (agentId: string): Promise<AgentConfig> => {
    const body = agentResult.parse((await get(h, auth, `/api/agents/${agentId}`)).body);
    if (!body.ok) throw new Error("missing");
    return body.data;
  };

  it("walks draft -> active -> disabled -> active with events", async () => {
    const agent = await createAgent(h, auth, { lifecycle: "draft" });
    expect((await command(h, auth, "agent.enable", { agentId: agent.agentId })).status).toBe(200);
    expect((await stateOf(agent.agentId)).lifecycle).toBe("active");
    expect((await command(h, auth, "agent.disable", { agentId: agent.agentId })).status).toBe(200);
    expect((await stateOf(agent.agentId)).lifecycle).toBe("disabled");
    expect((await command(h, auth, "agent.enable", { agentId: agent.agentId })).status).toBe(200);
    expect(agentEvents().map((e) => e.eventType)).toEqual([
      "AgentCreated",
      "AgentEnabled",
      "AgentDisabled",
      "AgentEnabled",
    ]);
    expect(agentEvents()[2]?.payload).toMatchObject({ lifecycle: "disabled", previousLifecycle: "active" });
  });

  it("refuses invalid transitions", async () => {
    const draft = await createAgent(h, auth, { lifecycle: "draft" });
    expect(errorOf((await command(h, auth, "agent.disable", { agentId: draft.agentId })).body).code).toBe(
      "AGENT_INVALID_TRANSITION",
    );
    const active = await createAgent(h, auth, { name: "Other" });
    expect(errorOf((await command(h, auth, "agent.enable", { agentId: active.agentId })).body).code).toBe(
      "AGENT_INVALID_TRANSITION",
    );
  });

  it("will not enable a draft that lacks role or instructions", async () => {
    const draft = await createAgent(h, auth, { lifecycle: "draft", instructions: "" });
    const res = await command(h, auth, "agent.enable", { agentId: draft.agentId });
    expect(errorOf(res.body).code).toBe("AGENT_INSTRUCTIONS_REQUIRED");
    expect((await stateOf(draft.agentId)).lifecycle).toBe("draft");
  });

  it("requires confirmation to delete an active agent and changes nothing without it", async () => {
    const agent = await createAgent(h, auth);
    const before = published.length;
    const refused = await command(h, auth, "agent.delete", { agentId: agent.agentId });
    expect(refused.status).toBe(422);
    expect(errorOf(refused.body)).toMatchObject({
      code: "AGENT_IN_USE_CONFIRMATION_REQUIRED",
      entityId: agent.agentId,
    });
    expect(published).toHaveLength(before);
    expect((await stateOf(agent.agentId)).lifecycle).toBe("active");
    const explicitFalse = await command(h, auth, "agent.delete", { agentId: agent.agentId, confirm: false });
    expect(errorOf(explicitFalse.body).code).toBe("AGENT_IN_USE_CONFIRMATION_REQUIRED");
    const confirmed = await command(h, auth, "agent.delete", { agentId: agent.agentId, confirm: true });
    expect(confirmed.status).toBe(200);
    expect((await stateOf(agent.agentId)).lifecycle).toBe("deleted");
  });

  it("deletes draft and disabled agents without confirmation", async () => {
    const draft = await createAgent(h, auth, { name: "D1", lifecycle: "draft" });
    expect((await command(h, auth, "agent.delete", { agentId: draft.agentId })).status).toBe(200);
    const other = await createAgent(h, auth, { name: "D2" });
    await command(h, auth, "agent.disable", { agentId: other.agentId });
    expect((await command(h, auth, "agent.delete", { agentId: other.agentId })).status).toBe(200);
    expect(agentEvents().filter((e) => e.eventType === "AgentDeleted")).toHaveLength(2);
  });

  it("keeps snapshots readable and the agent retrievable after a logical delete", async () => {
    const agent = await createAgent(h, auth);
    const snap = snapshotNow(h, agent.agentId);
    expect(snap.ok).toBe(true);
    await command(h, auth, "agent.delete", { agentId: agent.agentId, confirm: true });
    const snapshots = snapshotListResult.parse((await get(h, auth, `/api/agents/${agent.agentId}/snapshots`)).body);
    expect(snapshots.ok && snapshots.data.snapshots).toHaveLength(1);
    expect(snapshots.ok && snapshots.data.snapshots[0]?.name).toBe("Reviewer");
    const direct = await stateOf(agent.agentId);
    expect(direct.lifecycle).toBe("deleted");
    const listed = agentListResult.parse((await get(h, auth, "/api/agents")).body);
    expect(listed.ok && listed.data.agents).toHaveLength(0);
    const deletedOnly = agentListResult.parse((await get(h, auth, "/api/agents?lifecycle=deleted")).body);
    expect(deletedOnly.ok && deletedOnly.data.agents.map((a) => a.agentId)).toEqual([agent.agentId]);
  });

  it("makes a deleted agent immutable: no enable, disable, delete or update", async () => {
    const agent = await createAgent(h, auth, { lifecycle: "draft" });
    await command(h, auth, "agent.delete", { agentId: agent.agentId });
    for (const op of ["agent.enable", "agent.disable", "agent.delete"]) {
      const res = await command(h, auth, op, { agentId: agent.agentId });
      expect(errorOf(res.body).code).toBe("AGENT_DELETED");
    }
  });

  it("reports an unknown agent", async () => {
    const res = await command(h, auth, "agent.enable", { agentId: randomUUID() });
    expect(errorOf(res.body).code).toBe("AGENT_NOT_FOUND");
  });

  it("rejects extra fields in lifecycle payloads", async () => {
    const agent = await createAgent(h, auth);
    expect((await command(h, auth, "agent.disable", { agentId: agent.agentId, confirm: true })).status).toBe(400);
    expect((await command(h, auth, "agent.delete", { agentId: agent.agentId, confirm: "yes" })).status).toBe(400);
  });
});

describe("snapshots (AG-003, AG-007)", () => {
  const evidence: EvidenceRef[] = [
    { source: "runtime.capabilities", occurredAt: "2026-12-01T10:00:00.000Z", eventId: "e-1", status: "verified" },
  ];

  it("captures the configuration at call time and ignores later edits", async () => {
    const agent = await createAgent(h, auth, { model: "m-1", limits: { outputFormat: "markdown" } });
    const snap = snapshotNow(h, agent.agentId, evidence);
    if (!snap.ok) throw new Error(snap.error.code);
    expect(snap.data).toMatchObject({
      agentId: agent.agentId,
      lifecycle: "immutable",
      name: "Reviewer",
      instructions: "Be thorough and concise.",
      runtimeId: "runtime-a",
      model: "m-1",
      limits: { outputFormat: "markdown" },
      runtimeEvidence: evidence,
    });

    await command(h, auth, "agent.update", {
      agentId: agent.agentId,
      expectedUpdatedAt: agent.updatedAt,
      changes: { name: "Renamed", instructions: "New instructions", model: null },
    });
    const later = snapshotNow(h, agent.agentId, evidence);
    if (!later.ok) throw new Error(later.error.code);
    expect(later.data.snapshotId).not.toBe(snap.data.snapshotId);
    expect(later.data.name).toBe("Renamed");

    const listed = snapshotListResult.parse((await get(h, auth, `/api/agents/${agent.agentId}/snapshots`)).body);
    if (!listed.ok) throw new Error("expected ok");
    expect(listed.data.snapshots).toEqual([snap.data, later.data]);
    expect(listed.data.snapshots[0]?.name).toBe("Reviewer");
    expect(listed.data.snapshots[0]?.model).toBe("m-1");
  });

  it("emits AgentSnapshotCreated with ids only", async () => {
    const agent = await createAgent(h, auth, { instructions: "PRIVATE-TEXT" });
    const snap = snapshotNow(h, agent.agentId);
    if (!snap.ok) throw new Error("expected ok");
    const event = published.find((e) => e.eventType === "AgentSnapshotCreated");
    expect(event).toMatchObject({
      entityType: "agentSnapshot",
      entityId: snap.data.snapshotId,
      payload: { snapshotId: snap.data.snapshotId, agentId: agent.agentId, name: "Reviewer" },
    });
    expect(JSON.stringify(event)).not.toContain("PRIVATE-TEXT");
  });

  it.each(["draft", "disabled", "deleted"] as const)("refuses to snapshot a %s agent", async (state) => {
    const agent = await createAgent(h, auth, { lifecycle: state === "draft" ? "draft" : "active" });
    if (state === "disabled") await command(h, auth, "agent.disable", { agentId: agent.agentId });
    if (state === "deleted") await command(h, auth, "agent.delete", { agentId: agent.agentId, confirm: true });
    const before = published.length;
    const result = snapshotNow(h, agent.agentId);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("AGENT_NOT_RUNNABLE");
      expect(result.error.entityId).toBe(agent.agentId);
    }
    expect(published).toHaveLength(before);
    const listed = snapshotListResult.parse((await get(h, auth, `/api/agents/${agent.agentId}/snapshots`)).body);
    expect(listed.ok && listed.data.snapshots).toHaveLength(0);
  });

  it("reports an unknown agent", () => {
    const result = snapshotNow(h, randomUUID());
    expect(result.ok === false && result.error.code).toBe("AGENT_NOT_FOUND");
  });

  it("keeps disabled-agent snapshots readable (AG-007)", async () => {
    const agent = await createAgent(h, auth);
    snapshotNow(h, agent.agentId);
    await command(h, auth, "agent.disable", { agentId: agent.agentId });
    const listed = snapshotListResult.parse((await get(h, auth, `/api/agents/${agent.agentId}/snapshots`)).body);
    expect(listed.ok && listed.data.snapshots).toHaveLength(1);
  });
});

describe("GET /api/agents", () => {
  it("lists non-deleted agents, filters by lifecycle and searches name and role", async () => {
    await createAgent(h, auth, { name: "Alpha", roleDescription: "Writes code" });
    const beta = await createAgent(h, auth, { name: "Beta", roleDescription: "Tests ĐẶC BIỆT" });
    await createAgent(h, auth, { name: "Gamma", lifecycle: "draft" });
    await command(h, auth, "agent.disable", { agentId: beta.agentId });
    const names = async (query: string) => {
      const body = agentListResult.parse((await get(h, auth, `/api/agents${query}`)).body);
      return body.ok ? body.data.agents.map((a) => a.name) : [];
    };
    expect(await names("")).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(await names("?lifecycle=draft")).toEqual(["Gamma"]);
    expect(await names("?lifecycle=disabled")).toEqual(["Beta"]);
    expect(await names("?q=ALP")).toEqual(["Alpha"]);
    expect(await names("?q=đặc%20biệt")).toEqual(["Beta"]);
    expect(await names("?q=%25")).toEqual([]);
    expect(await names("?lifecycle=active&q=a")).toEqual(["Alpha"]);
  });

  it("rejects invalid or unknown query parameters with 400", async () => {
    for (const query of ["?lifecycle=archived", "?q=", `?q=${"x".repeat(101)}`, "?other=1", "?q=a&q=b"]) {
      const res = await get(h, auth, `/api/agents${query}`);
      expect(res.status).toBe(400);
      expect(errorOf(res.body).code).toBe("VALIDATION_FAILED");
    }
  });

  it("returns 404 for an unknown agent and 400 for a malformed id", async () => {
    const missing = await get(h, auth, `/api/agents/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(errorOf(missing.body).code).toBe("AGENT_NOT_FOUND");
    expect((await get(h, auth, "/api/agents/not-a-uuid")).status).toBe(400);
    expect((await get(h, auth, `/api/agents/${randomUUID()}/snapshots`)).status).toBe(404);
  });

  it("requires a session for every read route and agent command", async () => {
    const id = randomUUID();
    for (const url of ["/api/agents", `/api/agents/${id}`, `/api/agents/${id}/snapshots`, `/api/agents/${id}/compatibility?runtimeId=r&start=true`]) {
      const res = await get(h, null, url);
      expect(res.status, url).toBe(401);
    }
    const res = await h.post(null, "agent.create", envelope(validInput()));
    expect(res.statusCode).toBe(401);
    const noCsrf = await h.post({ ...auth, csrf: "wrong" }, "agent.create", envelope(validInput()));
    expect(noCsrf.statusCode).toBe(403);
    expect(published).toHaveLength(0);
  });

  it("refuses agent commands from a foreign Origin", async () => {
    const res = await h.post(auth, "agent.create", envelope(validInput()), { origin: "http://evil.example" });
    expect(res.statusCode).toBe(403);
    expect(published).toHaveLength(0);
  });
});

describe("compatibility (AG-004, AG-005)", () => {
  const compat = async (agentId: string, query: string) => {
    const res = await get(h, auth, `/api/agents/${agentId}/compatibility${query}`);
    return { status: res.status, body: apiResultSchema(agentCompatibilityResultSchema).parse(res.body) };
  };

  it("is unknown (never compatible) while no capability evidence exists", async () => {
    const agent = await createAgent(h, auth);
    const { status, body } = await compat(agent.agentId, "?runtimeId=runtime-a&start=true&output=true");
    expect(status).toBe(200);
    if (!body.ok) throw new Error("expected ok");
    expect(body.data.compatible).toBe("unknown");
    expect(body.data.runtimeId).toBe("runtime-a");
    expect(body.data.evidence).toHaveLength(1);
    expect(body.data.evidence[0]).toMatchObject({ source: "runtime.capabilities", status: "unknown" });
    expect(body.data.reason).toMatch(/No verified evidence/);
  });

  it("rejects a request that requires nothing or is malformed", async () => {
    const agent = await createAgent(h, auth);
    for (const query of ["?runtimeId=r", "?runtimeId=r&start=false", "?start=true", "?runtimeId=r&start=maybe", "?runtimeId=r&start=true&x=1"]) {
      const res = await get(h, auth, `/api/agents/${agent.agentId}/compatibility${query}`);
      expect(res.status, query).toBe(400);
    }
    expect((await get(h, auth, `/api/agents/${randomUUID()}/compatibility?runtimeId=r&start=true`)).status).toBe(404);
  });

  it("uses an injected reader: incompatible, compatible only with verified evidence, unknown when the reader fails", async () => {
    await h.close();
    const verified: EvidenceRef = {
      source: "mod-01",
      occurredAt: "2026-12-01T10:00:00.000Z",
      eventId: "ev-1",
      status: "verified",
    };
    const reader: RuntimeCapabilityReader = {
      read: (runtimeId) => {
        if (runtimeId === "good") {
          return { capabilities: { start: "verified", output: "verified", stop: "verified" }, evidence: [verified] };
        }
        if (runtimeId === "no-stop") {
          return { capabilities: { start: "verified", stop: "unsupported" }, evidence: [verified] };
        }
        if (runtimeId === "claims-without-evidence") {
          return { capabilities: { start: "verified" }, evidence: [] };
        }
        throw new Error("probe crashed");
      },
    };
    h = await startHarness({ app: { capabilityReader: reader } });
    auth = await h.login();
    const agent = await createAgent(h, auth);
    const verdict = async (runtimeId: string, flags: string) => {
      const { body } = await compat(agent.agentId, `?runtimeId=${runtimeId}&${flags}`);
      if (!body.ok) throw new Error("expected ok");
      return body.data;
    };
    expect((await verdict("good", "start=true&output=true&stop=true")).compatible).toBe("compatible");
    const incompatible = await verdict("no-stop", "start=true&stop=true");
    expect(incompatible.compatible).toBe("incompatible");
    expect(incompatible.reason).toMatch(/stop/);
    expect((await verdict("no-stop", "start=true")).compatible).toBe("compatible");
    expect((await verdict("good", "start=true&output=true&stop=true")).evidence).toEqual([verified]);
    expect((await verdict("claims-without-evidence", "start=true")).compatible).toBe("unknown");
    const crashed = await verdict("boom", "start=true");
    expect(crashed.compatible).toBe("unknown");
    expect(crashed.evidence[0]?.status).toBe("unknown");
  });
});
