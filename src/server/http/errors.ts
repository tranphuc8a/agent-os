import type { FastifyReply, FastifyRequest } from "fastify";
import { fail, type ApiResult } from "../../shared/contracts/index.js";

const SOURCE = "http";

export function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  retryable = false,
): FastifyReply {
  const body: ApiResult<never> = fail({
    code,
    message,
    source: SOURCE,
    retryable,
    correlationId: request.id,
  });
  return reply.code(status).send(body);
}
