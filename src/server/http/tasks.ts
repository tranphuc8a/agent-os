import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  listTasksQuerySchema,
  ok,
  taskDetailQuerySchema,
  taskIdSchema,
  TASKS_PATH,
  type ApiResult,
  type TaskDetail,
  type TaskList,
} from "../../shared/contracts/index.js";
import { getProjectTask, listProjectTasks } from "../application/tasks/taskQueries.js";
import type { TaskOutcome } from "../application/tasks/taskSupport.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import { sendEnvelope, sendError } from "./errors.js";

export type TaskRouteOptions = { db: Db };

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

function respond<D>(request: FastifyRequest, reply: FastifyReply, outcome: TaskOutcome<D>): ApiResult<D> | FastifyReply {
  if (outcome.ok === false) {
    return sendEnvelope(reply, { ...outcome.error, correlationId: request.id });
  }
  return ok(outcome.data, []);
}

/**
 * Reads of MOD-04 (session required: the global session hook covers /api/*). A task is only
 * reachable through the project it belongs to. Writes go through the named commands task.* on
 * POST /api/commands/:operation.
 */
export function registerTaskRoutes(app: FastifyInstance, { db }: TaskRouteOptions): void {
  app.get(TASKS_PATH, (request, reply): ApiResult<TaskList> | FastifyReply => {
    reply.header("cache-control", "no-store");
    const query = listTasksQuerySchema.safeParse(request.query);
    if (!query.success) return invalid(request, reply, query.error.issues);
    return respond(request, reply, listProjectTasks(db, query.data));
  });

  app.get<{ Params: { taskId: string } }>(
    `${TASKS_PATH}/:taskId`,
    (request, reply): ApiResult<TaskDetail> | FastifyReply => {
      reply.header("cache-control", "no-store");
      const query = taskDetailQuerySchema.safeParse(request.query);
      if (!query.success) return invalid(request, reply, query.error.issues);
      const id = taskIdSchema.safeParse(request.params.taskId);
      if (!id.success) return invalid(request, reply, id.error.issues);
      return respond(request, reply, getProjectTask(db, query.data.projectId, id.data));
    },
  );
}
