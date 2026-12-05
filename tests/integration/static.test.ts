import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { apiResultSchema, healthSchema } from "../../src/shared/contracts/index.js";
import { buildApp } from "../../src/server/http/app.js";

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const INDEX_HTML = '<!doctype html><html><body><div id="root"></div><!--INDEX_MARKER--></body></html>';
const SECRET = "TOP-SECRET-OUTSIDE-CLIENT-DIR";

let sandbox: string;
let clientDir: string;
let app: FastifyInstance | undefined;

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), "agent-os-static-"));
  clientDir = join(sandbox, "client");
  mkdirSync(join(clientDir, "assets"), { recursive: true });
  writeFileSync(join(clientDir, "index.html"), INDEX_HTML);
  writeFileSync(join(clientDir, "assets", "app-abc123.js"), "console.log('asset');");
  writeFileSync(join(sandbox, "package.json"), SECRET);
  writeFileSync(join(sandbox, "secret.txt"), SECRET);
});

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(dir = clientDir): Promise<FastifyInstance> {
  app = buildApp({ port: PORT, clientDir: dir});
  await app.ready();
  return app;
}

const html = { host: HOST, accept: "text/html,application/xhtml+xml" };

describe("static client", () => {
  it("serves index.html at /", async () => {
    const res = await (await start()).inject({ method: "GET", url: "/", headers: html });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/html/);
    expect(res.body).toContain("INDEX_MARKER");
  });

  it("serves hashed assets", async () => {
    const res = await (await start()).inject({
      method: "GET",
      url: "/assets/app-abc123.js",
      headers: { host: HOST },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/javascript/);
    expect(res.body).toContain("asset");
  });

  it("falls back to index.html for client routes that accept HTML", async () => {
    const res = await (await start()).inject({ method: "GET", url: "/runs/123", headers: html });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/html/);
    expect(res.body).toContain("INDEX_MARKER");
  });

  it("does not fall back for missing assets that do not accept HTML", async () => {
    const res = await (await start()).inject({
      method: "GET",
      url: "/assets/missing.js",
      headers: { host: HOST, accept: "*/*" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("INDEX_MARKER");
  });

  it.each(["/api/unknown", "/api", "/api/runs/1?x=1"])(
    "keeps a JSON envelope (never the SPA shell) for %s even when HTML is accepted",
    async (url) => {
      // No session: API paths answer 401 before routing; the SPA fallback never applies to /api.
      const res = await (await start()).inject({ method: "GET", url, headers: html });
      expect(res.statusCode).toBe(401);
      expect(res.headers["content-type"]).toMatch(/application\/json/);
      expect(res.body).not.toContain("INDEX_MARKER");
      const parsed = apiResultSchema(healthSchema).parse(res.json());
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error.code).toBe("SESSION_REQUIRED");
    },
  );

  it("still serves /api/health", async () => {
    const res = await (await start()).inject({ method: "GET", url: "/api/health", headers: html });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
  });
});

describe("path traversal", () => {
  it.each([
    "/..%2fpackage.json",
    "/..%2f..%2fpackage.json",
    "/%2e%2e/package.json",
    "/%2e%2e%2fsecret.txt",
    "/assets/..%2f..%2fsecret.txt",
    "/assets/%2e%2e/%2e%2e/secret.txt",
    "/../package.json",
    "/..%5c..%5cpackage.json",
    "/%252e%252e/package.json",
  ])("does not leak files for %s", async (url) => {
    const res = await (await start()).inject({ method: "GET", url, headers: html });
    expect(res.body).not.toContain(SECRET);
    expect(res.statusCode).not.toBe(500);
  });
});

describe("security headers and guards", () => {
  it.each(["/", "/runs/123", "/assets/app-abc123.js", "/api/health", "/api/unknown"])(
    "sets security headers on %s",
    async (url) => {
      const res = await (await start()).inject({ method: "GET", url, headers: html });
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
      expect(res.headers["content-security-policy"]).toBe(
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      );
    },
  );

  it("rejects a bad Host on / with 403, also carrying the headers", async () => {
    const res = await (await start()).inject({
      method: "GET",
      url: "/",
      headers: { host: "evil.example.com", accept: "text/html" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain("INDEX_MARKER");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("rejects cross-site fetches of static assets", async () => {
    const res = await (await start()).inject({
      method: "GET",
      url: "/assets/app-abc123.js",
      headers: { host: HOST, "sec-fetch-site": "cross-site" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain("asset");
  });
});

describe("client bundle missing", () => {
  it("starts API-only and returns JSON 404 for pages", async () => {
    const instance = await start(join(sandbox, "does-not-exist"));
    const health = await instance.inject({ method: "GET", url: "/api/health", headers: html });
    expect(health.statusCode).toBe(200);
    const page = await instance.inject({ method: "GET", url: "/", headers: html });
    expect(page.statusCode).toBe(404);
    expect(page.headers["content-type"]).toMatch(/application\/json/);
  });

  it("serves over a real socket on an ephemeral port", async () => {
    const instance = buildApp({ port: PORT, clientDir });
    app = instance;
    await instance.listen({ host: "127.0.0.1", port: 0 });
    const address = instance.server.address();
    if (address === null || typeof address === "string") throw new Error("no TCP address");
    // fetch cannot override Host, and the guard pins the configured port, so use node:http.
    const { statusCode, body } = await new Promise<{ statusCode: number; body: string }>(
      (resolve, reject) => {
        const req = request(
          { host: "127.0.0.1", port: address.port, path: "/", headers: { host: HOST, accept: "text/html" } },
          (res) => {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (data += chunk));
            res.on("end", () => resolve({ statusCode: res.statusCode ?? 0, body: data }));
          },
        );
        req.on("error", reject);
        req.end();
      },
    );
    expect(statusCode).toBe(200);
    expect(body).toContain("INDEX_MARKER");
  });
});
