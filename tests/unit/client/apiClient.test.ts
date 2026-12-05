import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApiClient, MESSAGES } from "../../../src/client/api/client.js";

const UUID = "3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f607";
const dataSchema = z.object({ value: z.number() });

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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const okBody = (data: unknown) => ({ ok: true, data, evidence: [] });
const errBody = (code: string, status: number) =>
  json({ ok: false, error: { code, message: "server text", source: "http", retryable: false, correlationId: UUID } }, status);
const session = (csrf = "csrf-1") =>
  json(okBody({ csrfToken: csrf, expiresAt: "2030-01-01T00:00:00.000Z" }));

function header(call: Call | undefined, name: string): string | undefined {
  return (call?.init.headers as Record<string, string> | undefined)?.[name];
}

describe("api client", () => {
  it("GET parses ApiResult, uses same-origin credentials and sends no CSRF header", async () => {
    const { fetch, calls } = fakeFetch([json(okBody({ value: 1 }))]);
    const result = await createApiClient({ fetch }).get("/api/x", dataSchema);
    expect(result).toEqual({ ok: true, data: { value: 1 }, evidence: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.credentials).toBe("same-origin");
    expect(header(calls[0], "x-csrf-token")).toBeUndefined();
  });

  it("loads the CSRF token lazily once and attaches it to writes", async () => {
    const { fetch, calls } = fakeFetch([session("tok"), json(okBody({ value: 2 })), json(okBody({ value: 3 }))]);
    const client = createApiClient({ fetch });
    expect(calls).toHaveLength(0);
    const first = await client.send("POST", "/api/w", dataSchema, { body: { a: 1 } });
    const second = await client.send("DELETE", "/api/w", dataSchema);
    expect(first.ok && second.ok).toBe(true);
    expect(calls.map((c) => `${c.init.method ?? ""} ${c.url}`)).toEqual([
      "GET /api/session",
      "POST /api/w",
      "DELETE /api/w",
    ]);
    expect(header(calls[1], "x-csrf-token")).toBe("tok");
    expect(header(calls[2], "x-csrf-token")).toBe("tok");
    expect(calls[1]?.init.body).toBe('{"a":1}');
  });

  it("maps a missing session to the Vietnamese restart hint and does not retry", async () => {
    const { fetch, calls } = fakeFetch([errBody("SESSION_REQUIRED", 401)]);
    const result = await createApiClient({ fetch }).send("POST", "/api/w", dataSchema);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: "session_required",
        code: "SESSION_REQUIRED",
        message: "Phiên làm việc hết hạn, hãy mở lại ứng dụng bằng start.sh/start.bat",
        retryable: false,
        correlationId: UUID,
      },
    });
    expect(calls).toHaveLength(1);
  });

  it("drops the cached token after a CSRF rejection and reloads it on the next write", async () => {
    const { fetch, calls } = fakeFetch([
      session("old"),
      errBody("CSRF_REQUIRED", 403),
      session("new"),
      json(okBody({ value: 1 })),
    ]);
    const client = createApiClient({ fetch });
    const rejected = await client.send("POST", "/api/w", dataSchema);
    expect(rejected).toMatchObject({ ok: false, error: { kind: "csrf", message: MESSAGES.csrf } });
    const retried = await client.send("POST", "/api/w", dataSchema);
    expect(retried.ok).toBe(true);
    expect(header(calls[3], "x-csrf-token")).toBe("new");
  });

  it.each([
    ["ORIGIN_NOT_ALLOWED", 403, "forbidden"],
    ["HOST_NOT_ALLOWED", 403, "forbidden"],
    ["NOT_FOUND", 404, "not_found"],
    ["INTERNAL_ERROR", 500, "server"],
    ["SOMETHING_ELSE", 409, "api_error"],
  ] as const)("maps %s (%i) to %s without leaking server text", async (code, status, kind) => {
    const { fetch } = fakeFetch([errBody(code, status)]);
    const result = await createApiClient({ fetch }).get("/api/x", dataSchema);
    expect(result).toMatchObject({ ok: false, error: { kind, message: MESSAGES[kind] } });
    expect(JSON.stringify(result)).not.toContain("server text");
  });

  it("reports network failures as retryable and malformed bodies as invalid_response", async () => {
    const net = await createApiClient({ fetch: fakeFetch([new TypeError("boom")]).fetch }).get("/api/x", dataSchema);
    expect(net).toMatchObject({ ok: false, error: { kind: "network", retryable: true } });
    const notJson = await createApiClient({ fetch: fakeFetch([new Response("<html>", { status: 200 })]).fetch }).get("/api/x", dataSchema);
    expect(notJson).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
    const wrongShape = await createApiClient({ fetch: fakeFetch([json(okBody({ value: "nope" }))]).fetch }).get("/api/x", dataSchema);
    expect(wrongShape).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
    const nonJson401 = await createApiClient({ fetch: fakeFetch([new Response("nope", { status: 401 })]).fetch }).get("/api/x", dataSchema);
    expect(nonJson401).toMatchObject({ ok: false, error: { kind: "session_required" } });
  });

  it("does not treat an ok envelope on an HTTP error status as success", async () => {
    const { fetch } = fakeFetch([json(okBody({ value: 1 }), 500)]);
    const result = await createApiClient({ fetch }).get("/api/x", dataSchema);
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_response" } });
  });

  it("surfaces a failure to obtain the session token instead of sending the write", async () => {
    const { fetch, calls } = fakeFetch([errBody("SESSION_REQUIRED", 401)]);
    const result = await createApiClient({ fetch }).send("PUT", "/api/w", dataSchema);
    expect(result).toMatchObject({ ok: false, error: { kind: "session_required" } });
    expect(calls).toHaveLength(1);
  });
});
