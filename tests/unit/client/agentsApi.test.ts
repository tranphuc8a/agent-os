import { describe, expect, it } from "vitest";
import { AGENT_ERROR_CODES } from "../../../src/shared/contracts/index.js";
import { createApiClient } from "../../../src/client/api/client.js";
import { AGENT_ERROR_MESSAGES, createAgentsApi } from "../../../src/client/features/agents/agentsApi.js";
import { AGENT_ID, makeAgent } from "./agentsTestKit.js";

type Call = { url: string; init: RequestInit };

function fakeFetch(replies: Array<Response | Error>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...replies];
  const impl: typeof fetch = (input, init) => {
    calls.push({ url: typeof input === "string" ? input : "non-string-input", init: init ?? {} });
    const next = queue.shift();
    if (next === undefined) return Promise.reject(new Error("unexpected extra fetch"));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { fetch: impl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const session = () => json({ ok: true, data: { csrfToken: "csrf-1", expiresAt: "2030-01-01T00:00:00.000Z" }, evidence: [] });
const okEnvelope = (data: unknown, headers: Record<string, string> = {}) =>
  json({ ok: true, data, evidence: [] }, 200, headers);
const errEnvelope = (code: string, status: number, message = "RAW SERVER TEXT with secret path /home/x") =>
  json(
    {
      ok: false,
      error: { code, message, source: "agents.registry", retryable: false, correlationId: "00000000-0000-4000-8000-0000000000aa" },
    },
    status,
  );

function sequentialIds(): () => string {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
}

function bodyOf(call: Call | undefined): { commandId: string; correlationId: string; payload: unknown } {
  return JSON.parse(call?.init.body as string) as { commandId: string; correlationId: string; payload: unknown };
}

const input = {
  name: "Reviewer",
  roleDescription: "r",
  instructions: "i",
  runtimeId: "runtime-a",
  lifecycle: "active",
} as const;

describe("agent commands", () => {
  it("posts an ApiRequest with fresh UUIDs to the allow-listed operation and parses the agent", async () => {
    const { fetch, calls } = fakeFetch([session(), okEnvelope(makeAgent())]);
    const api = createAgentsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.createAgent(input);
    expect(outcome.commandId).toBe("00000000-0000-4000-8000-000000000001");
    expect(outcome.correlationId).toBe("00000000-0000-4000-8000-000000000002");
    expect(outcome.result).toMatchObject({ ok: true, data: { name: "Reviewer", lifecycle: "active" } });
    expect(calls[1]?.url).toBe("/api/commands/agent.create");
    expect(calls[1]?.init.method).toBe("POST");
    expect(bodyOf(calls[1])).toEqual({
      commandId: outcome.commandId,
      correlationId: outcome.correlationId,
      payload: input,
    });
  });

  it.each([
    ["updateAgent", "agent.update", (api: ReturnType<typeof createAgentsApi>) =>
      api.updateAgent({ agentId: AGENT_ID, expectedUpdatedAt: "2026-12-05T08:30:00.000Z", changes: { name: "x" } })],
    ["copyAgent", "agent.copy", (api: ReturnType<typeof createAgentsApi>) => api.copyAgent({ agentId: AGENT_ID })],
    ["enableAgent", "agent.enable", (api: ReturnType<typeof createAgentsApi>) => api.enableAgent(AGENT_ID)],
    ["disableAgent", "agent.disable", (api: ReturnType<typeof createAgentsApi>) => api.disableAgent(AGENT_ID)],
    ["deleteAgent", "agent.delete", (api: ReturnType<typeof createAgentsApi>) => api.deleteAgent({ agentId: AGENT_ID, confirm: true })],
  ])("%s uses %s", async (_name, operation, run) => {
    const { fetch, calls } = fakeFetch([session(), okEnvelope(makeAgent())]);
    const api = createAgentsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await run(api);
    expect(outcome.result.ok).toBe(true);
    expect(calls[1]?.url).toBe(`/api/commands/${operation}`);
  });

  it("reports a replayed result", async () => {
    const { fetch } = fakeFetch([session(), okEnvelope(makeAgent(), { "x-idempotent-replay": "true" })]);
    const api = createAgentsApi(createApiClient({ fetch }));
    const outcome = await api.enableAgent(AGENT_ID);
    expect(outcome.result).toMatchObject({ ok: true, replayed: true });
  });

  it("rejects a response that does not match the agent schema", async () => {
    const { fetch } = fakeFetch([session(), okEnvelope({ agentId: "nope" })]);
    const outcome = await createAgentsApi(createApiClient({ fetch })).enableAgent(AGENT_ID);
    expect(outcome.result).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
  });

  it("retries once after a network failure with the SAME commandId", async () => {
    const { fetch, calls } = fakeFetch([session(), new TypeError("down"), okEnvelope(makeAgent())]);
    const api = createAgentsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.createAgent(input);
    expect(outcome.result.ok).toBe(true);
    expect(calls).toHaveLength(3);
    expect(bodyOf(calls[1]).commandId).toBe(bodyOf(calls[2]).commandId);
  });

  it("does not retry a definite domain failure", async () => {
    const { fetch, calls } = fakeFetch([session(), errEnvelope("AGENT_NAME_TAKEN", 409)]);
    const outcome = await createAgentsApi(createApiClient({ fetch })).createAgent(input);
    expect(outcome.result.ok).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("reuses given ids to resend on purpose", async () => {
    const { fetch, calls } = fakeFetch([session(), okEnvelope(makeAgent())]);
    const ids = { commandId: "00000000-0000-4000-8000-0000000000c1", correlationId: "00000000-0000-4000-8000-0000000000c2" };
    await createAgentsApi(createApiClient({ fetch })).enableAgent(AGENT_ID, ids);
    expect(bodyOf(calls[1])).toMatchObject(ids);
  });
});

describe("error messages", () => {
  const codes = Object.values(AGENT_ERROR_CODES);

  it("has a fixed Vietnamese message for every MOD-02 error code", () => {
    for (const code of codes) {
      expect(AGENT_ERROR_MESSAGES[code], code).toMatch(/\S/);
    }
  });

  it.each(codes)("%s never exposes the raw server message", async (code) => {
    const status = code === AGENT_ERROR_CODES.notFound ? 404 : 422;
    const { fetch } = fakeFetch([session(), errEnvelope(code, status)]);
    const outcome = await createAgentsApi(createApiClient({ fetch })).enableAgent(AGENT_ID);
    if (outcome.result.ok) throw new Error("expected failure");
    expect(outcome.result.error.code).toBe(code);
    expect(outcome.result.error.message).toBe(AGENT_ERROR_MESSAGES[code]);
    expect(outcome.result.error.message).not.toContain("RAW SERVER TEXT");
  });

  it("maps VALIDATION_FAILED to fixed text and keeps unknown codes on the client's own text", async () => {
    const validation = fakeFetch([session(), errEnvelope("VALIDATION_FAILED", 400)]);
    const first = await createAgentsApi(createApiClient({ fetch: validation.fetch })).createAgent(input);
    if (first.result.ok) throw new Error("expected failure");
    expect(first.result.error.message).toBe(AGENT_ERROR_MESSAGES["VALIDATION_FAILED"]);
    const other = fakeFetch([session(), errEnvelope("SOMETHING_ELSE", 422)]);
    const second = await createAgentsApi(createApiClient({ fetch: other.fetch })).createAgent(input);
    if (second.result.ok) throw new Error("expected failure");
    expect(second.result.error.message).toBe("Backend từ chối yêu cầu.");
  });
});

describe("reads", () => {
  it("lists agents with lifecycle and q in the query string", async () => {
    const { fetch, calls } = fakeFetch([okEnvelope({ agents: [makeAgent()] })]);
    const result = await createAgentsApi(createApiClient({ fetch })).listAgents({ lifecycle: "draft", q: " rev " });
    expect(result).toMatchObject({ ok: true, data: [{ name: "Reviewer" }] });
    expect(calls[0]?.url).toBe("/api/agents?lifecycle=draft&q=rev");
    expect(calls[0]?.init.method).toBe("GET");
  });

  it("lists without a lifecycle by default (the server hides deleted agents)", async () => {
    const { fetch, calls } = fakeFetch([okEnvelope({ agents: [] })]);
    await createAgentsApi(createApiClient({ fetch })).listAgents();
    expect(calls[0]?.url).toBe("/api/agents");
  });

  it("'all' merges the live list with the deleted one", async () => {
    const deleted = makeAgent({ agentId: "7b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b", name: "Gone", lifecycle: "deleted" });
    const { fetch, calls } = fakeFetch([okEnvelope({ agents: [makeAgent()] }), okEnvelope({ agents: [deleted] })]);
    const result = await createAgentsApi(createApiClient({ fetch })).listAgents({ lifecycle: "all" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.map((agent) => agent.name)).toEqual(["Reviewer", "Gone"]);
    expect(calls.map((call) => call.url).sort()).toEqual(["/api/agents", "/api/agents?lifecycle=deleted"]);
  });

  it("reads snapshots and compatibility with the requested capabilities", async () => {
    const compat = { compatible: "unknown", runtimeId: "runtime-a", evidence: [], reason: "no evidence" };
    const { fetch, calls } = fakeFetch([okEnvelope({ snapshots: [] }), okEnvelope(compat)]);
    const api = createAgentsApi(createApiClient({ fetch }));
    const snapshots = await api.listSnapshots(AGENT_ID);
    expect(snapshots).toMatchObject({ ok: true, data: [] });
    const result = await api.checkCompatibility(AGENT_ID, "runtime-a", { start: true, output: false, stop: true });
    expect(result).toMatchObject({ ok: true, data: { compatible: "unknown" } });
    expect(calls[0]?.url).toBe(`/api/agents/${AGENT_ID}/snapshots`);
    expect(calls[1]?.url).toBe(`/api/agents/${AGENT_ID}/compatibility?runtimeId=runtime-a&start=true&stop=true`);
  });

  it("maps a missing session on a read to the session_required kind with fixed text", async () => {
    const { fetch } = fakeFetch([errEnvelope("SESSION_REQUIRED", 401)]);
    const result = await createAgentsApi(createApiClient({ fetch })).listAgents();
    expect(result).toMatchObject({ ok: false, error: { kind: "session_required" } });
  });

  it("reads the project list for the default-project choice", async () => {
    const project = {
      projectId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
      name: "Demo",
      workspacePath: "/w",
      metadata: {},
      lifecycle: "active",
      accessibility: "available",
      accessibilityCheckedAt: "2026-12-05T08:00:00.000Z",
      accessibilityEvidence: [],
      createdAt: "2026-12-05T08:00:00.000Z",
      updatedAt: "2026-12-05T08:00:00.000Z",
    };
    const { fetch, calls } = fakeFetch([okEnvelope({ projects: [project] })]);
    const result = await createAgentsApi(createApiClient({ fetch })).listProjects();
    expect(result).toMatchObject({ ok: true, data: [{ name: "Demo" }] });
    expect(calls[0]?.url).toBe("/api/projects?limit=200");
  });
});
