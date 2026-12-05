import { describe, expect, it } from "vitest";
import { createApiClient } from "../../../src/client/api/client.js";
import { createEventsApi } from "../../../src/client/features/events/eventsApi.js";
import { makeEvent } from "./eventsTestKit.js";

const UUID = "7d444840-9dc0-41b7-8c2a-3a5b1f6c2f10";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function envelope(code: string) {
  return { ok: false, error: { code, message: "x", source: "t", retryable: false, correlationId: UUID } };
}

function apiWith(handler: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  const fetchFake: typeof fetch = (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    return Promise.resolve(handler(url));
  };
  return { api: createEventsApi(createApiClient({ fetch: fetchFake })), urls };
}

describe("eventsApi", () => {
  it("requests a page with after and limit and validates it", async () => {
    const { api, urls } = apiWith(() =>
      json(200, { ok: true, data: { events: [makeEvent(3)], latestSeq: 3 }, evidence: [] }),
    );
    const page = await api.fetchPage(2, 200);
    expect(urls).toEqual(["/api/events?after=2&limit=200"]);
    expect(page).toMatchObject({ ok: true, latestSeq: 3 });
    expect(page.ok && page.events[0]?.seq).toBe(3);
  });

  it("flags 401 as unauthorized and other failures as plain errors", async () => {
    const unauthorized = apiWith(() => json(401, envelope("SESSION_REQUIRED")));
    expect(await unauthorized.api.fetchPage(0, 1)).toEqual({ ok: false, unauthorized: true });
    const broken = apiWith(() => json(500, envelope("INTERNAL_ERROR")));
    expect(await broken.api.fetchPage(0, 1)).toEqual({ ok: false, unauthorized: false });
  });

  it("treats a malformed page as a non-auth failure", async () => {
    const { api } = apiWith(() => json(200, { ok: true, data: { events: [{ seq: 1 }], latestSeq: 1 }, evidence: [] }));
    expect(await api.fetchPage(0, 1)).toEqual({ ok: false, unauthorized: false });
  });

  it("checks the session: valid, expired, unreachable", async () => {
    const valid = apiWith(() =>
      json(200, { ok: true, data: { csrfToken: "t", expiresAt: "2026-12-05T10:00:00.000Z" }, evidence: [] }),
    );
    expect(await valid.api.checkSession()).toBe("valid");
    expect(valid.urls).toEqual(["/api/session"]);
    const expired = apiWith(() => json(401, envelope("SESSION_REQUIRED")));
    expect(await expired.api.checkSession()).toBe("expired");
    const down = apiWith(() => {
      throw new TypeError("network");
    });
    expect(await down.api.checkSession()).toBe("unreachable");
  });
});
