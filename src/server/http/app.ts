import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply } from "fastify";
import type { RuntimeCapabilityReader } from "../application/agents/runtimeCapabilityReader.js";
import type { CollaborationModule } from "../application/collaboration/module.js";
import { CommandRegistry } from "../application/commands.js";
import type { ProjectModuleDeps } from "../application/projects/ports.js";
import type { ApprovalModule } from "../application/permissions/module.js";
import { createDbCapabilityReader } from "../application/runtime/capabilityReader.js";
import type { RuntimeModuleDeps } from "../application/runtime/ports.js";
import type { SessionModule } from "../application/sessions/module.js";
import { createDefaultCommandRegistry } from "../application/systemCommands.js";
import type { UnitOfWorkDeps } from "../application/unitOfWork.js";
import { BOOTSTRAP_ENV, resolveBootstrapToken } from "../security/bootstrap.js";
import { buildLoggerOptions } from "../security/redact.js";
import { SessionStore } from "../security/session.js";
import { registerAgentRoutes } from "./agents.js";
import { registerApprovalRoutes } from "./approvals.js";
import { registerCollaborationRoutes } from "./collaboration.js";
import { registerCommandRoutes } from "./commands.js";
import { sendError } from "./errors.js";
import { registerEventRoutes, type EventStreamOptions } from "./events.js";
import { registerGuards } from "./guards.js";
import { registerHealthRoute } from "./health.js";
import type { OrchestrationModule } from "../application/orchestration/index.js";
import { registerOrchestrationRoutes } from "./orchestration.js";
import { renderIndex, STATIC_CSP } from "./indexPage.js";
import { registerProjectRoutes } from "./projects.js";
import { registerRuntimeRoutes } from "./runtimes.js";
import { registerSessionRoutes } from "./sessions.js";
import { registerSessionSecurity } from "./session.js";
import { registerTaskRoutes } from "./tasks.js";

export type AppOptions = {
  port: number;
  logger?: boolean;
  /** Directory holding the built client (index.html + assets). Defaults to dist/client. */
  clientDir?: string;
  /**
   * Single-use bootstrap token (ADR 0004). Defaults to env AGENT_OS_BOOTSTRAP_TOKEN (set by the
   * launcher); when neither is usable the server generates one and prints the launch URL once
   * when it starts listening.
   */
  bootstrapToken?: string;
  /** Injectable clock (epoch ms) for session expiry; tests only. */
  clock?: () => number;
  /** Session lifetime overrides (ms); tests only. Defaults: 12 h absolute, 2 h idle. */
  sessionTtl?: { absoluteMs?: number; idleMs?: number };
  /** Destination for the request logger (tests capture it to assert redaction). Enables logging. */
  loggerStream?: NodeJS.WritableStream;
  /**
   * TEST-ONLY hook: registers extra routes AFTER the security hooks, so they sit behind the same
   * Host/Origin/session/CSRF enforcement as real routes. Never set by production code.
   */
  extraRoutes?: (app: FastifyInstance) => void;
  /**
   * Persistence (db + journal + bus). When present, POST /api/commands/:operation and the event routes (GET /api/events, /api/events/stream) are served; when
   * absent the app is API-only (health/session) and that route does not exist.
   */
  container?: UnitOfWorkDeps & {
    projectDeps?: ProjectModuleDeps;
    runtimeDeps?: RuntimeModuleDeps;
    sessions?: SessionModule;
    approvals?: ApprovalModule;
    collaboration?: CollaborationModule;
    orchestration?: Pick<OrchestrationModule, "observeGate">;
  };
  /** Command allow-list. Defaults to the built-in registry; tests inject their own. */
  commands?: CommandRegistry;
  /** Event stream tuning (heartbeat interval, per-client buffer cap, replay batch); tests only. */
  eventStream?: EventStreamOptions;
  /** MOD-01 capability evidence for agent compatibility checks. Defaults to the persisted MOD-01 evidence. */
  capabilityReader?: RuntimeCapabilityReader;
};

// dist/server/server/http/app.js -> dist/client
const DEFAULT_CLIENT_DIR = fileURLToPath(new URL("../../../client", import.meta.url));

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": STATIC_CSP,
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
  bootstrapToken,
  clock = Date.now,
  sessionTtl,
  loggerStream,
  extraRoutes,
  container,
  commands,
  eventStream,
  capabilityReader,
}: AppOptions): FastifyInstance {
  const app = Fastify({
    // The request logger masks the bootstrap token in URLs and never prints cookie/CSRF headers.
    logger: logger || loggerStream !== undefined ? buildLoggerOptions(loggerStream) : false,
    genReqId: () => randomUUID(),
  });
  const bootstrap = resolveBootstrapToken(bootstrapToken ?? process.env[BOOTSTRAP_ENV]);
  const sessions = new SessionStore({
    now: clock,
    ...(sessionTtl?.absoluteMs === undefined ? {} : { absoluteTtlMs: sessionTtl.absoluteMs }),
    ...(sessionTtl?.idleMs === undefined ? {} : { idleTtlMs: sessionTtl.idleMs }),
  });
  if (bootstrap.generated) {
    // Plain console output on purpose: the token must never pass through the request logger.
    app.addHook("onListen", (done) => {
      console.log(
        `[agent-os] Open this single-use URL in your browser: http://127.0.0.1:${port}/?bootstrap=${bootstrap.token.reveal() ?? ""}`,
      );
      done();
    });
  }

  // Registered before the guards so that guard rejections carry the headers too.
  app.addHook("onRequest", (_request, reply, done) => {
    reply.headers(SECURITY_HEADERS);
    done();
  });
  registerGuards(app, port);
  // Before static serving so `/?bootstrap=` is handled instead of serving the SPA shell.
  registerSessionSecurity(app, { bootstrap: bootstrap.token, sessions, now: clock });
  registerHealthRoute(app);
  if (container !== undefined) {
    registerCommandRoutes(app, {
      deps: { db: container.db, journal: container.journal, bus: container.bus },
      registry:
        commands ??
        createDefaultCommandRegistry({
          ...(container.projectDeps === undefined ? {} : { projects: container.projectDeps }),
          ...(container.runtimeDeps === undefined ? {} : { runtime: container.runtimeDeps }),
          ...(container.sessions === undefined ? {} : { sessions: container.sessions.commandDeps }),
          ...(container.approvals === undefined ? {} : { approvals: container.approvals.service }),
          ...(container.collaboration === undefined ? {} : { collaboration: container.collaboration }),
          ...(container.orchestration === undefined ? {} : { orchestration: { observeGate: container.orchestration.observeGate } }),
        }),
      clock,
    });
    registerProjectRoutes(app, { db: container.db });
    registerEventRoutes(app, {
      journal: container.journal,
      bus: container.bus,
      clock,
      ...(eventStream === undefined ? {} : { stream: eventStream }),
    });
    registerTaskRoutes(app, { db: container.db });
    registerRuntimeRoutes(app, { db: container.db, clock });
    registerSessionRoutes(app, { db: container.db });
    registerCollaborationRoutes(app, { db: container.db });
    registerOrchestrationRoutes(app, { db: container.db });
    if (container.approvals !== undefined) {
      registerApprovalRoutes(app, {
        uow: { db: container.db, journal: container.journal, bus: container.bus },
        approvals: container.approvals,
      });
    }
    registerAgentRoutes(app, {
      db: container.db,
      clock,
      capabilityReader: capabilityReader ?? createDbCapabilityReader(container.db, clock),
    });
  }
  extraRoutes?.(app);

  const hasClient = existsSync(`${clientDir}/index.html`);
  // The SPA shell is rendered per response so every page load gets its own style nonce.
  const sendIndex = async (reply: FastifyReply): Promise<FastifyReply> => {
    const { html, csp } = await renderIndex(clientDir);
    return reply
      .code(200)
      .header("content-security-policy", csp)
      .header("cache-control", "no-store")
      .type("text/html; charset=utf-8")
      .send(html);
  };
  if (hasClient) {
    app.get("/", (_request, reply) => sendIndex(reply));
    app.get("/index.html", (_request, reply) => sendIndex(reply));
    void app.register(fastifyStatic, {
      root: clientDir,
      wildcard: true,
      index: false,
      dotfiles: "ignore",
      setHeaders: (reply) => {
        reply.header("cache-control", "public, max-age=31536000, immutable");
      },
    });
  } else {
    app.log.warn(`client bundle not found at ${clientDir}; serving API only (run "npm run build")`);
  }

  app.setNotFoundHandler((request, reply) => {
    const wantsHtml = request.headers.accept?.includes("text/html") === true;
    const isRead = request.method === "GET" || request.method === "HEAD";
    if (hasClient && isRead && wantsHtml && !isApiPath(request.url)) {
      return sendIndex(reply);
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
