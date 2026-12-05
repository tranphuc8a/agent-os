import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AGENT_ERROR_CODES,
  AGENTS_PATH,
  agentCompatibilityRequestSchema,
  agentIdSchema,
  agentListQuerySchema,
  ok,
  type ApiResult,
  type AgentCompatibilityResult,
  type AgentConfig,
  type AgentList,
  type AgentSnapshotList,
} from "../../shared/contracts/index.js";
import {
  checkAgentCompatibility,
  getAgentConfig,
  listAgentConfigs,
  listAgentSnapshotsOf,
} from "../application/agents/agentQueries.js";
import type { AgentOutcome } from "../application/agents/agentSupport.js";
import {
  createUnknownCapabilityReader,
  type RuntimeCapabilityReader,
} from "../application/agents/runtimeCapabilityReader.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import { sendError } from "./errors.js";

export type AgentRouteOptions = {
  db: Db;
  /** Defaults to a reader that reports every capability as unknown (MOD-01 not integrated yet). */
  capabilityReader?: RuntimeCapabilityReader;
  clock?: () => number;
};

const MAX_ISSUES_SHOWN = 10;
const booleanFlag = z.enum(["true", "false"]).transform((value) => value === "true");
const compatibilityQuerySchema = z.strictObject({
  runtimeId: z.string(),
  start: booleanFlag.optional(),
  output: booleanFlag.optional(),
  stop: booleanFlag.optional(),
});

/** Field paths and zod issue codes only; received values and messages are never echoed. */
function summarize(issues: readonly z.core.$ZodIssue[]): string {
  const shown = issues.slice(0, MAX_ISSUES_SHOWN).map((issue) => {
    const path = issue.path.map(String).join(".");
    return `${path === "" ? "(root)" : path} (${issue.code})`;
  });
  const more = issues.length > MAX_ISSUES_SHOWN ? ` and ${issues.length - MAX_ISSUES_SHOWN} more` : "";
  return `Validation failed: ${shown.join(", ")}${more}`;
}

const invalid = (request: FastifyRequest, reply: FastifyReply, issues: readonly z.core.$ZodIssue[]) =>
  sendError(request, reply, 400, "VALIDATION_FAILED", summarize(issues));

function respond<D>(request: FastifyRequest, reply: FastifyReply, outcome: AgentOutcome<D>): ApiResult<D> | FastifyReply {
  if (outcome.ok === false) {
    const { error } = outcome;
    const status = error.code === AGENT_ERROR_CODES.notFound ? 404 : 422;
    return sendError(request, reply, status, error.code, error.message, false);
  }
  return ok(outcome.data, []);
}

/**
 * Read side of MOD-02 (session required: the global session hook covers /api/*). Writes go through
 * the named commands agent.* on POST /api/commands/:operation.
 */
export function registerAgentRoutes(app: FastifyInstance, options: AgentRouteOptions): void {
  const { db, clock = Date.now } = options;
  const reader = options.capabilityReader ?? createUnknownCapabilityReader(clock);

  app.get(AGENTS_PATH, (request, reply): ApiResult<AgentList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = agentListQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    return ok({ agents: listAgentConfigs(db, query.data) }, []);
  });

  app.get<{ Params: { agentId: string } }>(
    `${AGENTS_PATH}/:agentId`,
    (request, reply): ApiResult<AgentConfig> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = agentIdSchema.safeParse(request.params.agentId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      return respond(request, reply, getAgentConfig(db, id.data));
    },
  );

  app.get<{ Params: { agentId: string } }>(
    `${AGENTS_PATH}/:agentId/snapshots`,
    (request, reply): ApiResult<AgentSnapshotList> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = agentIdSchema.safeParse(request.params.agentId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const outcome = listAgentSnapshotsOf(db, id.data);
      return respond(request, reply, outcome.ok ? { ok: true, data: { snapshots: outcome.data } } : outcome);
    },
  );

  app.get<{ Params: { agentId: string } }>(
    `${AGENTS_PATH}/:agentId/compatibility`,
    (request, reply): ApiResult<AgentCompatibilityResult> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const query = compatibilityQuerySchema.safeParse(request.query);
      if (!query.success) return invalid(request, reply, query.error.issues);
      const { runtimeId, ...flags } = query.data;
      const parsed = agentCompatibilityRequestSchema.safeParse({
        agentId: request.params.agentId,
        runtimeId,
        requiredCapabilities: flags,
      });
      if (!parsed.success) return invalid(request, reply, parsed.error.issues);
      const outcome = checkAgentCompatibility(db, reader, parsed.data, clock);
      if (!outcome.ok) return respond(request, reply, outcome);
      return ok(outcome.data, outcome.data.evidence);
    },
  );
}
