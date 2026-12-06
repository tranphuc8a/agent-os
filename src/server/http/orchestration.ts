import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  ORCHESTRATION_ERROR_CODES,
  RUNS_PATH,
  WORKFLOWS_PATH,
  WORKFLOW_PLAN_PATH,
  listRunControlsQuerySchema,
  listRunsQuerySchema,
  listWorkflowsQuerySchema,
  ok,
  planRequestSchema,
  runIdSchema,
  workflowIdSchema,
  type ApiResult,
  type PlanPreview,
  type RunControlList,
  type RunDetail,
  type RunList,
  type RunSnapshot,
  type WorkflowDetail,
  type WorkflowList,
  type WorkflowVersion,
} from "../../shared/contracts/index.js";
import {
  computePlan,
  listControlViews,
  listRunViews,
  listWorkflowViews,
  loadRunDetail,
  loadRunSnapshot,
  loadWorkflowDetail,
  toVersion,
} from "../application/orchestration/index.js";
import { orchestrationFailure } from "../application/orchestration/orchestrationSupport.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import { findRun, findWorkflowVersion } from "../infrastructure/sqlite/orchestrationRepository.js";
import { sendEnvelope, sendError } from "./errors.js";

export type OrchestrationRouteOptions = { db: Db };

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

const notFound = (request: FastifyRequest, reply: FastifyReply, code: string, message: string, entityId: string) => {
  const failure = orchestrationFailure(code, message, entityId);
  return sendEnvelope(reply, { ...failure.error, correlationId: request.id });
};

const versionParamSchema = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number)
  .pipe(z.number().int().min(1));

/**
 * Reads and the plan preview of MOD-07 (session required: the global session hook covers /api/*; the plan is a POST,
 * so it also needs the CSRF token). Nothing here writes: definitions and runs are created by the named commands
 * workflow.* on POST /api/commands/:operation. The plan never creates an approval, a session or a run.
 */
export function registerOrchestrationRoutes(app: FastifyInstance, { db }: OrchestrationRouteOptions): void {
  app.post(WORKFLOW_PLAN_PATH, (request, reply): ApiResult<PlanPreview> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const body = planRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(request, reply, body.error.issues);
    const computed = computePlan(db, body.data);
    if (!computed.ok) return sendEnvelope(reply, { ...computed.error, correlationId: request.id });
    return ok(computed.preview, []);
  });

  app.get(WORKFLOWS_PATH, (request, reply): ApiResult<WorkflowList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = listWorkflowsQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    return ok(listWorkflowViews(db, query.data), []);
  });

  app.get<{ Params: { workflowId: string } }>(
    `${WORKFLOWS_PATH}/:workflowId`,
    (request, reply): ApiResult<WorkflowDetail> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = workflowIdSchema.safeParse(request.params.workflowId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const detail = loadWorkflowDetail(db, id.data);
      if (detail === undefined) {
        return notFound(request, reply, ORCHESTRATION_ERROR_CODES.workflowNotFound, "Workflow not found", id.data);
      }
      return ok(detail, []);
    },
  );

  app.get<{ Params: { workflowId: string; version: string } }>(
    `${WORKFLOWS_PATH}/:workflowId/versions/:version`,
    (request, reply): ApiResult<WorkflowVersion> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = workflowIdSchema.safeParse(request.params.workflowId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const number = versionParamSchema.safeParse(request.params.version);
      if (!number.success) return invalid(request, reply, number.error.issues);
      const version = findWorkflowVersion(db, id.data, number.data);
      if (version === undefined) {
        return notFound(request, reply, ORCHESTRATION_ERROR_CODES.versionNotFound, "Workflow version not found", id.data);
      }
      return ok(toVersion(version), []);
    },
  );

  app.get(RUNS_PATH, (request, reply): ApiResult<RunList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = listRunsQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    return ok(listRunViews(db, query.data), []);
  });

  app.get<{ Params: { runId: string } }>(
    `${RUNS_PATH}/:runId`,
    (request, reply): ApiResult<RunDetail> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = runIdSchema.safeParse(request.params.runId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const detail = loadRunDetail(db, id.data);
      if (detail === undefined) return notFound(request, reply, ORCHESTRATION_ERROR_CODES.runNotFound, "Run not found", id.data);
      return ok(detail, detail.run.evidence);
    },
  );

  app.get<{ Params: { runId: string } }>(
    `${RUNS_PATH}/:runId/controls`,
    (request, reply): ApiResult<RunControlList> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = runIdSchema.safeParse(request.params.runId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const query = listRunControlsQuerySchema.safeParse(request.query);
      if (!query.success) return invalid(request, reply, query.error.issues);
      const run = findRun(db, id.data);
      if (run === undefined) return notFound(request, reply, ORCHESTRATION_ERROR_CODES.runNotFound, "Run not found", id.data);
      return ok(listControlViews(db, id.data, query.data), run.evidence);
    },
  );

  app.get<{ Params: { runId: string } }>(
    `${RUNS_PATH}/:runId/snapshot`,
    (request, reply): ApiResult<RunSnapshot> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const id = runIdSchema.safeParse(request.params.runId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      const run = findRun(db, id.data);
      const snapshot = run === undefined ? undefined : loadRunSnapshot(db, run.snapshotId);
      if (snapshot === undefined) return notFound(request, reply, ORCHESTRATION_ERROR_CODES.runNotFound, "Run not found", id.data);
      return ok(snapshot, run?.evidence ?? []);
    },
  );
}
