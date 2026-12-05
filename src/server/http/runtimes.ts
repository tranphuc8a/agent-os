import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  ok,
  runtimeIdSchema,
  RUNTIMES_PATH,
  type ApiResult,
  type CapabilityReport,
  type RuntimeDescriptor,
  type RuntimeList,
} from "../../shared/contracts/index.js";
import {
  getCapabilityReport,
  getRuntimeDescriptor,
  listRuntimeDescriptors,
  type RuntimeQueryOutcome,
} from "../application/runtime/runtimeQueries.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import { sendEnvelope, sendError } from "./errors.js";

export type RuntimeRouteOptions = { db: Db; clock?: () => number };

function invalidId(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return sendError(request, reply, 400, "VALIDATION_FAILED", "Validation failed: runtimeId (invalid_format)");
}

function respond<D>(request: FastifyRequest, reply: FastifyReply, outcome: RuntimeQueryOutcome<D>): ApiResult<D> | FastifyReply {
  if (outcome.ok === false) return sendEnvelope(reply, { ...outcome.error, correlationId: request.id });
  return ok(outcome.data, []);
}

/**
 * Reads of MOD-01 (session required: the global session hook covers /api/*). They return stored
 * state and never run a runtime CLI. Writes are the named commands runtime.discover / register /
 * probe on POST /api/commands/:operation.
 */
export function registerRuntimeRoutes(app: FastifyInstance, { db, clock = Date.now }: RuntimeRouteOptions): void {
  app.get(RUNTIMES_PATH, (_request, reply): ApiResult<RuntimeList> => {
    reply.header("cache-control", "no-store");
    return ok({ runtimes: listRuntimeDescriptors(db) }, []);
  });

  app.get<{ Params: { runtimeId: string } }>(
    `${RUNTIMES_PATH}/:runtimeId`,
    (request, reply): ApiResult<RuntimeDescriptor> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = runtimeIdSchema.safeParse(request.params.runtimeId);
      if (!id.success) return invalidId(request, reply);
      return respond(request, reply, getRuntimeDescriptor(db, id.data));
    },
  );

  app.get<{ Params: { runtimeId: string } }>(
    `${RUNTIMES_PATH}/:runtimeId/capabilities`,
    (request, reply): ApiResult<CapabilityReport> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = runtimeIdSchema.safeParse(request.params.runtimeId);
      if (!id.success) return invalidId(request, reply);
      const outcome = getCapabilityReport(db, id.data, clock);
      if (outcome.ok === false) return respond(request, reply, outcome);
      return ok(outcome.data, outcome.data.evidence);
    },
  );
}

