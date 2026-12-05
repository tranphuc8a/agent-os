import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  listSessionsQuerySchema,
  ok,
  sessionIdSchema,
  sessionOutputQuerySchema,
  SESSIONS_PATH,
  type ApiResult,
  type Session,
  type SessionList,
  type SessionOutputPage,
} from "../../shared/contracts/index.js";
import { getSessionView, listSessionViews, readSessionOutput } from "../application/sessions/sessionQueries.js";
import type { SessionOutcome } from "../application/sessions/sessionSupport.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import { sendEnvelope, sendError } from "./errors.js";

export type SessionRouteOptions = { db: Db };

const MAX_ISSUES_SHOWN = 10;

/** Field paths and zod codes only: never the received values (they are user input). */
function summarize(issues: readonly z.core.$ZodIssue[]): string {
  const shown = issues
    .slice(0, MAX_ISSUES_SHOWN)
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"} (${issue.code})`);
  return `Validation failed: ${shown.join(", ")}`;
}

const invalid = (request: FastifyRequest, reply: FastifyReply, issues: readonly z.core.$ZodIssue[]) =>
  sendError(request, reply, 400, "VALIDATION_FAILED", summarize(issues));

function respond<D>(request: FastifyRequest, reply: FastifyReply, outcome: SessionOutcome<D>): ApiResult<D> | FastifyReply {
  if (outcome.ok === false) return sendEnvelope(reply, { ...outcome.error, correlationId: request.id });
  return ok(outcome.data, []);
}

/**
 * Reads of MOD-05 (session required: the global session hook covers /api/*). Fixed, named queries over stored
 * state: nothing here accepts a file path or a command, and no response carries a pid or an absolute path.
 * Writes are the named commands session.* on POST /api/commands/:operation.
 */
export function registerSessionRoutes(app: FastifyInstance, { db }: SessionRouteOptions): void {
  app.get(SESSIONS_PATH, (request, reply): ApiResult<SessionList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = listSessionsQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    return ok(listSessionViews(db, query.data), []);
  });

  app.get<{ Params: { sessionId: string } }>(
    `${SESSIONS_PATH}/:sessionId`,
    (request, reply): ApiResult<Session> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = sessionIdSchema.safeParse(request.params.sessionId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const outcome = getSessionView(db, id.data);
      if (outcome.ok === false) return respond(request, reply, outcome);
      return ok(outcome.data, outcome.data.evidence);
    },
  );

  app.get<{ Params: { sessionId: string } }>(
    `${SESSIONS_PATH}/:sessionId/output`,
    (request, reply): ApiResult<SessionOutputPage> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = sessionIdSchema.safeParse(request.params.sessionId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const query = sessionOutputQuerySchema.safeParse(request.query);
      if (!query.success) return invalid(request, reply, query.error.issues);
      return respond(request, reply, readSessionOutput(db, id.data, query.data));
    },
  );
}
