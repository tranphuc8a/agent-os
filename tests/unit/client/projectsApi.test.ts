import { describe, expect, it } from "vitest";
import { createApiClient } from "../../../src/client/api/client.js";
import { createProjectsApi, listQuery } from "../../../src/client/features/projects/projectsApi.js";
import { makeCreateData, makeDetail, PROJECT_ID } from "./projectsTestKit.js";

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
const session = () =>
  json({ ok: true, data: { csrfToken: "csrf-1", expiresAt: "2030-01-01T00:00:00.000Z" }, evidence: [] });
const okBody = (data: unknown) => ({ ok: true, data, evidence: [] });
const errBody = (code: string, status: number) =>
  json(
    { ok: false, error: { code, message: "server text", source: "project-management", retryable: false, correlationId: PROJECT_ID } },
    status,
  );

function sequentialIds(): () => string {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
}

function bodyOf(call: Call | undefined): { commandId: string; correlationId: string; payload: unknown } {
  return JSON.parse(call?.init.body as string) as { commandId: string; correlationId: string; payload: unknown };
}

describe("listQuery", () => {
  it("omits empty text and the all-lifecycle filter but always sends the limit", () => {
    expect(listQuery({ q: "  ", lifecycle: "all" })).toBe("limit=100");
    expect(listQuery({ q: " du an ", lifecycle: "active" })).toBe("q=du+an&lifecycle=active&limit=100");
  });
});

describe("projects reads", () => {
  it("lists projects with a GET and parses the response with the shared schema", async () => {
    const { fetch, calls } = fakeFetch([json(okBody({ projects: [makeDetail().project] }))]);
    const api = createProjectsApi(createApiClient({ fetch }));
    const result = await api.listProjects({ q: "cổng", lifecycle: "draft" });
    expect(result).toMatchObject({ ok: true, data: { projects: [{ name: "Cổng thông tin" }] } });
    expect(calls[0]?.url).toBe(`/api/projects?q=c%E1%BB%95ng&lifecycle=draft&limit=100`);
    expect(calls[0]?.init.method).toBe("GET");
  });

  it("reports an invalid_response when the data does not match the contract", async () => {
    const { fetch } = fakeFetch([json(okBody({ projects: [{ projectId: "x" }] }))]);
    const result = await createProjectsApi(createApiClient({ fetch })).listProjects({ q: "", lifecycle: "all" });
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
  });

  it("gets one project and maps an unknown id to PROJECT_NOT_FOUND", async () => {
    const { fetch, calls } = fakeFetch([json(okBody(makeDetail())), errBody("PROJECT_NOT_FOUND", 404)]);
    const api = createProjectsApi(createApiClient({ fetch }));
    expect(await api.getProject(PROJECT_ID)).toMatchObject({ ok: true, data: { project: { projectId: PROJECT_ID } } });
    expect(calls[0]?.url).toBe(`/api/projects/${PROJECT_ID}`);
    expect(await api.getProject("nope/../x")).toMatchObject({ ok: false, error: { code: "PROJECT_NOT_FOUND" } });
    expect(calls[1]?.url).toBe("/api/projects/nope%2F..%2Fx");
  });
});

describe("project commands", () => {
  it("posts an ApiRequest with fresh UUID ids to the allow-listed operation and parses the data", async () => {
    const { fetch, calls } = fakeFetch([session(), json(okBody(makeCreateData()))]);
    const api = createProjectsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.createProject({ name: "A", workspacePath: "/w" });
    expect(outcome.commandId).toBe("00000000-0000-4000-8000-000000000001");
    expect(outcome.correlationId).toBe("00000000-0000-4000-8000-000000000002");
    expect(outcome.result).toMatchObject({ ok: true, data: { inspection: { reason: "ok" } } });
    expect(calls[1]?.url).toBe("/api/commands/project.create");
    expect(calls[1]?.init.method).toBe("POST");
    expect(bodyOf(calls[1])).toEqual({
      commandId: outcome.commandId,
      correlationId: outcome.correlationId,
      payload: { name: "A", workspacePath: "/w" },
    });
    expect((calls[1]?.init.headers as Record<string, string>)["x-csrf-token"]).toBe("csrf-1");
  });

  it.each([
    ["updateProject", "project.update", (api: ReturnType<typeof createProjectsApi>) =>
      api.updateProject({ projectId: PROJECT_ID, expectedUpdatedAt: "2026-12-05T08:00:00.000Z", name: "B" }),
      { projectId: PROJECT_ID, expectedUpdatedAt: "2026-12-05T08:00:00.000Z", name: "B" }],
    ["archiveProject", "project.archive", (api: ReturnType<typeof createProjectsApi>) =>
      api.archiveProject({ projectId: PROJECT_ID }), { projectId: PROJECT_ID }],
    ["validateWorkspace", "workspace.validate", (api: ReturnType<typeof createProjectsApi>) =>
      api.validateWorkspace(PROJECT_ID), { projectId: PROJECT_ID }],
  ])("%s uses %s and the documented payload", async (_name, operation, run, payload) => {
    const { fetch, calls } = fakeFetch([session(), json(okBody(makeCreateData()))]);
    const api = createProjectsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await run(api);
    expect(outcome.result.ok).toBe(true);
    expect(calls[1]?.url).toBe(`/api/commands/${operation}`);
    expect(bodyOf(calls[1]).payload).toEqual(payload);
  });

  it("exposes the replay flag only when the server says so", async () => {
    const { fetch } = fakeFetch([
      session(),
      json(okBody(makeCreateData())),
      json(okBody(makeCreateData()), 200, { "x-idempotent-replay": "true" }),
    ]);
    const api = createProjectsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const first = await api.createProject({ name: "A", workspacePath: "/w" });
    expect(first.result.ok && first.result.replayed).toBeFalsy();
    const again = await api.createProject({ name: "A", workspacePath: "/w" }, first);
    expect(again.result.ok && again.result.replayed).toBe(true);
    expect(again.commandId).toBe(first.commandId);
  });

  it("retries ONCE with the SAME commandId after a network failure", async () => {
    const { fetch, calls } = fakeFetch([session(), new TypeError("down"), json(okBody(makeCreateData()))]);
    const api = createProjectsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.createProject({ name: "A", workspacePath: "/w" });
    expect(outcome.result.ok).toBe(true);
    expect(calls).toHaveLength(3);
    expect(bodyOf(calls[2])).toEqual(bodyOf(calls[1]));
  });

  it("gives up after the single retry with an unknown (network) outcome", async () => {
    const { fetch, calls } = fakeFetch([session(), new TypeError("down"), new TypeError("down")]);
    const api = createProjectsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.createProject({ name: "A", workspacePath: "/w" });
    expect(outcome.result).toMatchObject({ ok: false, error: { kind: "network" } });
    expect(calls).toHaveLength(3);
  });

  it.each([
    [400, "VALIDATION_FAILED"],
    [409, "PROJECT_CONFLICT"],
    [422, "PROJECT_ARCHIVED"],
  ])("does not auto-retry a definite %i answer and keeps the stable code", async (status, code) => {
    const { fetch, calls } = fakeFetch([session(), errBody(code, status)]);
    const api = createProjectsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.archiveProject({ projectId: PROJECT_ID });
    expect(outcome.result).toMatchObject({ ok: false, error: { code } });
    expect(calls).toHaveLength(2);
  });

  it("treats an expired attempt as a network failure and retries once", async () => {
    let attempts = 0;
    const impl: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : "";
      if (url === "/api/session") return Promise.resolve(session());
      attempts += 1;
      if (attempts === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("timed out", "TimeoutError"));
          });
        });
      }
      return Promise.resolve(json(okBody(makeCreateData())));
    };
    const api = createProjectsApi(createApiClient({ fetch: impl }), { randomUUID: sequentialIds(), timeoutMs: 20 });
    expect((await api.createProject({ name: "A", workspacePath: "/w" })).result.ok).toBe(true);
    expect(attempts).toBe(2);
  });
});
