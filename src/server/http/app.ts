import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { sendError } from "./errors.js";
import { registerGuards } from "./guards.js";
import { registerHealthRoute } from "./health.js";

export type AppOptions = {
  port: number;
  logger?: boolean;
  /** Directory holding the built client (index.html + assets). Defaults to dist/client. */
  clientDir?: string;
};

// dist/server/server/http/app.js -> dist/client
const DEFAULT_CLIENT_DIR = fileURLToPath(new URL("../../../client", import.meta.url));

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "cross-origin-resource-policy": "same-origin",
};

const CLIENT_ERROR_CODES: Record<number, string> = {
  400: "BAD_REQUEST",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
};

function codeForStatus(status: number): string {
  return CLIENT_ERROR_CODES[status] ?? `HTTP_${status}`;
}

function isApiPath(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  return path === "/api" || path.startsWith("/api/");
}

export function buildApp({
  port,
  logger = false,
  clientDir = DEFAULT_CLIENT_DIR,
}: AppOptions): FastifyInstance {
  const app = Fastify({ logger, genReqId: () => randomUUID() });

  // Registered before the guards so that guard rejections carry the headers too.
  app.addHook("onRequest", (_request, reply, done) => {
    reply.headers(SECURITY_HEADERS);
    done();
  });
  registerGuards(app, port);
  registerHealthRoute(app);

  const hasClient = existsSync(`${clientDir}/index.html`);
  if (hasClient) {
    void app.register(fastifyStatic, {
      root: clientDir,
      wildcard: true,
      dotfiles: "ignore",
      setHeaders: (reply, filePath) => {
        const cache = filePath.endsWith("index.html")
          ? "no-cache"
          : "public, max-age=31536000, immutable";
        reply.header("cache-control", cache);
      },
    });
  } else {
    app.log.warn(`client bundle not found at ${clientDir}; serving API only (run "npm run build")`);
  }

  app.setNotFoundHandler((request, reply) => {
    const wantsHtml = request.headers.accept?.includes("text/html") === true;
    const isRead = request.method === "GET" || request.method === "HEAD";
    if (hasClient && isRead && wantsHtml && !isApiPath(request.url)) {
      return reply.code(200).header("cache-control", "no-cache").sendFile("index.html");
    }
    return sendError(request, reply, 404, "NOT_FOUND", "Route not found");
  });
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = typeof error.statusCode === "number" && error.statusCode < 500 ? error.statusCode : 500;
    if (status === 500) request.log.error(error);
    else request.log.warn(error);
    return sendError(
      request,
      reply,
      status,
      status === 500 ? "INTERNAL_ERROR" : codeForStatus(status),
      status === 500 ? "Internal server error" : error.message,
      status === 500,
    );
  });

  return app;
}
