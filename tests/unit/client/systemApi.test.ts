import { describe, expect, it } from "vitest";
import { createApiClient } from "../../../src/client/api/client.js";
import { createSystemApi } from "../../../src/client/api/systemApi.js";
import { describePing, REPLAY_TEXT } from "../../../src/client/features/diagnostics/pingMessages.js";

const PING_ID = "3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f607";
const EVENT_ID = "abcdef12-5d6e-4f70-8a91-b2c3d4e5f608";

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
const pingOk = (headers: Record<string, string> = {}) =>
  json(
    { ok: true, data: { pingId: PING_ID, eventId: EVENT_ID, seq: 7 }, evidence: [] },
    200,
    headers,
  );

function sequentialIds(): () => string {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
}

function bodyOf(call: Call | undefined): { commandId: string; correlationId: string; payload: unknown } {
  return JSON.parse(call?.init.body as string) as { commandId: string; correlationId: string; payload: unknown };
}

describe("pingSystem", () => {
  it("posts an ApiRequest with fresh commandId/correlationId to the allow-listed operation", async () => {
    const { fetch, calls } = fakeFetch([session(), pingOk()]);
    const api = createSystemApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.pingSystem("hi");
    expect(outcome.commandId).toBe("00000000-0000-4000-8000-000000000001");
    expect(outcome.correlationId).toBe("00000000-0000-4000-8000-000000000002");
    expect(outcome.result).toMatchObject({ ok: true, data: { seq: 7 } });
    expect(calls[1]?.url).toBe("/api/commands/system.ping");
    expect(calls[1]?.init.method).toBe("POST");
    expect(bodyOf(calls[1])).toEqual({
      commandId: outcome.commandId,
      correlationId: outcome.correlationId,
      payload: { note: "hi" },
    });
  });

  it("sends an empty payload when there is no note", async () => {
    const { fetch, calls } = fakeFetch([session(), pingOk()]);
    await createSystemApi(createApiClient({ fetch }), { randomUUID: sequentialIds() }).pingSystem();
    expect(bodyOf(calls[1]).payload).toEqual({});
  });

  it("exposes the replay flag only when the server says so", async () => {
    const { fetch } = fakeFetch([session(), pingOk(), pingOk({ "x-idempotent-replay": "true" })]);
    const api = createSystemApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const first = await api.pingSystem();
    expect(first.result.ok && first.result.replayed).toBeFalsy();
    const again = await api.pingSystem(undefined, first);
    expect(again.result.ok && again.result.replayed).toBe(true);
    expect(again.commandId).toBe(first.commandId);
  });

  it("retries ONCE with the SAME commandId after a network failure", async () => {
    const { fetch, calls } = fakeFetch([session(), new TypeError("fetch failed"), pingOk()]);
    const api = createSystemApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.pingSystem("x");
    expect(outcome.result.ok).toBe(true);
    expect(calls).toHaveLength(3);
    expect(bodyOf(calls[2])).toEqual(bodyOf(calls[1]));
  });

  it("gives up after the single retry and reports an unknown (network) outcome", async () => {
    const { fetch, calls } = fakeFetch([session(), new TypeError("down"), new TypeError("down")]);
    const api = createSystemApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.pingSystem();
    expect(outcome.result).toMatchObject({ ok: false, error: { kind: "network" } });
    expect(calls).toHaveLength(3);
    expect(outcome.commandId).toBe(bodyOf(calls[1]).commandId);
  });

  it("treats an expired attempt (timeout) as a network failure and retries once", async () => {
    let attempts = 0;
    const calls: Call[] = [];
    const impl: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : "non-string-input";
      calls.push({ url, init: init ?? {} });
      if (url === "/api/session") return Promise.resolve(session());
      attempts += 1;
      if (attempts === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => { reject(new DOMException("timed out", "TimeoutError")); });
        });
      }
      return Promise.resolve(pingOk());
    };
    const api = createSystemApi(createApiClient({ fetch: impl }), { randomUUID: sequentialIds(), timeoutMs: 20 });
    const outcome = await api.pingSystem();
    expect(outcome.result.ok).toBe(true);
    expect(attempts).toBe(2);
    expect(bodyOf(calls[2])).toEqual(bodyOf(calls[1]));
  });

  it.each([
    [400, "VALIDATION_FAILED"],
    [500, "INTERNAL_ERROR"],
    [409, "COMMAND_ID_REUSED"],
  ])("does not auto-retry a definite %i answer", async (status, code) => {
    const failure = json(
      {
        ok: false,
        error: { code, message: "m", source: "http", retryable: false, correlationId: PING_ID },
      },
      status,
    );
    const { fetch, calls } = fakeFetch([session(), failure]);
    const api = createSystemApi(createApiClient({ fetch }), { randomUUID: sequentialIds() });
    const outcome = await api.pingSystem();
    expect(outcome.result).toMatchObject({ ok: false, error: { code } });
    expect(calls).toHaveLength(2);
  });
});

describe("describePing", () => {
  const ids = { commandId: PING_ID, correlationId: PING_ID };
  const data = { pingId: PING_ID, eventId: EVENT_ID, seq: 7 };

  it("shows the sequence number and the first 8 chars of the event id", () => {
    expect(describePing({ ...ids, result: { ok: true, data, evidence: [] } })).toEqual({
      tone: "ok",
      text: "Đã ghi sự kiện #7, mã abcdef12",
    });
  });

  it("states that a replay wrote no new event", () => {
    const message = describePing({ ...ids, result: { ok: true, data, evidence: [], replayed: true } });
    expect(message.tone).toBe("ok");
    expect(message.text).toContain(REPLAY_TEXT);
  });

  it("shows a clear error with the server code and the unknown-outcome hint for network failures", () => {
    const rejected = describePing({
      ...ids,
      result: { ok: false, error: { kind: "api_error", code: "VALIDATION_FAILED", message: "Backend từ chối yêu cầu.", retryable: false } },
    });
    expect(rejected.tone).toBe("error");
    expect(rejected.text).toContain("VALIDATION_FAILED");
    const network = describePing({
      ...ids,
      result: { ok: false, error: { kind: "network", message: "Không kết nối được tới backend.", retryable: true } },
    });
    expect(network.text).toContain("gửi lại cùng mã lệnh");
  });
});
