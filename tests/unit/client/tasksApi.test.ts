import { describe, expect, it } from "vitest";
import { TASK_ERROR_CODES } from "../../../src/shared/contracts/index.js";
import { createApiClient } from "../../../src/client/api/client.js";
import {
  ACCEPTANCE_EXPLANATION,
  createTasksApi,
  listQuery,
  TASK_ERROR_MESSAGES,
} from "../../../src/client/features/tasks/tasksApi.js";
import { makeAgent } from "./agentsTestKit.js";
import {
  claim,
  CRITERION_ID,
  makeDependency,
  makeDetail,
  makeList,
  makeTask,
  PROJECT_ID,
  TASK_A,
  TASK_B,
} from "./tasksTestKit.js";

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
      error: { code, message, source: "task-management", retryable: false, correlationId: "00000000-0000-4000-8000-0000000000aa" },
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

const build = (replies: Array<Response | Error>) => {
  const { fetch, calls } = fakeFetch(replies);
  return { api: createTasksApi(createApiClient({ fetch }), { randomUUID: sequentialIds() }), calls };
};

describe("reads always carry the projectId", () => {
  it("lists tasks of a project with filters in the query string", async () => {
    const { api, calls } = build([okEnvelope(makeList())]);
    const result = await api.listTasks(PROJECT_ID, { lifecycle: "blocked", q: " báo cáo ", limit: 50 });
    expect(result).toMatchObject({ ok: true, data: { tasks: [{ title: "Viết báo cáo" }] } });
    const url = new URL(calls[0]?.url ?? "", "http://x");
    expect(url.pathname).toBe("/api/tasks");
    expect(url.searchParams.get("projectId")).toBe(PROJECT_ID);
    expect(url.searchParams.get("lifecycle")).toBe("blocked");
    expect(url.searchParams.get("q")).toBe("báo cáo");
    expect(url.searchParams.get("limit")).toBe("50");
    expect(calls[0]?.init.method).toBe("GET");
  });

  it("omits empty filters and clamps the limit", () => {
    expect(listQuery(PROJECT_ID, {})).toBe(`projectId=${PROJECT_ID}`);
    expect(listQuery(PROJECT_ID, { q: "  ", limit: 5000 })).toBe(`projectId=${PROJECT_ID}&limit=1000`);
  });

  it("reads one task through its project", async () => {
    const { api, calls } = build([okEnvelope(makeDetail())]);
    const result = await api.getTask(PROJECT_ID, TASK_A);
    expect(result).toMatchObject({ ok: true, data: { task: { taskId: TASK_A } } });
    expect(calls[0]?.url).toBe(`/api/tasks/${TASK_A}?projectId=${PROJECT_ID}`);
  });

  it("rejects a response that does not match the schema", async () => {
    const { api } = build([okEnvelope({ tasks: "nope" })]);
    expect(await api.listTasks(PROJECT_ID)).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
  });

  it("lists agents including deleted ones", async () => {
    const gone = makeAgent({ agentId: "7b8f2c1e-3d4a-4e5f-8a9b-0c1d2e3f4a5b", name: "Gone", lifecycle: "deleted" });
    const { api, calls } = build([okEnvelope({ agents: [makeAgent()] }), okEnvelope({ agents: [gone] })]);
    const result = await api.listAgents();
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.map((agent) => agent.name)).toEqual(["Reviewer", "Gone"]);
    expect(calls.map((call) => call.url).sort()).toEqual(["/api/agents", "/api/agents?lifecycle=deleted"]);
  });

  it("a missing session on a read keeps the session_required kind", async () => {
    const { api } = build([errEnvelope("SESSION_REQUIRED", 401)]);
    expect(await api.listTasks(PROJECT_ID)).toMatchObject({ ok: false, error: { kind: "session_required" } });
  });

  it("PROJECT_NOT_FOUND on a read gets fixed text", async () => {
    const { api } = build([errEnvelope("PROJECT_NOT_FOUND", 404)]);
    const result = await api.listTasks(PROJECT_ID);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toBe(TASK_ERROR_MESSAGES["PROJECT_NOT_FOUND"]);
  });
});

describe("commands", () => {
  const payloads = {
    create: { projectId: PROJECT_ID, title: "T", priority: "low" } as const,
    update: { taskId: TASK_A, expectedUpdatedAt: "2026-12-05T08:00:00.000Z", title: "x" },
    status: { taskId: TASK_A, status: "waiting", expectedUpdatedAt: "2026-12-05T08:00:00.000Z" } as const,
  };

  it.each([
    ["createTask", "task.create", (api: ReturnType<typeof createTasksApi>) => api.createTask(payloads.create)],
    ["updateTask", "task.update", (api: ReturnType<typeof createTasksApi>) => api.updateTask(payloads.update)],
    ["setStatus", "task.setStatus", (api: ReturnType<typeof createTasksApi>) => api.setStatus(payloads.status)],
  ])("%s posts an ApiRequest with fresh UUIDs to %s and parses the detail", async (_name, operation, run) => {
    const { api, calls } = build([session(), okEnvelope(makeDetail())]);
    const outcome = await run(api);
    expect(outcome.result).toMatchObject({ ok: true, data: { task: { taskId: TASK_A } } });
    expect(calls[1]?.url).toBe(`/api/commands/${operation}`);
    expect(calls[1]?.init.method).toBe("POST");
    expect(bodyOf(calls[1])).toMatchObject({ commandId: outcome.commandId, correlationId: outcome.correlationId });
    expect(outcome.commandId).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("adds a dependency and surfaces activeTaskUnchanged", async () => {
    const data = { dependency: makeDependency(), successor: makeDetail(), activeTaskUnchanged: true };
    const { api, calls } = build([session(), okEnvelope(data)]);
    const outcome = await api.addDependency({ predecessorTaskId: TASK_B, successorTaskId: TASK_A });
    expect(outcome.result).toMatchObject({ ok: true, data: { activeTaskUnchanged: true } });
    expect(calls[1]?.url).toBe("/api/commands/task.addDependency");
    expect(bodyOf(calls[1]).payload).toEqual({ predecessorTaskId: TASK_B, successorTaskId: TASK_A });
  });

  it("adds evidence and returns how many items were downgraded", async () => {
    const data = { task: makeDetail(), acceptanceCriterionId: CRITERION_ID, downgraded: 1 };
    const { api, calls } = build([session(), okEnvelope(data)]);
    const outcome = await api.addEvidence({ taskId: TASK_A, acceptanceCriterionId: CRITERION_ID, evidence: [claim()] });
    expect(outcome.result).toMatchObject({ ok: true, data: { downgraded: 1 } });
    expect(calls[1]?.url).toBe("/api/commands/task.addAcceptanceEvidence");
  });

  it("retries once after a network failure with the SAME commandId", async () => {
    const { api, calls } = build([session(), new TypeError("down"), okEnvelope(makeDetail())]);
    const outcome = await api.setStatus(payloads.status);
    expect(outcome.result.ok).toBe(true);
    expect(calls).toHaveLength(3);
    expect(bodyOf(calls[1]).commandId).toBe(bodyOf(calls[2]).commandId);
  });

  it("does not retry a definite domain failure", async () => {
    const { api, calls } = build([session(), errEnvelope(TASK_ERROR_CODES.invalidTransition, 422)]);
    const outcome = await api.setStatus(payloads.status);
    expect(outcome.result.ok).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("reuses given ids to resend on purpose", async () => {
    const { api, calls } = build([session(), okEnvelope(makeDetail())]);
    const ids = { commandId: "00000000-0000-4000-8000-0000000000c1", correlationId: "00000000-0000-4000-8000-0000000000c2" };
    await api.setStatus(payloads.status, ids);
    expect(bodyOf(calls[1])).toMatchObject(ids);
  });

  it("rejects a task command reply that is not a task detail", async () => {
    const { api } = build([session(), okEnvelope(makeTask())]);
    const outcome = await api.createTask(payloads.create);
    expect(outcome.result).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
  });
});

describe("error messages", () => {
  const codes = Object.values(TASK_ERROR_CODES);

  it("has a fixed Vietnamese message for every MOD-04 error code", () => {
    for (const code of codes) expect(TASK_ERROR_MESSAGES[code], code).toMatch(/\S/);
  });

  it.each(codes)("%s never exposes the raw server message", async (code) => {
    const { api } = build([session(), errEnvelope(code, code === TASK_ERROR_CODES.notFound ? 404 : 422)]);
    const outcome = await api.setStatus({ taskId: TASK_A, status: "waiting" });
    if (outcome.result.ok) throw new Error("expected failure");
    expect(outcome.result.error.code).toBe(code);
    expect(outcome.result.error.message).toBe(TASK_ERROR_MESSAGES[code]);
    expect(outcome.result.error.message).not.toContain("RAW SERVER TEXT");
    expect(outcome.result.error.message).not.toContain("/home/x");
  });

  it("explains a refused completion as the MVP's deliberate rule", () => {
    for (const code of [TASK_ERROR_CODES.acceptanceMissing, TASK_ERROR_CODES.acceptanceUnavailable]) {
      const text = TASK_ERROR_MESSAGES[code] ?? "";
      expect(text).toContain("cần bằng chứng đã xác minh do hệ thống ghi nhận");
      expect(text).toContain("người dùng không tự đánh dấu được");
      expect(text).toContain("chủ ý");
    }
    expect(ACCEPTANCE_EXPLANATION).toContain("không phải lỗi");
  });

  it("gives the dependency codes fixed, distinct texts", () => {
    const texts = [
      TASK_ERROR_CODES.dependencyCycle,
      TASK_ERROR_CODES.dependencySelf,
      TASK_ERROR_CODES.dependencyCrossProject,
      TASK_ERROR_CODES.dependencyExists,
    ].map((code) => TASK_ERROR_MESSAGES[code]);
    expect(new Set(texts).size).toBe(4);
  });

  it("maps the generic command codes and leaves unknown codes on the client's own text", async () => {
    const validation = build([session(), errEnvelope("VALIDATION_FAILED", 400)]);
    const first = await validation.api.createTask({ projectId: PROJECT_ID, title: "T", priority: "low" });
    if (first.result.ok) throw new Error("expected failure");
    expect(first.result.error.message).toBe(TASK_ERROR_MESSAGES["VALIDATION_FAILED"]);
    const other = build([session(), errEnvelope("SOMETHING_ELSE", 422)]);
    const second = await other.api.createTask({ projectId: PROJECT_ID, title: "T", priority: "low" });
    if (second.result.ok) throw new Error("expected failure");
    expect(second.result.error.message).toBe("Backend từ chối yêu cầu.");
  });
});
