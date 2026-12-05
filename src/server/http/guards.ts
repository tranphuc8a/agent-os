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
    // A missing Origin on a write is tolerated here ONLY because the session hook (registered after
    // this guard, see session.ts) additionally demands a valid HttpOnly SameSite=Strict session
    // cookie and a matching x-csrf-token. Browsers always send Origin on cross-origin writes, so a
    // request without one is a non-browser client, which cannot forge the cookie + CSRF pair
    // unless it already completed the bootstrap. A present-but-foreign Origin is always rejected.
    const origin = request.headers.origin;
    if (origin !== undefined && !SAFE_METHODS.has(request.method) && origin !== `http://${host}`) {
      void sendError(request, reply, 403, "ORIGIN_NOT_ALLOWED", "Cross-origin request rejected");
      return;
    }
    done();
  });
}
