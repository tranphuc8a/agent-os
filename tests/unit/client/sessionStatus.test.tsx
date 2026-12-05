import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createApiClient } from "../../../src/client/api/client.js";
import { SessionBadge, SessionBanner } from "../../../src/client/features/session/SessionStatus.js";
import {
  checkSession,
  describeSession,
  MISSING_SESSION_TEXT,
} from "../../../src/client/features/session/sessionState.js";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const envelope = (code: string) => ({
  ok: false,
  error: { code, message: "x", retryable: false, correlationId: "c-1" },
});

describe("checkSession", () => {
  it("is active when /api/session answers ok", async () => {
    const client = createApiClient({
      fetch: () => Promise.resolve(json(200, { ok: true, data: { csrfToken: "t", expiresAt: "2030-01-01T00:00:00.000Z" }, evidence: [] })),
    });
    expect(await checkSession(client)).toEqual({ kind: "active" });
  });

  it("is missing on 401 SESSION_REQUIRED", async () => {
    const client = createApiClient({ fetch: () => Promise.resolve(json(401, envelope("SESSION_REQUIRED"))) });
    expect(await checkSession(client)).toEqual({ kind: "missing" });
  });

  it("is unknown (not missing) when the backend cannot be reached", async () => {
    const client = createApiClient({ fetch: () => Promise.reject(new TypeError("offline")) });
    expect(await checkSession(client)).toEqual({ kind: "unknown" });
  });

  it("is unknown on a server error", async () => {
    const client = createApiClient({ fetch: () => Promise.resolve(json(500, envelope("INTERNAL_ERROR"))) });
    expect(await checkSession(client)).toEqual({ kind: "unknown" });
  });
});

describe("session views", () => {
  it("labels every state with text, not colour alone", () => {
    expect(describeSession({ kind: "active" }).label).toBe("Hợp lệ");
    expect(describeSession({ kind: "missing" }).label).toBe("Chưa có phiên");
    expect(describeSession({ kind: "checking" }).label).toBe("Đang kiểm tra");
    expect(describeSession({ kind: "unknown" }).label).toBe("Không xác định");
  });

  it("renders the badge text", () => {
    expect(renderToString(<SessionBadge state={{ kind: "missing" }} />)).toContain("Chưa có phiên");
  });

  it("shows the banner only when the session is missing", () => {
    expect(renderToString(<SessionBanner state={{ kind: "active" }} />)).toBe("");
    expect(renderToString(<SessionBanner state={{ kind: "unknown" }} />)).toBe("");
    const html = renderToString(<SessionBanner state={{ kind: "missing" }} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("AGENT_OS_NO_BROWSER=1");
    expect(MISSING_SESSION_TEXT).toContain("--no-browser");
  });
});
