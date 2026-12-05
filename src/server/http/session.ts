import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ok, type ApiResult, type SessionInfo } from "../../shared/contracts/index.js";
import type { BootstrapToken } from "../security/bootstrap.js";
import {
  clearedSessionCookie,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  type Session,
  type SessionStore,
} from "../security/session.js";
import { sendError } from "./errors.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the session hook for requests that presented a valid session cookie. */
    agentSession: Session | null;
  }
}

export const CSRF_HEADER = "x-csrf-token";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const SESSION_HINT = "Open Agent OS via start.sh/start.bat or the URL printed in the console";

/** Static, self-contained (no inline script/style, CSP-safe) page for a failed bootstrap navigation. */
const BOOTSTRAP_FAILED_HTML =
  '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Agent OS</title></head>' +
  "<body><h1>Không thể mở Agent OS</h1>" +
  "<p>Liên kết khởi động không hợp lệ hoặc đã được dùng. " +
  "Hãy mở ứng dụng bằng start.sh / start.bat, hoặc dùng URL được in trong console.</p></body></html>";

function splitUrl(url: string): { path: string; query: string } {
  const q = url.indexOf("?");
  return q === -1 ? { path: url, query: "" } : { path: url.slice(0, q), query: url.slice(q + 1) };
}

/**
 * The router percent-decodes paths (`/%61pi/x` reaches `/api/x`), so classify the decoded form too.
 * An undecodable path fails closed (treated as API, hence session-protected).
 */
function decodedPath(path: string): string | null {
  try {
    return decodeURIComponent(path).toLowerCase();
  } catch {
    return null;
  }
}

function isApiPath(path: string): boolean {
  const decoded = decodedPath(path);
  if (decoded === null) return true;
  return [path.toLowerCase(), decoded].some((p) => p === "/api" || p.startsWith("/api/"));
}

function isPublic(request: FastifyRequest, path: string): boolean {
  // Health stays public so the launcher readiness probe and connection indicator work pre-session.
  return decodedPath(path) === "/api/health" && SAFE_METHODS.has(request.method);
}

export type SessionSecurityOptions = {
  bootstrap: BootstrapToken;
  sessions: SessionStore;
  now: () => number;
};

/**
 * ADR 0004 enforcement. Must be registered AFTER registerGuards (Host/Origin/Sec-Fetch-Site win
 * first) and BEFORE static serving / routes, so the bootstrap redirect precedes the SPA shell.
 *
 * - `GET /?bootstrap=<token>` (only that) exchanges the single-use token for a session cookie + 302 to `/`.
 * - Every `/api/*` request except safe-method `/api/health` needs a valid session.
 * - Every state-changing method (any path) needs a valid session AND a matching `x-csrf-token`.
 * - The SPA shell and built assets are public build output and are served without a session.
 */
export function registerSessionSecurity(app: FastifyInstance, options: SessionSecurityOptions): void {
  const { bootstrap, sessions, now } = options;
  app.decorateRequest("agentSession", null);

  app.addHook("onRequest", (request, reply, done) => {
    const { path, query } = splitUrl(request.url);

    if (request.method === "GET" && path === "/" && new URLSearchParams(query).has("bootstrap")) {
      handleBootstrap(request, reply, query);
      return;
    }

    const stateChanging = !SAFE_METHODS.has(request.method);
    if (!stateChanging && !isApiPath(path)) {
      done();
      return;
    }
    if (isPublic(request, path)) {
      done();
      return;
    }

    const cookieId = readCookie(request.headers.cookie, SESSION_COOKIE);
    const session = sessions.validate(cookieId);
    if (session === null) {
      // A stale cookie (expired/restarted server) is cleared so the browser stops sending it.
      if (cookieId !== undefined) reply.header("set-cookie", clearedSessionCookie());
      request.log.warn({ reason: cookieId === undefined ? "no_cookie" : "stale_cookie" }, "request rejected: no valid session");
      void sendError(request, reply, 401, "SESSION_REQUIRED", SESSION_HINT);
      return;
    }
    if (stateChanging) {
      const header = request.headers[CSRF_HEADER];
      const candidate = typeof header === "string" ? header : undefined;
      if (!sessions.checkCsrf(session, candidate)) {
        void sendError(request, reply, 403, "CSRF_REQUIRED", "Missing or invalid CSRF token");
        return;
      }
    }
    request.agentSession = session;
    done();
  });

  function handleBootstrap(request: FastifyRequest, reply: FastifyReply, query: string): void {
    const values = new URLSearchParams(query).getAll("bootstrap");
    const candidate = values.length === 1 ? values[0] : undefined;
    // Wrong, missing, duplicated and reused tokens are indistinguishable to the caller.
    if (candidate === undefined || !bootstrap.consume(candidate)) {
      reply.header("cache-control", "no-store");
      if (request.headers.accept?.includes("text/html") === true) {
        void reply.code(401).type("text/html; charset=utf-8").send(BOOTSTRAP_FAILED_HTML);
      } else {
        void sendError(request, reply, 401, "SESSION_REQUIRED", SESSION_HINT);
      }
      return;
    }
    const session = sessions.create();
    void reply
      .code(302)
      .header("set-cookie", sessionCookie(session, now()))
      .header("cache-control", "no-store")
      .header("location", "/")
      .send();
  }

  app.get("/api/session", (request, reply): ApiResult<SessionInfo> => {
    reply.header("cache-control", "no-store");
    const session = request.agentSession;
    // Unreachable without a session (the hook rejects first); guard keeps the types honest.
    if (session === null) throw new Error("session hook did not run");
    return ok({ csrfToken: session.csrfToken, expiresAt: new Date(session.expiresAt).toISOString() }, []);
  });
}
