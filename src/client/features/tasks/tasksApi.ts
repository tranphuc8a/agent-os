import type { z } from "zod";
import {
  TASK_ADD_ACCEPTANCE_EVIDENCE,
  TASK_ADD_DEPENDENCY,
  TASK_CREATE,
  TASK_ERROR_CODES,
  TASK_LIST_MAX_LIMIT,
  TASK_SEARCH_MAX_LENGTH,
  TASK_SET_STATUS,
  TASK_UPDATE,
  TASKS_PATH,
  addDependencyDataSchema,
  addEvidenceDataSchema,
  taskDetailSchema,
  taskListSchema,
  type AcceptanceEvidenceInput,
  type AddDependencyData,
  type AddDependencyInput,
  type AddEvidenceData,
  type AgentConfig,
  type CreateTaskInput,
  type Project,
  type SetTaskStatusInput,
  type TaskDetail,
  type TaskLifecycle,
  type TaskList,
  type UpdateTaskInput,
} from "../../../shared/contracts/index.js";
import { createApiClient, type ApiClient, type ClientResult } from "../../api/client.js";
import { createAgentsApi, type CommandIds } from "../agents/agentsApi.js";

export const COMMAND_TIMEOUT_MS = 10_000;
export const READ_TIMEOUT_MS = 10_000;

/** Fixed text for "completed" being refused: the MVP deliberately gives the browser no way to tick criteria. */
export const ACCEPTANCE_EXPLANATION =
  "Task chỉ hoàn tất khi mọi tiêu chí bắt buộc có bằng chứng: cần bằng chứng đã xác minh do hệ thống ghi nhận; người dùng không tự đánh dấu được. Đây là chủ ý của phiên bản MVP, không phải lỗi.";

const PREREQUISITE_TEXT =
  "Chưa chuyển được: còn điều kiện tiên quyết chưa thỏa mãn (chưa hoàn tất, thất bại hoặc đang bị chặn). Xem mục Phụ thuộc để biết task nào đang chặn.";

/** Fixed Vietnamese text per error code. Server messages are never shown. */
export const TASK_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  [TASK_ERROR_CODES.dependencyCycle]:
    "Dependency này sẽ tạo chu trình (các task chờ nhau vòng quanh) nên bị từ chối. Chưa có gì được lưu.",
  [TASK_ERROR_CODES.prerequisiteFailed]: PREREQUISITE_TEXT,
  [TASK_ERROR_CODES.prerequisiteUnsatisfied]: PREREQUISITE_TEXT,
  [TASK_ERROR_CODES.acceptanceMissing]: `Chưa thể hoàn tất: còn tiêu chí bắt buộc chưa có bằng chứng đã xác minh. ${ACCEPTANCE_EXPLANATION}`,
  [TASK_ERROR_CODES.acceptanceUnavailable]: `Chưa thể hoàn tất: có tiêu chí bắt buộc không khả dụng hoặc không đạt. ${ACCEPTANCE_EXPLANATION}`,
  [TASK_ERROR_CODES.terminalImmutable]:
    "Task đã ở trạng thái cuối (hoàn tất, thất bại hoặc đã hủy) nên không thể thay đổi nữa.",
  [TASK_ERROR_CODES.ownerInvalid]:
    "Một agent được chọn không tồn tại hoặc đã bị xóa. Hãy chọn lại owner, contributor, reviewer.",
  [TASK_ERROR_CODES.projectInvalid]: "Project không tồn tại hoặc đã được lưu trữ nên không thể thêm hay đổi task.",
  [TASK_ERROR_CODES.notFound]: "Không tìm thấy task này; có thể nó không còn tồn tại. Hãy tải lại danh sách.",
  [TASK_ERROR_CODES.updateConflict]:
    "Task đã được thay đổi ở nơi khác kể từ lần bạn tải. Chưa có gì được lưu; hãy tải lại task rồi áp dụng lại thay đổi.",
  [TASK_ERROR_CODES.invalidTransition]:
    "Trạng thái hiện tại của task không cho phép chuyển như vậy từ giao diện. Hãy tải lại để xem trạng thái mới nhất.",
  [TASK_ERROR_CODES.rolesInvalid]: "Owner không được đồng thời là contributor hoặc reviewer.",
  [TASK_ERROR_CODES.dependencySelf]: "Một task không thể phụ thuộc vào chính nó.",
  [TASK_ERROR_CODES.dependencyCrossProject]: "Hai task của một dependency phải thuộc cùng một project.",
  [TASK_ERROR_CODES.dependencyExists]: "Dependency này đã tồn tại.",
  [TASK_ERROR_CODES.criterionNotFound]: "Không tìm thấy tiêu chí nghiệm thu này. Hãy tải lại task.",
  [TASK_ERROR_CODES.criterionFinal]: "Tiêu chí này đã ở trạng thái cuối nên không thể đổi.",
  [TASK_ERROR_CODES.evidenceLimit]: "Tiêu chí này đã đạt số lượng bằng chứng tối đa.",
  [TASK_ERROR_CODES.evidenceNotOwnerVerified]:
    "Bằng chứng từ trình duyệt không thể xác minh tiêu chí. Chỉ hệ thống ghi nhận mới xác minh được.",
  PROJECT_NOT_FOUND: "Không tìm thấy project này; có thể nó không còn tồn tại. Hãy chọn project khác.",
  VALIDATION_FAILED: "Dữ liệu gửi lên không hợp lệ. Hãy kiểm tra lại các trường rồi thử lại.",
  COMMAND_ID_REUSED: "Mã lệnh này đã được dùng cho nội dung khác. Hãy thử lại thao tác.",
  UNKNOWN_OPERATION: "Backend không hỗ trợ thao tác này.",
};

export type TaskResult<T> = ClientResult<T>;
export type TaskCommandOutcome<T> = CommandIds & { result: TaskResult<T> };

export type TaskListFilter = {
  lifecycle?: TaskLifecycle | undefined;
  q?: string | undefined;
  limit?: number | undefined;
};

/** Replaces the message of a known error code by its fixed Vietnamese text. */
export function localize<T>(result: ClientResult<T>): ClientResult<T> {
  if (result.ok) return result;
  const { code } = result.error;
  const fixed = code === undefined ? undefined : TASK_ERROR_MESSAGES[code];
  return fixed === undefined ? result : { ok: false, error: { ...result.error, message: fixed } };
}

export type TasksApiOptions = {
  randomUUID?: () => string;
  commandTimeoutMs?: number;
  readTimeoutMs?: number;
};

export type TasksApi = {
  listProjects(signal?: AbortSignal): Promise<TaskResult<Project[]>>;
  /** Every agent including deleted ones, so a task keeps showing the name of an agent that was later deleted. */
  listAgents(signal?: AbortSignal): Promise<TaskResult<AgentConfig[]>>;
  listTasks(projectId: string, filter?: TaskListFilter, signal?: AbortSignal): Promise<TaskResult<TaskList>>;
  getTask(projectId: string, taskId: string, signal?: AbortSignal): Promise<TaskResult<TaskDetail>>;
  createTask(input: CreateTaskInput, ids?: CommandIds): Promise<TaskCommandOutcome<TaskDetail>>;
  updateTask(input: UpdateTaskInput, ids?: CommandIds): Promise<TaskCommandOutcome<TaskDetail>>;
  setStatus(input: SetTaskStatusInput, ids?: CommandIds): Promise<TaskCommandOutcome<TaskDetail>>;
  addDependency(input: AddDependencyInput, ids?: CommandIds): Promise<TaskCommandOutcome<AddDependencyData>>;
  addEvidence(input: AcceptanceEvidenceInput, ids?: CommandIds): Promise<TaskCommandOutcome<AddEvidenceData>>;
};

/** Query string of `GET /api/tasks`: empty text and an unset lifecycle are omitted. */
export function listQuery(projectId: string, filter: TaskListFilter): string {
  const params = new URLSearchParams({ projectId });
  if (filter.lifecycle !== undefined) params.set("lifecycle", filter.lifecycle);
  const q = filter.q?.trim().slice(0, TASK_SEARCH_MAX_LENGTH);
  if (q !== undefined && q !== "") params.set("q", q);
  if (filter.limit !== undefined) params.set("limit", String(Math.min(Math.max(1, filter.limit), TASK_LIST_MAX_LIMIT)));
  return params.toString();
}

/**
 * MOD-04 API on top of the typed client. Writes go through POST /api/commands/:operation with fresh
 * UUIDs (one retry with the SAME commandId after a network failure); reads are GETs that always
 * carry the projectId. Error text is always one of the fixed Vietnamese strings.
 */
export function createTasksApi(client: ApiClient, options: TasksApiOptions = {}): TasksApi {
  const newId = options.randomUUID ?? (() => crypto.randomUUID());
  const commandTimeoutMs = options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS;
  const agents = createAgentsApi(client, options);

  const readSignal = (signal: AbortSignal | undefined): AbortSignal => {
    const timeout = AbortSignal.timeout(readTimeoutMs);
    return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  };

  async function read<D extends z.ZodType>(
    path: string,
    schema: D,
    signal: AbortSignal | undefined,
  ): Promise<TaskResult<z.infer<D>>> {
    return localize(await client.get(path, schema, { signal: readSignal(signal) }));
  }

  async function attempt<D extends z.ZodType>(
    operation: string,
    ids: CommandIds,
    payload: unknown,
    schema: D,
  ): Promise<TaskResult<z.infer<D>>> {
    return localize(
      await client.send("POST", `/api/commands/${operation}`, schema, {
        body: { ...ids, payload },
        signal: AbortSignal.timeout(commandTimeoutMs),
      }),
    );
  }

  async function command<D extends z.ZodType>(
    operation: string,
    payload: unknown,
    schema: D,
    ids: CommandIds | undefined,
  ): Promise<TaskCommandOutcome<z.infer<D>>> {
    const used: CommandIds = ids ?? { commandId: newId(), correlationId: newId() };
    let result = await attempt(operation, used, payload, schema);
    // A network failure leaves the outcome unknown; one retry with the SAME commandId is safe
    // because the server replays the stored result when the first attempt committed.
    if (!result.ok && result.error.kind === "network") result = await attempt(operation, used, payload, schema);
    return { ...used, result };
  }

  return {
    listProjects: (signal) => agents.listProjects(signal),
    listAgents: (signal) => agents.listAgents({ lifecycle: "all" }, signal),
    listTasks: (projectId, filter = {}, signal) =>
      read(`${TASKS_PATH}?${listQuery(projectId, filter)}`, taskListSchema, signal),
    getTask: (projectId, taskId, signal) =>
      read(
        `${TASKS_PATH}/${encodeURIComponent(taskId)}?${new URLSearchParams({ projectId }).toString()}`,
        taskDetailSchema,
        signal,
      ),
    createTask: (input, ids) => command(TASK_CREATE, input, taskDetailSchema, ids),
    updateTask: (input, ids) => command(TASK_UPDATE, input, taskDetailSchema, ids),
    setStatus: (input, ids) => command(TASK_SET_STATUS, input, taskDetailSchema, ids),
    addDependency: (input, ids) => command(TASK_ADD_DEPENDENCY, input, addDependencyDataSchema, ids),
    addEvidence: (input, ids) => command(TASK_ADD_ACCEPTANCE_EVIDENCE, input, addEvidenceDataSchema, ids),
  };
}

export const tasksApi: TasksApi = createTasksApi(createApiClient());
