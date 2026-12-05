import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ok,
  PROJECT_ERRORS,
  PROJECT_SEARCH_DEFAULT_LIMIT,
  PROJECTS_PATH,
  searchProjectsQuerySchema,
  type ApiResult,
  type ProjectDetail,
  type ProjectList,
} from "../../shared/contracts/index.js";
import { searchTerms } from "../domain/projects/search.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import { getLatestGrant, getLiveGrant, getProject, searchProjects } from "../infrastructure/sqlite/projectRepository.js";
import { sendError } from "./errors.js";

export type ProjectRouteOptions = { db: Db };

const MAX_ISSUES_SHOWN = 10;

/** Field paths and zod codes only: never the received values (they are user input). */
function summarize(issues: readonly z.core.$ZodIssue[]): string {
  const shown = issues
    .slice(0, MAX_ISSUES_SHOWN)
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"} (${issue.code})`);
  return `Validation failed: ${shown.join(", ")}`;
}

/**
 * Reads of MOD-03 (project.search and project detail). Registered after the security hooks, so a
 * valid session is already required. They return only stored state; they never touch the
 * filesystem, and the only filesystem path used is the workspace of an already registered project.
 */
export function registerProjectRoutes(app: FastifyInstance, { db }: ProjectRouteOptions): void {
  app.get(PROJECTS_PATH, (request, reply): ApiResult<ProjectList> | FastifyReplyLike => {
    reply.header("cache-control", "no-store");
    const query = searchProjectsQuerySchema.safeParse(request.query);
    if (!query.success) {
      return sendError(request, reply, 400, "VALIDATION_FAILED", summarize(query.error.issues));
    }
    const { q, lifecycle, limit } = query.data;
    const projects = searchProjects(db, {
      terms: q === undefined ? [] : searchTerms(q),
      ...(lifecycle === undefined ? {} : { lifecycle }),
      limit: limit ?? PROJECT_SEARCH_DEFAULT_LIMIT,
      onUnreadableRow: (projectId) => {
        request.log.warn({ projectId }, "skipping an unreadable project row");
      },
    });
    return ok({ projects }, []);
  });

  app.get<{ Params: { projectId: string } }>(
    `${PROJECTS_PATH}/:projectId`,
    (request, reply): ApiResult<ProjectDetail> | FastifyReplyLike => {
      reply.header("cache-control", "no-store");
      const id = z.uuid().safeParse(request.params.projectId);
      const project = id.success ? getProject(db, id.data) : undefined;
      if (project === undefined) {
        return sendError(request, reply, 404, PROJECT_ERRORS.PROJECT_NOT_FOUND, "Project not found");
      }
      const grant = getLiveGrant(db, project.projectId) ?? getLatestGrant(db, project.projectId);
      if (grant === undefined) throw new Error("project has no workspace grant");
      return ok({ project, grant }, []);
    },
  );
}

type FastifyReplyLike = ReturnType<typeof sendError>;
