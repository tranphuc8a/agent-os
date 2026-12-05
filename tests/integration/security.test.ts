import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiResultSchema,
  sessionInfoSchema,
  type ApiResult,
} from "../../src/shared/contracts/index.js";
import { buildApp, type AppOptions } from "../../src/server/http/app.js";

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "T0kenForTestsOnly_0123456789abcdefghijklmnop";
const H = 60 * 60 * 1000;
const sessionResult = apiResultSchema(sessionInfoSchema);

let app: FastifyInstance | undefined;
let now = 1_800_000_000_000;

beforeEach(() => {
  now = 1_800_000_000_000;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
  delete process.env["AGENT_OS_BOOTSTRAP_TOKEN"];
});

async function start(extra: Partial<AppOptions> = {}): Promise<FastifyInstance> {
  app = buildApp({
    port: PORT,
    bootstrapToken: TOKEN,
    clock: () => now,
    extraRoutes: (instance) => {
      // Test-only write routes: no real write API exists yet.
      for (const method of ["post", "put", "patch", "delete"] as const) {
        instance[method]("/api/test-write", () => ({ ok: true, data: { wrote: true }, evidence: [] }));
      }
    },
    ...extra,
  });
  await app.ready();
  return app;
}

function errorCode(body: string): string {
  const result = apiResultSchema(sessionInfoSchema).parse(JSON.parse(body));
  if (result.ok) throw new Error("expected an error envelope");
  return result.error.code;
}

type Auth = { cookie: string; sessionId: string; csrf: string };

async function bootstrap(instance: FastifyInstance, token = TOKEN): Promise<Auth> {
  const res = await instance.inject({
    method: "GET",
    url: `/?bootstrap=${token}`,
    headers: { host: HOST, accept: "text/html" },
  });
  expect(res.statusCode).toBe(302);
  const setCookie = String(res.headers["set-cookie"]);
  const sessionId = /^agent_os_session=([^;]+)/.exec(setCookie)?.[1] ?? "";
  const cookie = `agent_os_session=${sessionId}`;
  const info = await instance.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie } });
  const parsed = sessionResult.parse(info.json());
  if (!parsed.ok) throw new Error("session request failed");
  return { cookie, sessionId, csrf: parsed.data.csrfToken };
}

function write(
  instance: FastifyInstance,
  auth: Auth | null,
  extra: { csrf?: string | null; method?: "POST" | "PUT" | "PATCH" | "DELETE"; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { host: HOST, ...extra.headers };
  if (auth !== null) headers["cookie"] = auth.cookie;
  const csrf = extra.csrf === undefined ? auth?.csrf : extra.csrf;
  if (csrf !== null && csrf !== undefined) headers["x-csrf-token"] = csrf;
  return instance.inject({ method: extra.method ?? "POST", url: "/api/test-write", headers });
}

describe("bootstrap exchange", () => {
  it("swaps the token for a session cookie and redirects to / without the token", async () => {
    const instance = await start();
    const res = await instance.inject({ method: "GET", url: `/?bootstrap=${TOKEN}`, headers: { host: HOST } });
    expect(res.statusCode).toBe(302);
    expect(res.headers["location"]).toBe("/");
    expect(String(res.headers["location"])).not.toContain(TOKEN);
    expect(res.headers["cache-control"]).toBe("no-store");
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/^agent_os_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain(`Max-Age=${12 * 3600}`);
    expect(cookie).not.toContain("Secure");
    expect(cookie).not.toContain(TOKEN);
  });

  it("is single-use: a second use of the correct token fails", async () => {
    const instance = await start();
    await bootstrap(instance);
    const again = await instance.inject({
      method: "GET",
      url: `/?bootstrap=${TOKEN}`,
      headers: { host: HOST, accept: "application/json" },
    });
    expect(again.statusCode).toBe(401);
    expect(again.headers["set-cookie"]).toBeUndefined();
    expect(errorCode(again.body)).toBe("SESSION_REQUIRED");
  });

  it.each([
    ["wrong token", "/?bootstrap=wrong"],
    ["empty token", "/?bootstrap="],
    ["no value", "/?bootstrap"],
    ["token one char short", `/?bootstrap=${TOKEN.slice(0, -1)}`],
    ["token with a suffix", `/?bootstrap=${TOKEN}x`],
    ["very long token", `/?bootstrap=${"a".repeat(5000)}`],
    ["duplicated parameter", `/?bootstrap=wrong&bootstrap=${TOKEN}`],
  ])("rejects %s without a cookie and without burning the real token", async (_name, url) => {
    const instance = await start();
    const res = await instance.inject({ method: "GET", url, headers: { host: HOST, accept: "application/json" } });
    expect(res.statusCode).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(errorCode(res.body)).toBe("SESSION_REQUIRED");
    expect(res.body).not.toContain(TOKEN);
    // A wrong guess must not invalidate the legitimate token.
    await bootstrap(instance);
  });

  it("serves a CSP-safe static explanation to failed HTML navigations", async () => {
    const instance = await start();
    const res = await instance.inject({
      method: "GET",
      url: "/?bootstrap=wrong",
      headers: { host: HOST, accept: "text/html,application/xhtml+xml" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-type"]).toMatch(/text\/html/);
    expect(res.body).toContain("start.sh");
    expect(res.body).not.toMatch(/<script|<style|\sstyle=|\son\w+=/i);
    expect(res.body).not.toContain("wrong");
  });

  it("only acts on GET /: other paths and methods neither redeem nor consume the token", async () => {
    const instance = await start();
    const other = await instance.inject({ method: "GET", url: `/runs?bootstrap=${TOKEN}`, headers: { host: HOST } });
    expect(other.headers["set-cookie"]).toBeUndefined();
    const post = await instance.inject({ method: "POST", url: `/?bootstrap=${TOKEN}`, headers: { host: HOST } });
    expect(post.headers["set-cookie"]).toBeUndefined();
    await bootstrap(instance);
  });

  it("keeps the Host guard in front of the bootstrap", async () => {
    const instance = await start();
    const res = await instance.inject({
      method: "GET",
      url: `/?bootstrap=${TOKEN}`,
      headers: { host: "evil.example.com" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.headers["set-cookie"]).toBeUndefined();
    await bootstrap(instance);
  });
});

describe("bootstrap token source", () => {
  it("uses AGENT_OS_BOOTSTRAP_TOKEN from the environment (launcher) and prints nothing", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    process.env["AGENT_OS_BOOTSTRAP_TOKEN"] = TOKEN;
    app = buildApp({ port: PORT });
    await app.listen({ host: "127.0.0.1", port: 0 });
    expect(log).not.toHaveBeenCalled();
    await bootstrap(app);
  });

  it("generates a token and prints the launch URL exactly once when none is supplied", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    app = buildApp({ port: PORT });
    await app.listen({ host: "127.0.0.1", port: 0 });
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]?.[0]);
    const printed = new RegExp(`http://127\\.0\\.0\\.1:${PORT}/\\?bootstrap=([A-Za-z0-9_-]{43})`).exec(line)?.[1];
    expect(printed).toBeDefined();
    await bootstrap(app, printed);
  });

  it("ignores an environment token that is too short and generates its own", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    process.env["AGENT_OS_BOOTSTRAP_TOKEN"] = "short";
    app = buildApp({ port: PORT });
    await app.listen({ host: "127.0.0.1", port: 0 });
    expect(log).toHaveBeenCalledTimes(1);
    const res = await app.inject({ method: "GET", url: "/?bootstrap=short", headers: { host: HOST } });
    expect(res.statusCode).toBe(401);
  });
});

describe("session enforcement", () => {
  it("leaves GET /api/health public", async () => {
    const instance = await start();
    const res = await instance.inject({ method: "GET", url: "/api/health", headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
  });

  it.each([
    "/api/session",
    "/api/unknown",
    "/api",
    "/api/health/x",
    "/%61pi/session",
    "/%61pi/unknown",
  ])("requires a session for GET %s (401, not 404)", async (url) => {
    const instance = await start();
    const res = await instance.inject({ method: "GET", url, headers: { host: HOST, accept: "text/html" } });
    expect(res.statusCode).toBe(401);
    expect(errorCode(res.body)).toBe("SESSION_REQUIRED");
  });

  it("returns csrfToken and the absolute expiry from GET /api/session", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await instance.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie: auth.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const parsed = sessionResult.parse(res.json());
    expect(parsed.ok && parsed.data.expiresAt).toBe(new Date(now + 12 * H).toISOString());
    expect(auth.csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(auth.csrf).not.toBe(auth.sessionId);
  });

  it("still returns the JSON NOT_FOUND envelope for unknown API routes once authenticated", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await instance.inject({
      method: "GET",
      url: "/api/unknown",
      headers: { host: HOST, cookie: auth.cookie, accept: "text/html" },
    });
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.body)).toBe("NOT_FOUND");
  });

  it("rejects an unknown session cookie and clears it", async () => {
    const instance = await start();
    const res = await instance.inject({
      method: "GET",
      url: "/api/session",
      headers: { host: HOST, cookie: "agent_os_session=forged" },
    });
    expect(res.statusCode).toBe(401);
    expect(String(res.headers["set-cookie"])).toContain("Max-Age=0");
  });

  it("does not accept a session from a previous server run (no persistence)", async () => {
    const first = await start();
    const auth = await bootstrap(first);
    await first.close();
    const second = await start();
    const res = await second.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie: auth.cookie } });
    expect(res.statusCode).toBe(401);
  });

  it("serves the SPA shell and assets without a session but not the API", async () => {
    const sandbox = mkdtempSync(join(tmpdir(), "agent-os-sec-"));
    try {
      mkdirSync(join(sandbox, "assets"), { recursive: true });
      writeFileSync(join(sandbox, "index.html"), "<!doctype html><!--SHELL-->");
      writeFileSync(join(sandbox, "assets", "a.js"), "1");
      const instance = await start({ clientDir: sandbox });
      const html = { host: HOST, accept: "text/html" };
      expect((await instance.inject({ method: "GET", url: "/", headers: html })).body).toContain("SHELL");
      expect((await instance.inject({ method: "GET", url: "/runs/1", headers: html })).body).toContain("SHELL");
      expect((await instance.inject({ method: "GET", url: "/assets/a.js", headers: { host: HOST } })).statusCode).toBe(200);
      expect((await instance.inject({ method: "GET", url: "/api/session", headers: html })).statusCode).toBe(401);
      // The bootstrap redirect runs before static serving.
      const boot = await instance.inject({ method: "GET", url: `/?bootstrap=${TOKEN}`, headers: html });
      expect(boot.statusCode).toBe(302);
      expect(boot.body).not.toContain("SHELL");
      const failed = await instance.inject({ method: "GET", url: "/?bootstrap=nope", headers: html });
      expect(failed.statusCode).toBe(401);
      expect(failed.body).not.toContain("SHELL");
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

describe("CSRF", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"] as const)("%s: missing token is 403 CSRF_REQUIRED", async (method) => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await write(instance, auth, { method, csrf: null });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res.body)).toBe("CSRF_REQUIRED");
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"] as const)("%s: wrong token is 403 CSRF_REQUIRED", async (method) => {
    const instance = await start();
    const auth = await bootstrap(instance);
    for (const csrf of ["wrong", "", auth.csrf.slice(0, -1), `${auth.csrf}x`, auth.sessionId]) {
      const res = await write(instance, auth, { method, csrf });
      expect(res.statusCode).toBe(403);
      expect(errorCode(res.body)).toBe("CSRF_REQUIRED");
    }
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"] as const)("%s: valid session + token reaches the route", async (method) => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await write(instance, auth, { method });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { wrote: true }, evidence: [] });
  });

  it("requires a session before looking at the CSRF header", async () => {
    const instance = await start();
    const res = await write(instance, null, { csrf: "anything" });
    expect(res.statusCode).toBe(401);
    expect(errorCode(res.body)).toBe("SESSION_REQUIRED");
  });

  it("does not demand a CSRF token for reads", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await instance.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie: auth.cookie } });
    expect(res.statusCode).toBe(200);
  });

  it("accepts an origin-less write when session and CSRF are valid (non-browser client)", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await write(instance, auth);
    expect(res.statusCode).toBe(200);
  });
});

describe("guards still run first", () => {
  it("rejects a cross-origin POST even with a valid session and CSRF token", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await write(instance, auth, { headers: { origin: "http://evil.example.com" } });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res.body)).toBe("ORIGIN_NOT_ALLOWED");
  });

  it("accepts a same-origin POST with a valid session and CSRF token", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const res = await write(instance, auth, { headers: { origin: `http://${HOST}` } });
    expect(res.statusCode).toBe(200);
  });

  it("rejects cross-site Sec-Fetch-Site and bad Host even with a valid session", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    const site = await instance.inject({
      method: "GET",
      url: "/api/session",
      headers: { host: HOST, cookie: auth.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(site.statusCode).toBe(403);
    expect(errorCode(site.body)).toBe("ORIGIN_NOT_ALLOWED");
    const host = await instance.inject({
      method: "GET",
      url: "/api/session",
      headers: { host: "evil.example.com", cookie: auth.cookie },
    });
    expect(host.statusCode).toBe(403);
    expect(errorCode(host.body)).toBe("HOST_NOT_ALLOWED");
  });
});

describe("session expiry (injected clock)", () => {
  async function get(instance: FastifyInstance, auth: Auth) {
    return instance.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie: auth.cookie } });
  }

  it("expires after 2 h of inactivity and clears the cookie", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    now += 2 * H - 1;
    expect((await get(instance, auth)).statusCode).toBe(200);
    now += 2 * H;
    const res = await get(instance, auth);
    expect(res.statusCode).toBe(401);
    expect(String(res.headers["set-cookie"])).toContain("Max-Age=0");
    // Expired sessions stay dead, and writes fail with 401 as well.
    expect((await write(instance, auth)).statusCode).toBe(401);
  });

  it("activity keeps a session alive until the 12 h absolute limit, then it ends", async () => {
    const instance = await start();
    const auth = await bootstrap(instance);
    for (let hour = 1; hour <= 11; hour++) {
      now += H;
      expect((await get(instance, auth)).statusCode).toBe(200);
    }
    now += H;
    expect((await get(instance, auth)).statusCode).toBe(401);
  });

  it("honours custom TTLs", async () => {
    const instance = await start({ sessionTtl: { absoluteMs: 1000, idleMs: 500 } });
    const auth = await bootstrap(instance);
    now += 499;
    expect((await get(instance, auth)).statusCode).toBe(200);
    now += 501;
    expect((await get(instance, auth)).statusCode).toBe(401);
  });

  it("matches Max-Age to the absolute lifetime", async () => {
    const instance = await start({ sessionTtl: { absoluteMs: 90_000 } });
    const res = await instance.inject({ method: "GET", url: `/?bootstrap=${TOKEN}`, headers: { host: HOST } });
    expect(String(res.headers["set-cookie"])).toContain("Max-Age=90");
  });
});

describe("logger redaction", () => {
  it("never prints the bootstrap token, session id, CSRF token or cookie/set-cookie headers", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _enc, cb) {
        lines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const instance = await start({ loggerStream: stream });
    const boot = await instance.inject({ method: "GET", url: `/?bootstrap=${TOKEN}&x=1`, headers: { host: HOST } });
    const auth = await bootstrap(instance, "wrong-token-also-secret").catch(() => null);
    expect(auth).toBeNull();
    const sessionId = /^agent_os_session=([^;]+)/.exec(String(boot.headers["set-cookie"]))?.[1] ?? "";
    const cookie = `agent_os_session=${sessionId}`;
    const info = sessionResult.parse(
      (await instance.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie } })).json(),
    );
    const csrf = info.ok ? info.data.csrfToken : "";
    await instance.inject({
      method: "POST",
      url: "/api/test-write",
      headers: { host: HOST, cookie, "x-csrf-token": csrf },
    });
    await instance.inject({ method: "POST", url: "/api/test-write", headers: { host: HOST, cookie, "x-csrf-token": "bad-csrf-secret" } });

    const output = lines.join("");
    expect(output).toContain("incoming request");
    expect(output).toContain("bootstrap=[redacted]");
    for (const secret of [TOKEN, sessionId, csrf, "wrong-token-also-secret", "bad-csrf-secret"]) {
      expect(secret).not.toBe("");
      expect(output).not.toContain(secret);
    }
    expect(output.toLowerCase()).not.toContain("set-cookie");
  });
});

describe("error envelope shape", () => {
  it("returns schema-valid ErrorEnvelopes with a uuid correlationId", async () => {
    const instance = await start();
    const res = await instance.inject({ method: "GET", url: "/api/session", headers: { host: HOST } });
    const parsed: ApiResult<unknown> = apiResultSchema(sessionInfoSchema).parse(res.json());
    expect(parsed.ok).toBe(false);
  });
});
