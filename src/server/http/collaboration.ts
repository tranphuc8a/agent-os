import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  COLLABORATION_HANDOFFS_PATH,
  COLLABORATION_MESSAGES_PATH,
  handoffIdSchema,
  listMessagesQuerySchema,
  messageIdSchema,
  ok,
  type ApiResult,
  type EvidenceRef,
  type HandoffDetail,
  type MessageDetail,
  type MessageList,
} from "../../shared/contracts/index.js";
import { getHandoffDetail, getMessageDetail, listMessageViews } from "../application/collaboration/collaborationQueries.js";
import type { CollaborationOutcome } from "../application/collaboration/collaborationSupport.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import { sendEnvelope, sendError } from "./errors.js";

export type CollaborationRouteOptions = { db: Db };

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

function respond<D>(
  request: FastifyRequest,
  reply: FastifyReply,
  outcome: CollaborationOutcome<D>,
  evidenceOf: (data: D) => EvidenceRef[],
): ApiResult<D> | FastifyReply {
  if (outcome.ok === false) return sendEnvelope(reply, { ...outcome.error, correlationId: request.id });
  return ok(outcome.data, evidenceOf(outcome.data));
}

/**
 * Reads of MOD-06 (session required: the global session hook covers /api/*). Fixed, named queries over stored state:
 * nothing here accepts a path or a command, and there is NO route that creates a message or records transport
 * evidence: writes are the named commands collaboration.* on POST /api/commands/:operation (session + CSRF), and
 * every one of them speaks as the local user.
 */
export function registerCollaborationRoutes(app: FastifyInstance, { db }: CollaborationRouteOptions): void {
  app.get(COLLABORATION_MESSAGES_PATH, (request, reply): ApiResult<MessageList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = listMessagesQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    return ok(listMessageViews(db, query.data), []);
  });

  app.get<{ Params: { messageId: string } }>(
    `${COLLABORATION_MESSAGES_PATH}/:messageId`,
    (request, reply): ApiResult<MessageDetail> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = messageIdSchema.safeParse(request.params.messageId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      return respond(request, reply, getMessageDetail(db, id.data), (detail) => detail.message.evidence);
    },
  );

  app.get<{ Params: { handoffId: string } }>(
    `${COLLABORATION_HANDOFFS_PATH}/:handoffId`,
    (request, reply): ApiResult<HandoffDetail> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = handoffIdSchema.safeParse(request.params.handoffId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      return respond(request, reply, getHandoffDetail(db, id.data), (detail) => detail.message.evidence);
    },
  );
}
