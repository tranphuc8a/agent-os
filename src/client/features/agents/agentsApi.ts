import { z } from "zod";
import {
  AGENT_COPY,
  AGENT_CREATE,
  AGENT_DELETE,
  AGENT_DISABLE,
  AGENT_ENABLE,
  AGENT_ERROR_CODES,
  AGENT_UPDATE,
  AGENTS_PATH,
  PROJECTS_PATH,
  PROJECT_SEARCH_MAX_LIMIT,
  agentCompatibilityResultSchema,
  agentConfigSchema,
  agentListSchema,
  agentSnapshotListSchema,
  projectListSchema,
  type AgentCompatibilityResult,
  type AgentConfig,
  type AgentLifecycle,
  type AgentSnapshot,
  type CopyAgentInput,
  type CreateAgentInput,
  type DeleteAgentInput,
  type Project,
  type UpdateAgentInput,
} from "../../../shared/contracts/index.js";
import { createApiClient, type ApiClient, type ClientResult } from "../../api/client.js";

export const COMMAND_TIMEOUT_MS = 10_000;
export const READ_TIMEOUT_MS = 10_000;

export type CommandIds = { commandId: string; correlationId: string };

/** Fixed Vietnamese text per MOD-02 / generic command error code. Server messages are never shown. */
export const AGENT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  [AGENT_ERROR_CODES.notFound]: "Không tìm thấy agent này; có thể nó không còn tồn tại. Hãy tải lại danh sách.",
  [AGENT_ERROR_CODES.deleted]: "Agent này đã bị xóa nên không thể thay đổi hay sao chép.",
  [AGENT_ERROR_CODES.nameTaken]:
    "Tên agent đã được một agent khác dùng (không phân biệt hoa thường). Hãy chọn tên khác.",
  [AGENT_ERROR_CODES.updateConflict]:
    "Agent đã được thay đổi ở nơi khác kể từ lần bạn tải. Chưa có gì được lưu; hãy tải lại agent rồi áp dụng lại thay đổi.",
  [AGENT_ERROR_CODES.invalidTransition]:
    "Vòng đời hiện tại của agent không cho phép thao tác này. Hãy tải lại để xem trạng thái mới nhất.",
  [AGENT_ERROR_CODES.roleRequired]: "Agent đang bật bắt buộc phải có mô tả vai trò.",
  [AGENT_ERROR_CODES.instructionsRequired]: "Agent đang bật bắt buộc phải có chỉ dẫn (instructions).",
  [AGENT_ERROR_CODES.inUseConfirmationRequired]:
    "Xóa agent đang bật cần được xác nhận rõ ràng. Chưa có gì bị xóa.",
  [AGENT_ERROR_CODES.notRunnable]: "Agent hiện không thể chạy (chưa bật hoặc thiếu cấu hình bắt buộc).",
  [AGENT_ERROR_CODES.projectUnavailable]:
    "Project mặc định không tồn tại hoặc đã được lưu trữ. Hãy chọn project khác.",
  VALIDATION_FAILED: "Dữ liệu gửi lên không hợp lệ. Hãy kiểm tra lại các trường rồi thử lại.",
  COMMAND_ID_REUSED: "Mã lệnh này đã được dùng cho nội dung khác. Hãy thử lại thao tác.",
  UNKNOWN_OPERATION: "Backend không hỗ trợ thao tác này.",
};

export type AgentResult<T> = ClientResult<T>;

export type AgentCommandOutcome = CommandIds & { result: AgentResult<AgentConfig> };

export type ListFilter = {
  /** `all` lists every agent including deleted ones (two reads); undefined hides deleted agents. */
  lifecycle?: AgentLifecycle | "all" | undefined;
  q?: string | undefined;
};

export type RequiredCapabilities = { start: boolean; output: boolean; stop: boolean };

/** Replaces the message of a known error code by its fixed Vietnamese text. */
export function localize<T>(result: ClientResult<T>): ClientResult<T> {
  if (result.ok) return result;
  const { code } = result.error;
  const fixed = code === undefined ? undefined : AGENT_ERROR_MESSAGES[code];
  return fixed === undefined ? result : { ok: false, error: { ...result.error, message: fixed } };
}

export type AgentsApiOptions = {
  randomUUID?: () => string;
  commandTimeoutMs?: number;
  readTimeoutMs?: number;
};

export type AgentsApi = {
  listAgents(filter?: ListFilter, signal?: AbortSignal): Promise<AgentResult<AgentConfig[]>>;
  getAgent(agentId: string, signal?: AbortSignal): Promise<AgentResult<AgentConfig>>;
  listSnapshots(agentId: string, signal?: AbortSignal): Promise<AgentResult<AgentSnapshot[]>>;
  checkCompatibility(
    agentId: string,
    runtimeId: string,
    required: RequiredCapabilities,
    signal?: AbortSignal,
  ): Promise<AgentResult<AgentCompatibilityResult>>;
  listProjects(signal?: AbortSignal): Promise<AgentResult<Project[]>>;
  createAgent(input: CreateAgentInput, ids?: CommandIds): Promise<AgentCommandOutcome>;
  updateAgent(input: UpdateAgentInput, ids?: CommandIds): Promise<AgentCommandOutcome>;
  copyAgent(input: CopyAgentInput, ids?: CommandIds): Promise<AgentCommandOutcome>;
  enableAgent(agentId: string, ids?: CommandIds): Promise<AgentCommandOutcome>;
  disableAgent(agentId: string, ids?: CommandIds): Promise<AgentCommandOutcome>;
  deleteAgent(input: DeleteAgentInput, ids?: CommandIds): Promise<AgentCommandOutcome>;
};

/**
 * Agent registry API on top of the typed client. Writes go through POST /api/commands/:operation
 * with fresh UUIDs; reads are GETs. Error text is always one of the fixed Vietnamese strings.
 */
export function createAgentsApi(client: ApiClient, options: AgentsApiOptions = {}): AgentsApi {
  const newId = options.randomUUID ?? (() => crypto.randomUUID());
  const commandTimeoutMs = options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS;

  const readSignal = (signal: AbortSignal | undefined): AbortSignal => {
    const timeout = AbortSignal.timeout(readTimeoutMs);
    return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  };

  async function read<D extends z.ZodType>(
    path: string,
    schema: D,
    signal: AbortSignal | undefined,
  ): Promise<AgentResult<z.infer<D>>> {
    return localize(await client.get(path, schema, { signal: readSignal(signal) }));
  }

  async function attempt(operation: string, ids: CommandIds, payload: unknown): Promise<AgentResult<AgentConfig>> {
    return localize(
      await client.send("POST", `/api/commands/${operation}`, agentConfigSchema, {
        body: { ...ids, payload },
        signal: AbortSignal.timeout(commandTimeoutMs),
      }),
    );
  }

  async function command(operation: string, payload: unknown, ids?: CommandIds): Promise<AgentCommandOutcome> {
    const used: CommandIds = ids ?? { commandId: newId(), correlationId: newId() };
    let result = await attempt(operation, used, payload);
    // A network failure or timeout leaves the outcome unknown; one retry with the SAME commandId is
    // safe because the server replays the stored result when the first attempt committed.
    if (!result.ok && result.error.kind === "network") result = await attempt(operation, used, payload);
    return { ...used, result };
  }

  const listPath = (filter: ListFilter, lifecycle: AgentLifecycle | undefined): string => {
    const params = new URLSearchParams();
    if (lifecycle !== undefined) params.set("lifecycle", lifecycle);
    const q = filter.q?.trim();
    if (q !== undefined && q !== "") params.set("q", q);
    const text = params.toString();
    return text === "" ? AGENTS_PATH : `${AGENTS_PATH}?${text}`;
  };

  const agentPath = (agentId: string): string => `${AGENTS_PATH}/${encodeURIComponent(agentId)}`;

  return {
    async listAgents(filter = {}, signal) {
      if (filter.lifecycle !== "all") {
        const result = await read(listPath(filter, filter.lifecycle), agentListSchema, signal);
        return result.ok ? { ...result, data: result.data.agents } : result;
      }
      const [live, deleted] = await Promise.all([
        read(listPath(filter, undefined), agentListSchema, signal),
        read(listPath(filter, "deleted"), agentListSchema, signal),
      ]);
      if (!live.ok) return live;
      if (!deleted.ok) return deleted;
      return { ...live, data: [...live.data.agents, ...deleted.data.agents] };
    },
    getAgent: (agentId, signal) => read(agentPath(agentId), agentConfigSchema, signal),
    async listSnapshots(agentId, signal) {
      const result = await read(`${agentPath(agentId)}/snapshots`, agentSnapshotListSchema, signal);
      return result.ok ? { ...result, data: result.data.snapshots } : result;
    },
    checkCompatibility(agentId, runtimeId, required, signal) {
      const params = new URLSearchParams({ runtimeId });
      for (const key of ["start", "output", "stop"] as const) {
        if (required[key]) params.set(key, "true");
      }
      return read(`${agentPath(agentId)}/compatibility?${params.toString()}`, agentCompatibilityResultSchema, signal);
    },
    async listProjects(signal) {
      const result = await read(`${PROJECTS_PATH}?limit=${String(PROJECT_SEARCH_MAX_LIMIT)}`, projectListSchema, signal);
      return result.ok ? { ...result, data: result.data.projects } : result;
    },
    createAgent: (input, ids) => command(AGENT_CREATE, input, ids),
    updateAgent: (input, ids) => command(AGENT_UPDATE, input, ids),
    copyAgent: (input, ids) => command(AGENT_COPY, input, ids),
    enableAgent: (agentId, ids) => command(AGENT_ENABLE, { agentId }, ids),
    disableAgent: (agentId, ids) => command(AGENT_DISABLE, { agentId }, ids),
    deleteAgent: (input, ids) => command(AGENT_DELETE, input, ids),
  };
}

export const agentsApi: AgentsApi = createAgentsApi(createApiClient());
