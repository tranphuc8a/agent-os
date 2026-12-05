import type { FastifyInstance } from "fastify";
import { sendError } from "./errors.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function registerGuards(app: FastifyInstance, port: number): void {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  app.addHook("onRequest", (request, reply, done) => {
    const host = request.headers.host?.toLowerCase();
    if (host === undefined || !allowedHosts.has(host)) {
      void sendError(request, reply, 403, "HOST_NOT_ALLOWED", "Unexpected Host header");
      return;
    }
    if (request.headers["sec-fetch-site"] === "cross-site") {
      void sendError(request, reply, 403, "ORIGIN_NOT_ALLOWED", "Cross-site request rejected");
      return;
    }
    // TODO(phase1): require session token + CSRF header (ADR 0004)
    const origin = request.headers.origin;
    if (origin !== undefined && !SAFE_METHODS.has(request.method) && origin !== `http://${host}`) {
      void sendError(request, reply, 403, "ORIGIN_NOT_ALLOWED", "Cross-origin request rejected");
      return;
    }
    done();
  });
}
