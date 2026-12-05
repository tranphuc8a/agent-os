import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { executeCommand, type CommandRegistry } from "../application/commands.js";
import { findCommand } from "../infrastructure/sqlite/commandRepository.js";
import type { UnitOfWorkDeps } from "../application/unitOfWork.js";
import { apiRequestSchema } from "../../shared/contracts/index.js";
import { sendError, statusForCode } from "./errors.js";

export type CommandRouteOptions = {
  deps: UnitOfWorkDeps;
  registry: CommandRegistry;
  clock?: () => number;
};

export const IDEMPOTENT_REPLAY_HEADER = "x-idempotent-replay";
export const CORRELATION_HEADER = "x-correlation-id";

const envelopeSchema = apiRequestSchema(z.json());
const uuidSchema = z.uuid();
const MAX_ISSUES_SHOWN = 10;

/** Client correlationId when it is a valid UUID, else the server request id. */
function correlationIdOf(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null && "correlationId" in body) {
    const parsed = uuidSchema.safeParse(body.correlationId);
    if (parsed.success) return parsed.data;
  }
  return fallback;
}

/**
 * Safe validation summary: field paths and zod issue codes only. Messages and received values are
 * never echoed (they can contain user input), nor are the names of unrecognized keys.
 */
function summarize(prefix: string, issues: readonly z.core.$ZodIssue[]): string {
  const shown = issues.slice(0, MAX_ISSUES_SHOWN).map((issue) => {
    const path = [prefix, ...issue.path.map(String)].filter((part) => part !== "").join(".");
    return `${path === "" ? "(root)" : path} (${issue.code})`;
  });
  const more = issues.length > MAX_ISSUES_SHOWN ? ` and ${issues.length - MAX_ISSUES_SHOWN} more` : "";
  return `Validation failed: ${shown.join(", ")}${more}`;
}

/**
 * POST /api/commands/:operation - the only write entry for application commands. Dispatch is an
 * allow-list lookup (no generic dispatcher): the operation must match the naming pattern AND be
 * registered. Registered AFTER the security hooks, so Host/Origin/session/CSRF already passed.
 */
export function registerCommandRoutes(app: FastifyInstance, options: CommandRouteOptions): void {
  const { deps, registry, clock } = options;

  app.post<{ Params: { operation: string } }>("/api/commands/:operation", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { operation } = request.params;
    const command = registry.get(operation);
    if (command === undefined) {
      return sendError(request, reply, 404, "UNKNOWN_OPERATION", "Unknown operation");
    }

    const correlationId = correlationIdOf(request.body, request.id);
    const envelope = envelopeSchema.safeParse(request.body);
    if (!envelope.success) {
      return sendError(
        request, reply, 400, "VALIDATION_FAILED", summarize("", envelope.error.issues), false, correlationId,
      );
    }
    const payload = command.payloadSchema.safeParse(envelope.data.payload);
    if (!payload.success) {
      return sendError(
        request, reply, 400, "VALIDATION_FAILED", summarize("payload", payload.error.issues), false, correlationId,
      );
    }

    try {
      const { commandId } = envelope.data;
      // Observations that need async work run before the unit of work; a replay needs none.
      const prepared =
        command.prepare === undefined || findCommand(deps.db, commandId) !== undefined
          ? undefined
          : await command.prepare(payload.data, { db: deps.db, commandId, correlationId });
      const outcome = executeCommand(
        deps,
        command,
        { commandId, correlationId, payload: payload.data, prepared },
        clock,
      );
      reply.header(CORRELATION_HEADER, outcome.correlationId);
      if (outcome.replayed) reply.header(IDEMPOTENT_REPLAY_HEADER, "true");
      const status = outcome.result.ok ? 200 : statusForCode(outcome.result.error.code);
      return reply.code(status).send(outcome.result);
    } catch (error) {
      // Rolled back by the unit of work: nothing stored, nothing published, so a retry may execute.
      // Only a generic message leaves the server; details (and the correlationId) go to the log.
      request.log.error({ err: error, correlationId, operation }, "command failed unexpectedly");
      return sendError(
        request, reply, 500, "INTERNAL_ERROR", "Internal server error", true, correlationId,
      );
    }
  });
}
