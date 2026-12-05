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
const INDEX_HTML =
  '<!doctype html><html><head><meta name="csp-nonce" content="__CSP_NONCE__" /></head>' +
  '<body><div id="root"></div><!--INDEX_MARKER--></body></html>';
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

describe("index.html style nonce (ADR 0011)", () => {
  function nonceOf(res: { headers: Record<string, unknown>; body: string }): { header: string; body: string } {
    const header = /style-src 'self' 'nonce-([A-Za-z0-9_-]+)'/.exec(String(res.headers["content-security-policy"]))?.[1];
    const body = /<meta name="csp-nonce" content="([^"]*)"/.exec(res.body)?.[1];
    if (header === undefined || body === undefined) throw new Error("nonce missing");
    return { header, body };
  }

  it.each(["/", "/index.html", "/runs/123"])("binds %s to a header nonce equal to the HTML nonce", async (url) => {
    const res = await (await start()).inject({ method: "GET", url, headers: html });
    expect(res.statusCode).toBe(200);
    const { header, body } = nonceOf(res);
    expect(body).toBe(header);
    expect(header).toHaveLength(22);
    expect(res.body).not.toContain("__CSP_NONCE__");
    expect(res.headers["cache-control"]).toBe("no-store");
    const csp = String(res.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toContain("script-src");
    expect(csp).not.toContain("unsafe-inline");
  });

  it("issues a different nonce for every response", async () => {
    const instance = await start();
    const seen = new Set<string>();
    for (const url of ["/", "/", "/projects", "/projects", "/index.html"]) {
      const res = await instance.inject({ method: "GET", url, headers: html });
      seen.add(nonceOf(res).header);
    }
    expect(seen.size).toBe(5);
  });

  it("serves HEAD for the shell with the same CSP shape", async () => {
    const res = await (await start()).inject({ method: "HEAD", url: "/", headers: html });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["content-security-policy"])).toMatch(/style-src 'self' 'nonce-[A-Za-z0-9_-]{22}'/);
  });

  it("does not touch static assets", async () => {
    const res = await (await start()).inject({ method: "GET", url: "/assets/app-abc123.js", headers: { host: HOST } });
    expect(res.body).toBe("console.log('asset');");
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(String(res.headers["content-security-policy"])).not.toContain("nonce");
  });

  it("keeps the bootstrap redirect on / (302, no shell, no nonce)", async () => {
    app = buildApp({ port: PORT, clientDir, bootstrapToken: "A".repeat(43) });
    await app.ready();
    const res = await app.inject({ method: "GET", url: `/?bootstrap=${"A".repeat(43)}`, headers: html });
    expect(res.statusCode).toBe(302);
    expect(res.headers["location"]).toBe("/");
    expect(res.headers["set-cookie"]).toBeDefined();
    expect(String(res.headers["content-security-policy"])).not.toContain("nonce");
    expect(res.body).not.toContain("INDEX_MARKER");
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
      const csp = String(res.headers["content-security-policy"]);
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");
    },
  );

  it.each(["/assets/app-abc123.js", "/api/health", "/api/unknown"])(
    "keeps the nonce-free CSP on %s",
    async (url) => {
      const res = await (await start()).inject({ method: "GET", url, headers: html });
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
