import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  apiResultSchema,
  healthSchema,
  type ApiResult,
} from "../../src/shared/contracts/index.js";
import { buildApp } from "../../src/server/http/app.js";

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const healthResult = apiResultSchema(healthSchema);

let app: FastifyInstance;

beforeEach(async () => {
  app = buildApp({ port: PORT });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

function errorOf(body: string): Extract<ApiResult<unknown>, { ok: false }>["error"] {
  const result = apiResultSchema(healthSchema).parse(JSON.parse(body));
  if (result.ok) throw new Error("expected an error envelope");
  return result.error;
}

describe("GET /api/health", () => {
  it("returns an ApiResult envelope", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health", headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
    expect(healthResult.parse(res.json())).toEqual({
      ok: true,
      data: { status: "ok" },
      evidence: [],
    });
  });

  it("accepts localhost as Host", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: `localhost:${PORT}` },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("Host guard", () => {
  it.each(["evil.example.com", `evil.example.com:${PORT}`, "127.0.0.1:9999", "0.0.0.0:4317"])(
    "rejects Host %s with a 403 ErrorEnvelope",
    async (host) => {
      const res = await app.inject({ method: "GET", url: "/api/health", headers: { host } });
      expect(res.statusCode).toBe(403);
      const error = errorOf(res.body);
      expect(error.code).toBe("HOST_NOT_ALLOWED");
      expect(error.retryable).toBe(false);
    },
  );

  it("rejects unknown routes with a bad Host before routing", async () => {
    const res = await app.inject({ method: "GET", url: "/nope", headers: { host: "evil.example.com" } });
    expect(res.statusCode).toBe(403);
  });
});

describe("Host guard edge cases", () => {
  it("compares Host case-insensitively (LOCALHOST:4317 is accepted)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: `LOCALHOST:${PORT}` },
    });
    expect(res.statusCode).toBe(200);
  });

  it("rejects the IPv6 loopback Host [::1]:4317", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: `[::1]:${PORT}` },
    });
    expect(res.statusCode).toBe(403);
    expect(errorOf(res.body).code).toBe("HOST_NOT_ALLOWED");
  });

  it("does not block HEAD or OPTIONS at the guard", async () => {
    for (const method of ["HEAD", "OPTIONS"] as const) {
      const res = await app.inject({
        method,
        url: "/api/health",
        headers: { host: HOST, origin: "http://evil.example.com" },
      });
      expect(res.statusCode).not.toBe(403);
    }
  });
});

describe("Sec-Fetch-Site guard", () => {
  it.each(["GET", "HEAD", "OPTIONS", "POST"] as const)(
    "rejects cross-site %s",
    async (method) => {
      const res = await app.inject({
        method,
        url: "/api/health",
        headers: { host: HOST, "sec-fetch-site": "cross-site" },
      });
      expect(res.statusCode).toBe(403);
      if (method !== "HEAD") expect(errorOf(res.body).code).toBe("ORIGIN_NOT_ALLOWED");
    },
  );

  it.each(["same-origin", "same-site", "none"])("allows Sec-Fetch-Site: %s", async (site) => {
    const res = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: HOST, "sec-fetch-site": site },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("Origin guard", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"] as const)(
    "rejects cross-origin %s",
    async (method) => {
      const res = await app.inject({
        method,
        url: "/api/health",
        headers: { host: HOST, origin: "http://evil.example.com" },
      });
      expect(res.statusCode).toBe(403);
      expect(errorOf(res.body).code).toBe("ORIGIN_NOT_ALLOWED");
    },
  );

  it("rejects a null or differently-ported origin", async () => {
    for (const origin of ["null", "http://127.0.0.1:5173", "https://127.0.0.1:4317"]) {
      const res = await app.inject({ method: "POST", url: "/api/health", headers: { host: HOST, origin } });
      expect(res.statusCode).toBe(403);
    }
  });

  it("lets same-origin and origin-less state-changing requests past the Origin guard (then session is required)", async () => {
    for (const headers of [{ host: HOST, origin: `http://${HOST}` }, { host: HOST }]) {
      const res = await app.inject({ method: "POST", url: "/api/health", headers });
      expect(res.statusCode).toBe(401);
      expect(errorOf(res.body).code).toBe("SESSION_REQUIRED");
    }
  });

  it("does not apply to safe methods", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: HOST, origin: "http://evil.example.com" },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("CORS", () => {
  it("sets no CORS headers, including on preflight", async () => {
    const origin = "http://evil.example.com";
    const responses = [
      await app.inject({ method: "GET", url: "/api/health", headers: { host: HOST, origin } }),
      await app.inject({
        method: "OPTIONS",
        url: "/api/health",
        headers: { host: HOST, origin, "access-control-request-method": "POST" },
      }),
      await app.inject({ method: "POST", url: "/api/health", headers: { host: HOST, origin } }),
    ];
    for (const res of responses) {
      expect(Object.keys(res.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
    }
  });
});

describe("error handling", () => {
  it("returns a NOT_FOUND ErrorEnvelope for unknown routes", async () => {
    const res = await app.inject({ method: "GET", url: "/nope", headers: { host: HOST } });
    expect(res.statusCode).toBe(404);
    expect(errorOf(res.body).code).toBe("NOT_FOUND");
  });
});
