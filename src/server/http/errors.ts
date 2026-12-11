import type { FastifyReply, FastifyRequest } from "fastify";
import { fail, type ApiResult, type ErrorEnvelope } from "../../shared/contracts/index.js";

const SOURCE = "http";

/**
 * The single ErrorEnvelope.code -> HTTP status table. Codes that are not listed are typed domain
 * failures returned by a command handler; they map to DOMAIN_FAILURE_STATUS (deterministic, so a
 * stored failure replays with the same status).
 */
export const HTTP_STATUS_BY_CODE: Readonly<Record<string, number>> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  SESSION_REQUIRED: 401,
  CSRF_REQUIRED: 403,
  ORIGIN_NOT_ALLOWED: 403,
  HOST_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  UNKNOWN_OPERATION: 404,
  COMMAND_ID_REUSED: 409,
  PROJECT_NOT_FOUND: 404,
  PROJECT_CONFLICT: 409,
  PROJECT_WORKSPACE_GRANT_MISSING: 409,
  AGENT_NOT_FOUND: 404,
  AGENT_UPDATE_CONFLICT: 409,
  AGENT_NAME_TAKEN: 409,
  TASK_NOT_FOUND: 404,
  TASK_UPDATE_CONFLICT: 409,
  TASK_DEPENDENCY_CYCLE: 409,
  TASK_TERMINAL_IMMUTABLE: 409,
  TASK_DEPENDENCY_EXISTS: 409,
  RUNTIME_NOT_FOUND: 404,
  RUNTIME_EVENT_CONFLICT: 409,
  RUNTIME_VERIFICATION_IN_PROGRESS: 409,
  SESSION_NOT_FOUND: 404,
  SESSION_INVALID_TRANSITION: 409,
  SESSION_NOT_LIVE: 409,
  APPROVAL_NOT_FOUND: 404,
  APPROVAL_ALREADY_DECIDED: 409,
  APPROVAL_EXPIRED: 409,
  APPROVAL_CANCELLED: 409,
  APPROVAL_BINDING_MISMATCH: 409,
  SCOPE_REVOKED: 409,
  COLLABORATION_SENDER_FORBIDDEN: 403,
  COLLABORATION_MESSAGE_NOT_FOUND: 404,
  COLLABORATION_HANDOFF_NOT_FOUND: 404,
  COLLABORATION_IDEMPOTENCY_CONFLICT: 409,
  COLLABORATION_HANDOFF_NOT_DELIVERABLE: 409,
  COLLABORATION_HANDOFF_NOT_SUPERSEDABLE: 409,
  COLLABORATION_DELIVERY_IN_PROGRESS: 409,
  WORKFLOW_NOT_FOUND: 404,
  WORKFLOW_VERSION_NOT_FOUND: 404,
  WORKFLOW_VERSION_CONFLICT: 409,
  WORKFLOW_ARCHIVED: 409,
  RUN_NOT_FOUND: 404,
  PLAN_CHANGED: 409,
  PLAN_NOT_STARTABLE: 409,
  RUN_TASK_ALREADY_ACTIVE: 409,
  RUN_NOT_CANCELLABLE: 409,
  RUN_HAS_ACTIVE_ATTEMPT: 409,
  RUN_NOT_PAUSABLE: 409,
  RUN_NOT_RESUMABLE: 409,
  RUN_NOT_STOPPABLE: 409,
  RUN_NOT_ABANDONABLE: 409,
  RUN_HAS_UNVERIFIED_PROCESS: 409,
  NODE_NOT_FOUND: 404,
  NODE_RETRY_NOT_AVAILABLE: 409,
  NODE_RETRY_LIMIT_REACHED: 409,
  NODE_INSTRUCTION_NOT_ACCEPTED: 409,
  CAPABILITY_UNVERIFIED: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  INTERNAL_ERROR: 500,
};

export const DOMAIN_FAILURE_STATUS = 422;

export function statusForCode(code: string): number {
  return HTTP_STATUS_BY_CODE[code] ?? DOMAIN_FAILURE_STATUS;
}

export function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  retryable = false,
  /** Defaults to the server-generated request id; commands echo the client's correlationId. */
  correlationId: string = request.id,
): FastifyReply {
  const body: ApiResult<never> = fail({
    code,
    message,
    source: SOURCE,
    retryable,
    correlationId,
  });
  return reply.code(status).send(body);
}

/** Sends an already built ErrorEnvelope with the status from HTTP_STATUS_BY_CODE. */
export function sendEnvelope(reply: FastifyReply, error: ErrorEnvelope): FastifyReply {
  return reply.code(statusForCode(error.code)).send(fail(error));
}
