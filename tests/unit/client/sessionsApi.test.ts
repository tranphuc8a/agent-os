import { describe, expect, it } from "vitest";
import { SESSION_ERROR_CODES } from "../../../src/shared/contracts/index.js";
import { createApiClient } from "../../../src/client/api/client.js";
import { createCommandRunner } from "../../../src/client/features/runtime/commandRunner.js";
import { UNKNOWN_OUTCOME_TEXT } from "../../../src/client/features/runtime/runtimeView.js";
import {
  createSessionsApi,
  listQuery,
  localize,
  outputQuery,
} from "../../../src/client/features/session-terminal/sessionsApi.js";
import { continueKey, draftAfterSend, SESSION_ERROR_MESSAGES, stopKey } from "../../../src/client/features/session-terminal/sessionsView.js";
import { makeLines, makeSession, PROJECT_ID, RUNTIME_ID, SESSION_ID } from "./sessionsTestKit.js";

type Call = { url: string; init: RequestInit };

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Error): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : "non-string-input";
    calls.push({ url, init: init ?? {} });
    const reply = handler(url, init ?? {});
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  };
  return { fetch: impl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const okEnvelope = (data: unknown) => json({ ok: true, data, evidence: [] });
const csrf = () => okEnvelope({ csrfToken: "csrf-1", expiresAt: "2030-01-01T00:00:00.000Z" });
const errEnvelope = (code: string, status = 409, message = "RAW SERVER TEXT at /home/user/project/secret") =>
  json(
    { ok: false, error: { code, message, source: "session-terminal", retryable: false, correlationId: "00000000-0000-4000-8000-0000000000aa" } },
    status,
  );

function sequentialIds(): () => string {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
}

const bodyOf = (call: Call | undefined) =>
  JSON.parse(call?.init.body as string) as { commandId: string; correlationId: string; payload: Record<string, unknown> };

function setup(handler: (url: string, init: RequestInit) => Response | Error) {
  const { fetch, calls } = fakeFetch((url, init) => (url === "/api/session" ? csrf() : handler(url, init)));
  const api = createSessionsApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
  return { api, calls, commandCalls: () => calls.filter((call) => call.url.startsWith("/api/commands/")) };
}

describe("queries", () => {
  it("omits unset filters and always limits the list", () => {
    expect(listQuery({}, undefined)).toBe("limit=50");
    expect(listQuery({ lifecycle: "waiting", projectId: PROJECT_ID }, "12")).toBe(
      `lifecycle=waiting&projectId=${PROJECT_ID}&cursor=12&limit=50`,
    );
  });

  it("clamps output paging to what the backend accepts", () => {
    expect(outputQuery(0, 100)).toBe("after=0&limit=100");
    expect(outputQuery(-5, 9999)).toBe("after=0&limit=500");
    expect(outputQuery(7.9, 0)).toBe("after=7&limit=1");
  });
});

describe("reads", () => {
  it("reads the list, one session and an output page through typed schemas", async () => {
    const session = makeSession();
    const { api, calls } = setup((url) => {
      if (url.startsWith("/api/sessions?")) return okEnvelope({ sessions: [session], nextCursor: "3" });
      if (url === `/api/sessions/${SESSION_ID}`) return okEnvelope(session);
      if (url.startsWith(`/api/sessions/${SESSION_ID}/output?`)) return okEnvelope({ lines: makeLines(1, 2), nextCursor: "2" });
      return new Error("unexpected");
    });
    const list = await api.listSessions({ lifecycle: "running" });
    expect(list.ok && list.data.nextCursor).toBe("3");
    const one = await api.getSession(SESSION_ID);
    expect(one.ok && one.data.sessionId).toBe(SESSION_ID);
    const page = await api.readOutput(SESSION_ID, 0, 2);
    expect(page.ok && page.data.lines).toHaveLength(2);
    expect(calls.map((call) => call.url)).toEqual([
      "/api/sessions?lifecycle=running&limit=50",
      `/api/sessions/${SESSION_ID}`,
      `/api/sessions/${SESSION_ID}/output?after=0&limit=2`,
    ]);
  });

  it("only lists runtimes through the runtime list endpoint (capabilities are the backend's business)", async () => {
    const { api, calls } = setup(() => okEnvelope({ runtimes: [] }));
    const result = await api.listRuntimes();
    expect(result).toMatchObject({ ok: true, data: [] });
    expect(calls.map((call) => call.url)).toEqual(["/api/runtimes"]);
  });

  it("replaces a known error code's message by fixed Vietnamese text and never shows server text", async () => {
    const { api } = setup(() => errEnvelope(SESSION_ERROR_CODES.notFound, 404));
    const result = await api.getSession(SESSION_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe(SESSION_ERROR_MESSAGES[SESSION_ERROR_CODES.notFound]);
    expect(JSON.stringify(result)).not.toContain("/home/user");
  });

  it("keeps an unknown code on the generic fixed kind message", async () => {
    const { api } = setup(() => errEnvelope("SOMETHING_NEW", 400));
    const result = await api.getSession(SESSION_ID);
    expect(result.ok === false && result.error.message).toBe("Backend từ chối yêu cầu.");
  });

  it("localize leaves successes untouched", () => {
    const ok = { ok: true as const, data: 1, evidence: [] };
    expect(localize(ok)).toBe(ok);
  });
});

describe("commands", () => {
  it("posts the named operations with the csrf token, ids and strict payloads", async () => {
    const { api, commandCalls } = setup(() => okEnvelope(makeSession()));
    await api.startSession({ runtimeId: RUNTIME_ID, projectId: PROJECT_ID, initialPrompt: "Chào" });
    await api.continueSession(SESSION_ID, "tiếp");
    await api.stopSession(SESSION_ID);
    await api.renameSession(SESSION_ID, "Tên");
    await api.archiveSession(SESSION_ID);
    const calls = commandCalls();
    expect(calls.map((call) => call.url)).toEqual([
      "/api/commands/session.start",
      "/api/commands/session.continue",
      "/api/commands/session.stop",
      "/api/commands/session.rename",
      "/api/commands/session.archive",
    ]);
    expect(bodyOf(calls[0]).payload).toEqual({ runtimeId: RUNTIME_ID, projectId: PROJECT_ID, initialPrompt: "Chào" });
    expect(bodyOf(calls[1]).payload).toEqual({ sessionId: SESSION_ID, message: "tiếp" });
    expect(bodyOf(calls[2]).payload).toEqual({ sessionId: SESSION_ID });
    expect(bodyOf(calls[3]).payload).toEqual({ sessionId: SESSION_ID, name: "Tên" });
    expect(calls.every((call) => (call.init.headers as Record<string, string>)["x-csrf-token"] === "csrf-1")).toBe(true);
  });

  it("returns the ids that were used so a lost reply can be re-sent with the SAME commandId", async () => {
    let attempt = 0;
    const { api, commandCalls } = setup(() => {
      attempt += 1;
      return attempt === 1 ? new Error("network down") : okEnvelope(makeSession({ lifecycle: "stopped" }));
    });
    const runner = createCommandRunner();
    const spec = {
      key: stopKey(SESSION_ID),
      progress: "Đang dừng…",
      call: (ids: { commandId: string; correlationId: string }) => api.stopSession(SESSION_ID, ids),
      success: () => "ok",
      failure: "Không thể dừng phiên",
    };
    const first = await runner.run(spec);
    expect(first?.ok).toBe(false);
    expect(runner.getSnapshot().announcement?.text).toContain(UNKNOWN_OUTCOME_TEXT);
    const second = await runner.run(spec);
    expect(second?.ok).toBe(true);
    const [a, b] = commandCalls();
    expect(bodyOf(a).commandId).toBe(bodyOf(b).commandId);
    expect(bodyOf(a).correlationId).toBe(bodyOf(b).correlationId);
  });
});

describe("sending logic with the command runner", () => {
  it("does not send twice while the same message is in flight (double click / double Ctrl+Enter)", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = 0;
    const { api } = setup(() => okEnvelope(makeSession({ lifecycle: "waiting" })));
    const runner = createCommandRunner();
    const run = () =>
      runner.run({
        key: continueKey(SESSION_ID, "xin chào"),
        progress: "Đang gửi…",
        call: async (ids) => {
          sent += 1;
          await gate;
          return api.continueSession(SESSION_ID, "xin chào", ids);
        },
        success: () => "Đã gửi",
        failure: "Không thể gửi tin nhắn",
      });
    const first = run();
    await Promise.resolve();
    const second = await run();
    expect(second).toBeUndefined();
    release();
    await first;
    expect(sent).toBe(1);
  });

  it("keeps the draft when the send fails and clears it only on success", async () => {
    const { api } = setup(() => errEnvelope(SESSION_ERROR_CODES.resumeUnavailable));
    const runner = createCommandRunner();
    const result = await runner.run({
      key: continueKey(SESSION_ID, "nội dung dài"),
      progress: "Đang gửi…",
      call: (ids) => api.continueSession(SESSION_ID, "nội dung dài", ids),
      success: () => "Đã gửi",
      failure: "Không thể gửi tin nhắn",
    });
    expect(result?.ok).toBe(false);
    expect(draftAfterSend("nội dung dài", result?.ok === true)).toBe("nội dung dài");
    expect(runner.getSnapshot().announcement).toMatchObject({
      tone: "error",
      text: `Không thể gửi tin nhắn: ${SESSION_ERROR_MESSAGES[SESSION_ERROR_CODES.resumeUnavailable] ?? ""}`,
    });
  });

  it("announces a stop failure with the kept state and never as success", async () => {
    for (const code of [SESSION_ERROR_CODES.stopFailed, SESSION_ERROR_CODES.stopUnknown]) {
      const { api } = setup(() => errEnvelope(code));
      const runner = createCommandRunner();
      const result = await runner.run({
        key: stopKey(SESSION_ID),
        progress: "Đang dừng…",
        call: (ids) => api.stopSession(SESSION_ID, ids),
        success: () => "Phiên đã dừng",
        failure: "Không thể dừng phiên",
      });
      expect(result?.ok).toBe(false);
      const announcement = runner.getSnapshot().announcement;
      expect(announcement?.tone).toBe("error");
      expect(announcement?.text).toContain("giữ nguyên");
      expect(announcement?.text).not.toContain("Phiên đã dừng");
    }
  });
});
