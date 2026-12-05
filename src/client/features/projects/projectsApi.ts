import type { z } from "zod";
import {
  archiveProjectDataSchema,
  createProjectDataSchema,
  PROJECT_ARCHIVE,
  PROJECT_CREATE,
  PROJECT_SEARCH_DEFAULT_LIMIT,
  PROJECT_SEARCH_MAX_LENGTH,
  PROJECT_UPDATE,
  PROJECTS_PATH,
  projectDetailSchema,
  projectListSchema,
  updateProjectDataSchema,
  validateWorkspaceDataSchema,
  WORKSPACE_VALIDATE,
  type ArchiveProjectData,
  type ArchiveProjectInput,
  type CreateProjectData,
  type CreateProjectInput,
  type ProjectDetail,
  type ProjectLifecycle,
  type ProjectList,
  type UpdateProjectData,
  type UpdateProjectInput,
  type ValidateWorkspaceData,
} from "../../../shared/contracts/index.js";
import { COMMAND_TIMEOUT_MS, type CommandIds } from "../../api/systemApi.js";
import { createApiClient, type ApiClient, type ClientResult } from "../../api/client.js";

export type ProjectFilters = {
  q: string;
  lifecycle: ProjectLifecycle | "all";
};

export const EMPTY_FILTERS: ProjectFilters = { q: "", lifecycle: "all" };
export const LIST_LIMIT = PROJECT_SEARCH_DEFAULT_LIMIT;

export type CommandOutcome<T> = CommandIds & { result: ClientResult<T> };

export type ProjectsApiOptions = {
  /** Test seams. */
  randomUUID?: () => string;
  timeoutMs?: number;
};

export type ProjectsApi = {
  listProjects(filters: ProjectFilters, signal?: AbortSignal): Promise<ClientResult<ProjectList>>;
  getProject(projectId: string, signal?: AbortSignal): Promise<ClientResult<ProjectDetail>>;
  createProject(input: CreateProjectInput, ids?: CommandIds): Promise<CommandOutcome<CreateProjectData>>;
  updateProject(input: UpdateProjectInput, ids?: CommandIds): Promise<CommandOutcome<UpdateProjectData>>;
  archiveProject(input: ArchiveProjectInput, ids?: CommandIds): Promise<CommandOutcome<ArchiveProjectData>>;
  validateWorkspace(projectId: string, ids?: CommandIds): Promise<CommandOutcome<ValidateWorkspaceData>>;
};

/** Query string of `GET /api/projects`: empty text and the "all" lifecycle are simply omitted. */
export function listQuery(filters: ProjectFilters): string {
  const params = new URLSearchParams();
  const q = filters.q.trim().slice(0, PROJECT_SEARCH_MAX_LENGTH);
  if (q !== "") params.set("q", q);
  if (filters.lifecycle !== "all") params.set("lifecycle", filters.lifecycle);
  params.set("limit", String(LIST_LIMIT));
  return params.toString();
}

export function createProjectsApi(client: ApiClient, options: ProjectsApiOptions = {}): ProjectsApi {
  const newId = options.randomUUID ?? (() => crypto.randomUUID());
  const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;

  async function command<D extends z.ZodType>(
    operation: string,
    payload: unknown,
    schema: D,
    ids: CommandIds | undefined,
  ): Promise<CommandOutcome<z.infer<D>>> {
    const used: CommandIds = ids ?? { commandId: newId(), correlationId: newId() };
    const attempt = (): Promise<ClientResult<z.infer<D>>> =>
      client.send("POST", `/api/commands/${operation}`, schema, {
        body: { ...used, payload },
        signal: AbortSignal.timeout(timeoutMs),
      });
    let result = await attempt();
    // A network failure or timeout leaves the outcome unknown. One retry with the SAME commandId is
    // safe (the server replays the stored result if the first attempt committed); a new id never is.
    if (!result.ok && result.error.kind === "network") result = await attempt();
    return { ...used, result };
  }

  return {
    listProjects: (filters, signal) =>
      client.get(`${PROJECTS_PATH}?${listQuery(filters)}`, projectListSchema, signal === undefined ? {} : { signal }),
    getProject: (projectId, signal) =>
      client.get(
        `${PROJECTS_PATH}/${encodeURIComponent(projectId)}`,
        projectDetailSchema,
        signal === undefined ? {} : { signal },
      ),
    createProject: (input, ids) => command(PROJECT_CREATE, input, createProjectDataSchema, ids),
    updateProject: (input, ids) => command(PROJECT_UPDATE, input, updateProjectDataSchema, ids),
    archiveProject: (input, ids) => command(PROJECT_ARCHIVE, input, archiveProjectDataSchema, ids),
    validateWorkspace: (projectId, ids) =>
      command(WORKSPACE_VALIDATE, { projectId }, validateWorkspaceDataSchema, ids),
  };
}

/** Application-wide instance on the same-origin default client (shares nothing but the CSRF cache per client). */
export const projectsApi: ProjectsApi = createProjectsApi(createApiClient());
