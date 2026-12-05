import { z } from "zod";
import {
  RUNTIMES_PATH,
  SESSION_ARCHIVE,
  SESSION_CONTINUE,
  SESSION_OUTPUT_PAGE_MAX_LIMIT,
  SESSION_RENAME,
  SESSION_START,
  SESSION_STOP,
  SESSIONS_PATH,
  runtimeListSchema,
  sessionListSchema,
  sessionOutputPageSchema,
  sessionSchema,
  type AgentConfig,
  type Project,
  type RuntimeDescriptor,
  type Session,
  type SessionLifecycle,
  type SessionList,
  type SessionOutputPage,
  type StartSessionPayload,
  type TaskView,
} from "../../../shared/contracts/index.js";
import { createApiClient, type ApiClient, type ClientResult } from "../../api/client.js";
import { createTasksApi, type TasksApi } from "../tasks/tasksApi.js";
import { newCommandIds, type CommandIds, type CommandOutcome } from "../runtime/runtimeApi.js";
import { SESSION_ERROR_MESSAGES, SESSION_LIST_LIMIT } from "./sessionsView.js";

/** Stop waits for the runtime to confirm termination (up to a few seconds), so commands get a long timeout. */
export const COMMAND_TIMEOUT_MS = 60_000;
export const READ_TIMEOUT_MS = 10_000;

export type SessionFilters = { lifecycle?: SessionLifecycle | undefined; projectId?: string | undefined };

export type SessionsApi = {
  listSessions(filters: SessionFilters, cursor?: string, signal?: AbortSignal): Promise<ClientResult<SessionList>>;
  getSession(sessionId: string, signal?: AbortSignal): Promise<ClientResult<Session>>;
  readOutput(sessionId: string, after: number, limit: number, signal?: AbortSignal): Promise<ClientResult<SessionOutputPage>>;
  listRuntimes(signal?: AbortSignal): Promise<ClientResult<RuntimeDescriptor[]>>;
  listProjects(signal?: AbortSignal): Promise<ClientResult<Project[]>>;
  listAgents(signal?: AbortSignal): Promise<ClientResult<AgentConfig[]>>;
  listTasks(projectId: string, signal?: AbortSignal): Promise<ClientResult<TaskView[]>>;
  startSession(payload: StartSessionPayload, ids?: CommandIds): Promise<CommandOutcome<Session>>;
  continueSession(sessionId: string, message: string, ids?: CommandIds): Promise<CommandOutcome<Session>>;
  stopSession(sessionId: string, ids?: CommandIds): Promise<CommandOutcome<Session>>;
  renameSession(sessionId: string, name: string, ids?: CommandIds): Promise<CommandOutcome<Session>>;
  archiveSession(sessionId: string, ids?: CommandIds): Promise<CommandOutcome<Session>>;
};

export type SessionsApiOptions = {
  randomUUID?: () => string;
  commandTimeoutMs?: number;
  readTimeoutMs?: number;
  tasks?: TasksApi;
};

/** Replaces the message of a known error code by its fixed Vietnamese text. */
export function localize<T>(result: ClientResult<T>): ClientResult<T> {
  if (result.ok) return result;
  const { code } = result.error;
  const fixed = code === undefined ? undefined : SESSION_ERROR_MESSAGES[code];
  return fixed === undefined ? result : { ok: false, error: { ...result.error, message: fixed } };
}

/** Query string of `GET /api/sessions`: unset filters are omitted. */
export function listQuery(filters: SessionFilters, cursor: string | undefined): string {
  const params = new URLSearchParams();
  if (filters.lifecycle !== undefined) params.set("lifecycle", filters.lifecycle);
  if (filters.projectId !== undefined && filters.projectId !== "") params.set("projectId", filters.projectId);
  if (cursor !== undefined) params.set("cursor", cursor);
  params.set("limit", String(SESSION_LIST_LIMIT));
  return params.toString();
}

export function outputQuery(after: number, limit: number): string {
  const params = new URLSearchParams({
    after: String(Math.max(0, Math.floor(after))),
    limit: String(Math.min(Math.max(1, Math.floor(limit)), SESSION_OUTPUT_PAGE_MAX_LIMIT)),
  });
  return params.toString();
}

/**
 * MOD-05 API on top of the typed client. Reads are GETs of stored state; writes go through
 * POST /api/commands/:operation with caller-supplied (or fresh) ids. A command is never retried here:
 * a lost reply is reconciled by the caller re-sending the SAME ids (the backend replays the stored result).
 */
export function createSessionsApi(client: ApiClient, options: SessionsApiOptions = {}): SessionsApi {
  const newId = options.randomUUID ?? (() => crypto.randomUUID());
  const commandTimeoutMs = options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS;
  const tasks = options.tasks ?? createTasksApi(client, options);

  const readSignal = (signal: AbortSignal | undefined): AbortSignal => {
    const timeout = AbortSignal.timeout(readTimeoutMs);
    return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  };

  async function read<D extends z.ZodType>(
    path: string,
    schema: D,
    signal: AbortSignal | undefined,
  ): Promise<ClientResult<z.infer<D>>> {
    return localize(await client.get(path, schema, { signal: readSignal(signal) }));
  }

  async function command(operation: string, payload: unknown, ids: CommandIds | undefined): Promise<CommandOutcome<Session>> {
    const used = ids ?? newCommandIds(newId);
    const result = localize(
      await client.send("POST", `/api/commands/${operation}`, sessionSchema, {
        body: { ...used, payload },
        signal: AbortSignal.timeout(commandTimeoutMs),
      }),
    );
    return { ...used, result };
  }

  const sessionPath = (sessionId: string): string => `${SESSIONS_PATH}/${encodeURIComponent(sessionId)}`;

  return {
    listSessions: (filters, cursor, signal) =>
      read(`${SESSIONS_PATH}?${listQuery(filters, cursor)}`, sessionListSchema, signal),
    getSession: (sessionId, signal) => read(sessionPath(sessionId), sessionSchema, signal),
    readOutput: (sessionId, after, limit, signal) =>
      read(`${sessionPath(sessionId)}/output?${outputQuery(after, limit)}`, sessionOutputPageSchema, signal),
    async listRuntimes(signal) {
      const result = await read(RUNTIMES_PATH, runtimeListSchema, signal);
      return result.ok ? { ...result, data: result.data.runtimes } : result;
    },
    listProjects: (signal) => tasks.listProjects(signal),
    listAgents: (signal) => tasks.listAgents(signal),
    async listTasks(projectId, signal) {
      const result = await tasks.listTasks(projectId, {}, signal);
      return result.ok ? { ...result, data: result.data.tasks } : result;
    },
    startSession: (payload, ids) => command(SESSION_START, payload, ids),
    continueSession: (sessionId, message, ids) => command(SESSION_CONTINUE, { sessionId, message }, ids),
    stopSession: (sessionId, ids) => command(SESSION_STOP, { sessionId }, ids),
    renameSession: (sessionId, name, ids) => command(SESSION_RENAME, { sessionId, name }, ids),
    archiveSession: (sessionId, ids) => command(SESSION_ARCHIVE, { sessionId }, ids),
  };
}

export const sessionsApi: SessionsApi = createSessionsApi(createApiClient());
