import { describe, expect, it } from "vitest";
import { RUNTIME_ERROR_CODES } from "../../../src/shared/contracts/index.js";
import { createApiClient } from "../../../src/client/api/client.js";
import { createRuntimeApi, localize } from "../../../src/client/features/runtime/runtimeApi.js";
import { RUNTIME_ERROR_MESSAGES } from "../../../src/client/features/runtime/runtimeView.js";
import { makeReport, makeRuntime, OTHER_RUNTIME_ID, RUNTIME_ID } from "./runtimeTestKit.js";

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
const session = () => okEnvelope({ csrfToken: "csrf-1", expiresAt: "2030-01-01T00:00:00.000Z" });
const errEnvelope = (code: string, status: number, message = "RAW SERVER TEXT with path /home/x/claude") =>
  json(
    { ok: false, error: { code, message, source: "runtime.manager", retryable: false, correlationId: "00000000-0000-4000-8000-0000000000aa" } },
    status,
  );

function sequentialIds(): () => string {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
}

function bodyOf(call: Call | undefined): { commandId: string; correlationId: string; payload: unknown } {
  return JSON.parse(call?.init.body as string) as { commandId: string; correlationId: string; payload: unknown };
}

describe("loadRuntimes", () => {
  it("reads the list and one capability report per runtime", async () => {
    const second = makeRuntime({ runtimeId: OTHER_RUNTIME_ID, kind: "gemini-cli", name: "Gemini CLI" });
    const { fetch, calls } = fakeFetch((url) => {
      if (url === "/api/runtimes") return okEnvelope({ runtimes: [makeRuntime(), second] });
      if (url === `/api/runtimes/${RUNTIME_ID}/capabilities`) {
        return okEnvelope(makeReport({ start: "supported", output: "unknown", stop: "unknown" }));
      }
      if (url === `/api/runtimes/${OTHER_RUNTIME_ID}/capabilities`) {
        return okEnvelope(makeReport(undefined, { runtimeId: OTHER_RUNTIME_ID }));
      }
      return new Error(`unexpected ${url}`);
    });
    const result = await createRuntimeApi(createApiClient({ fetch })).loadRuntimes();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.map((entry) => entry.runtime.kind)).toEqual(["claude-code", "gemini-cli"]);
    expect(result.data[0]?.capabilities).toMatchObject({ status: "ready", report: { capabilities: { start: "supported" } } });
    expect(result.data[1]?.capabilities).toMatchObject({
      status: "ready",
      report: { capabilities: { start: "unknown", output: "unknown", stop: "unknown" } },
    });
    expect(calls.every((call) => call.init.method === "GET")).toBe(true);
    expect(calls.map((call) => call.url).sort()).toEqual(
      ["/api/runtimes", `/api/runtimes/${OTHER_RUNTIME_ID}/capabilities`, `/api/runtimes/${RUNTIME_ID}/capabilities`].sort(),
    );
  });

  it("keeps a runtime whose capability report failed, as an error and not as supported", async () => {
    const { fetch } = fakeFetch((url) =>
      url === "/api/runtimes"
        ? okEnvelope({ runtimes: [makeRuntime()] })
        : errEnvelope(RUNTIME_ERROR_CODES.notFound, 404),
    );
    const result = await createRuntimeApi(createApiClient({ fetch })).loadRuntimes();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const load = result.data[0]?.capabilities;
    expect(load?.status).toBe("error");
    if (load?.status === "error") expect(load.error.message).toBe(RUNTIME_ERROR_MESSAGES[RUNTIME_ERROR_CODES.notFound]);
  });

  it("fails as a whole when the list itself is refused, keeping the error kind", async () => {
    const { fetch } = fakeFetch(() => errEnvelope("SESSION_REQUIRED", 401));
    const result = await createRuntimeApi(createApiClient({ fetch })).loadRuntimes();
    expect(result).toMatchObject({ ok: false, error: { kind: "session_required" } });
  });

  it("rejects a malformed list as an invalid response", async () => {
    const { fetch } = fakeFetch(() => okEnvelope({ runtimes: [{ runtimeId: "not-a-uuid" }] }));
    const result = await createRuntimeApi(createApiClient({ fetch })).loadRuntimes();
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
  });
});

describe("commands", () => {
  it("posts runtime.discover with the given ids and an empty payload", async () => {
    const { fetch, calls } = fakeFetch((url) => (url === "/api/session" ? session() : okEnvelope({ runtimes: [makeRuntime()] })));
    const api = createRuntimeApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.discover({ commandId: "00000000-0000-4000-8000-0000000000c1", correlationId: "00000000-0000-4000-8000-0000000000c2" });
    expect(outcome.commandId).toBe("00000000-0000-4000-8000-0000000000c1");
    expect(outcome.result.ok).toBe(true);
    expect(calls[1]?.url).toBe("/api/commands/runtime.discover");
    expect(calls[1]?.init.method).toBe("POST");
    expect(bodyOf(calls[1])).toEqual({
      commandId: "00000000-0000-4000-8000-0000000000c1",
      correlationId: "00000000-0000-4000-8000-0000000000c2",
      payload: {},
    });
  });

  it("generates fresh ids when none are supplied and posts probe/register payloads exactly", async () => {
    const probe = { runtimeId: RUNTIME_ID, lifecycle: "unready", authenticationState: "valid", checkedAt: "2026-12-05T08:00:00.000Z", evidence: [] };
    const { fetch, calls } = fakeFetch((url) => {
      if (url === "/api/session") return session();
      return url.endsWith("runtime.probe") ? okEnvelope(probe) : okEnvelope(makeRuntime({ lifecycle: "registered", source: "manual" }));
    });
    const api = createRuntimeApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const probed = await api.probe(RUNTIME_ID);
    expect(probed.commandId).toBe("00000000-0000-4000-8000-000000000001");
    expect(probed.correlationId).toBe("00000000-0000-4000-8000-000000000002");
    expect(bodyOf(calls[1]).payload).toEqual({ runtimeId: RUNTIME_ID });
    const registered = await api.register({ kind: "gemini-cli", executablePath: "/opt/gemini" });
    expect(registered.result.ok).toBe(true);
    expect(calls[2]?.url).toBe("/api/commands/runtime.register");
    expect(bodyOf(calls[2]).payload).toEqual({ kind: "gemini-cli", executablePath: "/opt/gemini" });
  });

  it("replaces server text by the fixed Vietnamese message and never shows the raw text or path", async () => {
    const { fetch } = fakeFetch((url) => (url === "/api/session" ? session() : errEnvelope(RUNTIME_ERROR_CODES.pathNotAllowed, 400)));
    const outcome = await createRuntimeApi(createApiClient({ fetch })).register({ kind: "claude-code", executablePath: "/home/x/sh" });
    expect(outcome.result.ok).toBe(false);
    if (outcome.result.ok) return;
    expect(outcome.result.error.code).toBe(RUNTIME_ERROR_CODES.pathNotAllowed);
    expect(outcome.result.error.message).toBe(RUNTIME_ERROR_MESSAGES[RUNTIME_ERROR_CODES.pathNotAllowed]);
    expect(outcome.result.error.message).not.toContain("RAW");
    expect(outcome.result.error.message).not.toContain("/home");
  });

  it("does not retry a command by itself after a network failure", async () => {
    const { fetch, calls } = fakeFetch((url) => (url === "/api/session" ? session() : new TypeError("boom")));
    const outcome = await createRuntimeApi(createApiClient({ fetch })).probe(RUNTIME_ID);
    expect(outcome.result).toMatchObject({ ok: false, error: { kind: "network", retryable: true } });
    expect(calls.filter((call) => call.url.startsWith("/api/commands/"))).toHaveLength(1);
  });

  it("reports a refused write without a session as session_required", async () => {
    const { fetch } = fakeFetch(() => errEnvelope("SESSION_REQUIRED", 401));
    const outcome = await createRuntimeApi(createApiClient({ fetch })).discover();
    expect(outcome.result).toMatchObject({ ok: false, error: { kind: "session_required" } });
  });
});

describe("localize", () => {
  it("leaves unknown codes and successes untouched", () => {
    const ok = { ok: true as const, data: 1, evidence: [] };
    expect(localize(ok)).toBe(ok);
    const unknown = { ok: false as const, error: { kind: "api_error" as const, code: "NOPE", message: "m", retryable: false } };
    expect(localize(unknown)).toBe(unknown);
  });
});
