import {
  BROWSER_EVIDENCE_SOURCE,
  CRITERION_DESCRIPTION_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_ERROR_CODES,
  TASK_EVENT_SOURCE,
  TASK_EVENT_TYPES,
  TASK_LIFECYCLES,
  TASK_MAX_CRITERIA,
  TASK_MAX_ROLE_AGENTS,
  TASK_REASON_MAX_LENGTH,
  TASK_TERMINAL_LIFECYCLES,
  TASK_TITLE_MAX_LENGTH,
  AGENT_EVENT_TYPES,
  PROJECT_EVENT_TYPES,
  createTaskInputSchema,
  taskReasonSchema,
  updateTaskInputSchema,
  type AcceptanceCriterion,
  type AgentConfig,
  type CreateTaskInput,
  type CriterionLifecycle,
  type Dependency,
  type DependencyLifecycle,
  type EvidenceRef,
  type Task,
  type TaskLifecycle,
  type TaskView,
  type TaskPriority,
  type TaskStatusSource,
  type UpdateTaskInput,
} from "../../../shared/contracts/index.js";

export { formatDateTime, shortId } from "../agents/agentsView.js";
import { shortId } from "../agents/agentsView.js";

export type Tone = "ok" | "bad" | "wait" | "todo";
export type StatusView = { label: string; icon: string; tone: Tone };

const TASK_LIFECYCLE_VIEWS: Readonly<Record<TaskLifecycle, StatusView>> = {
  pending: { label: "Chờ xử lý", icon: "◇", tone: "todo" },
  blocked: { label: "Bị chặn", icon: "⊘", tone: "bad" },
  running: { label: "Đang chạy", icon: "▶", tone: "ok" },
  waiting: { label: "Đang chờ", icon: "‖", tone: "wait" },
  failed: { label: "Thất bại", icon: "✕", tone: "bad" },
  completed: { label: "Hoàn tất", icon: "✓", tone: "ok" },
  cancelled: { label: "Đã hủy", icon: "■", tone: "wait" },
};

export const describeTaskLifecycle = (lifecycle: TaskLifecycle): StatusView => TASK_LIFECYCLE_VIEWS[lifecycle];

export const isTerminalTask = (lifecycle: TaskLifecycle): boolean => TASK_TERMINAL_LIFECYCLES.includes(lifecycle);

const DEPENDENCY_VIEWS: Readonly<Record<DependencyLifecycle, StatusView>> = {
  satisfied: { label: "Đã thỏa mãn", icon: "✓", tone: "ok" },
  unsatisfied: { label: "Chưa thỏa mãn", icon: "◇", tone: "todo" },
  failed: { label: "Tiên quyết thất bại", icon: "✕", tone: "bad" },
  blocked: { label: "Tiên quyết bị chặn", icon: "⊘", tone: "bad" },
};

export const describeDependencyLifecycle = (lifecycle: DependencyLifecycle): StatusView => DEPENDENCY_VIEWS[lifecycle];

const CRITERION_VIEWS: Readonly<Record<CriterionLifecycle, StatusView>> = {
  pending: { label: "Chưa xác minh", icon: "◇", tone: "todo" },
  verified: { label: "Đã xác minh", icon: "✓", tone: "ok" },
  failed: { label: "Không đạt", icon: "✕", tone: "bad" },
  unavailable: { label: "Không khả dụng", icon: "⊘", tone: "wait" },
};

export const describeCriterion = (lifecycle: CriterionLifecycle): StatusView => CRITERION_VIEWS[lifecycle];

export const PRIORITY_LABELS: Readonly<Record<TaskPriority, string>> = {
  high: "Cao",
  medium: "Trung bình",
  low: "Thấp",
};
export const PRIORITIES: readonly TaskPriority[] = ["high", "medium", "low"];

export const STATUS_SOURCE_LABELS: Readonly<Record<TaskStatusSource, string>> = {
  user: "Người dùng",
  dependency: "Đánh giá phụ thuộc",
  execution: "Thực thi",
  recovery: "Khôi phục",
};

export const USER_CLAIM_LABEL = "Người dùng tuyên bố — chưa xác minh";

export type EvidenceView = { label: string; tone: Tone; icon: string; sourceLabel: string };

/**
 * Evidence from the browser (source `user.claimed`) is NEVER presented as verified, whatever status
 * it carries; only evidence from another source with status `verified` reads as verified.
 */
export function describeEvidence(evidence: EvidenceRef): EvidenceView {
  if (evidence.source === BROWSER_EVIDENCE_SOURCE) {
    return { label: USER_CLAIM_LABEL, tone: "todo", icon: "◇", sourceLabel: "người dùng" };
  }
  switch (evidence.status) {
    case "verified":
      return { label: "Đã xác minh", tone: "ok", icon: "✓", sourceLabel: evidence.source };
    case "pending":
      return { label: "Đang chờ xác minh", tone: "todo", icon: "◇", sourceLabel: evidence.source };
    case "unknown":
      return { label: "Chưa rõ", tone: "wait", icon: "?", sourceLabel: evidence.source };
  }
}

export const LIFECYCLE_FILTERS: readonly { value: TaskLifecycle | "all"; label: string }[] = [
  { value: "all", label: "Tất cả trạng thái" },
  ...TASK_LIFECYCLES.map((value) => ({ value, label: describeTaskLifecycle(value).label })),
];

export function isLifecycleFilterValue(value: string): value is TaskLifecycle | "all" {
  return LIFECYCLE_FILTERS.some((option) => option.value === value);
}

export const LIMIT_OPTIONS: readonly number[] = [50, 100, 500, 1000];
export const DEFAULT_LIMIT = 500;

export function isLimitOption(value: number): boolean {
  return LIMIT_OPTIONS.includes(value);
}

/**
 * Targets the browser may request. `failed` and `blocked` are reserved for execution and dependency
 * evaluation; terminal tasks (completed, failed, cancelled) accept nothing.
 */
const BROWSER_TARGETS: Readonly<Record<TaskLifecycle, readonly TaskLifecycle[]>> = {
  pending: ["running", "waiting", "cancelled"],
  blocked: ["pending", "waiting", "cancelled"],
  running: ["waiting", "completed", "cancelled"],
  waiting: ["running", "cancelled"],
  failed: [],
  completed: [],
  cancelled: [],
};

export const browserTargets = (from: TaskLifecycle): readonly TaskLifecycle[] => BROWSER_TARGETS[from];

export function transitionLabel(from: TaskLifecycle, to: TaskLifecycle): string {
  switch (to) {
    case "running":
      return from === "waiting" ? "Tiếp tục chạy" : "Đánh dấu đang chạy";
    case "waiting":
      return "Chuyển sang chờ";
    case "pending":
      return "Đưa về chờ xử lý";
    case "completed":
      return "Hoàn tất…";
    case "cancelled":
      return "Hủy task…";
    case "blocked":
    case "failed":
      return describeTaskLifecycle(to).label;
  }
}

/** Targets that end the task for good and so ask for confirmation first (UI-005). */
export const needsConfirmation = (to: TaskLifecycle): boolean => isTerminalTask(to);

export function confirmationLines(to: TaskLifecycle): string[] {
  if (to === "cancelled") {
    return [
      "Task chuyển sang trạng thái cuối “Đã hủy”: sau đó không sửa, không đổi trạng thái và không thêm dependency hay bằng chứng được nữa.",
      "Các task đang phụ thuộc vào task này sẽ được đánh giá lại và có thể bị chặn.",
    ];
  }
  return [
    "Task chuyển sang trạng thái cuối “Hoàn tất” chỉ khi mọi tiêu chí bắt buộc có bằng chứng đã xác minh do hệ thống ghi nhận.",
    "Nếu chưa đủ bằng chứng, backend sẽ từ chối và task giữ nguyên trạng thái.",
  ];
}

export type StatusPayloadResult =
  | { ok: true; value: { taskId: string; status: TaskLifecycle; expectedUpdatedAt: string; reason?: string } }
  | { ok: false; error: string };

export const REASON_ERROR_TEXT = `Lý do không hợp lệ: tối đa ${String(TASK_REASON_MAX_LENGTH)} ký tự và không chứa ký tự điều khiển.`;

export function buildStatusInput(task: Task, to: TaskLifecycle, reasonText: string): StatusPayloadResult {
  if (!browserTargets(task.lifecycle).includes(to)) {
    return { ok: false, error: "Chuyển trạng thái này không được phép từ giao diện." };
  }
  const reason = reasonText.trim();
  if (reason !== "" && !taskReasonSchema.safeParse(reason).success) return { ok: false, error: REASON_ERROR_TEXT };
  return {
    ok: true,
    value: {
      taskId: task.taskId,
      status: to,
      expectedUpdatedAt: task.updatedAt,
      ...(reason === "" ? {} : { reason }),
    },
  };
}

export const MAX_REASON_LENGTH = TASK_REASON_MAX_LENGTH;

// ---------------------------------------------------------------- agents and roles

export type AgentName = { id: string; label: string; known: boolean };

export function agentIndex(agents: readonly AgentConfig[]): ReadonlyMap<string, AgentConfig> {
  return new Map(agents.map((agent) => [agent.agentId, agent]));
}

export function resolveAgent(id: string, index: ReadonlyMap<string, AgentConfig>): AgentName {
  const agent = index.get(id);
  if (agent === undefined) return { id, label: `Agent không còn trong danh sách (mã ${id})`, known: false };
  return { id, label: agent.lifecycle === "deleted" ? `${agent.name} (đã xóa)` : agent.name, known: true };
}

export type RoleKey = "owner" | "contributor" | "reviewer";
export type RoleGroup = { role: RoleKey; label: string; agents: AgentName[] };

export const ROLE_LABELS: Readonly<Record<RoleKey, string>> = {
  owner: "Owner",
  contributor: "Contributor",
  reviewer: "Reviewer",
};

/** Owner, contributors and reviewers as three separate groups (TK-005); never merged into one list. */
export function roleGroups(task: Task, index: ReadonlyMap<string, AgentConfig>): RoleGroup[] {
  return [
    {
      role: "owner",
      label: ROLE_LABELS.owner,
      agents: task.ownerAgentId === undefined ? [] : [resolveAgent(task.ownerAgentId, index)],
    },
    { role: "contributor", label: ROLE_LABELS.contributor, agents: task.contributorAgentIds.map((id) => resolveAgent(id, index)) },
    { role: "reviewer", label: ROLE_LABELS.reviewer, agents: task.reviewerAgentIds.map((id) => resolveAgent(id, index)) },
  ];
}

export type AgentOption = { agentId: string; label: string; disabled: boolean };

const AGENT_STATE_LABELS: Readonly<Record<AgentConfig["lifecycle"], string>> = {
  draft: " (bản nháp)",
  active: "",
  disabled: " (đã tắt)",
  deleted: " (đã xóa, không chọn được)",
};

/** Deleted agents cannot be assigned; one already assigned stays listed so it can be removed. */
export function agentOptions(agents: readonly AgentConfig[], selected: readonly string[]): AgentOption[] {
  const options = agents.map((agent) => ({
    agentId: agent.agentId,
    label: `${agent.name}${AGENT_STATE_LABELS[agent.lifecycle]}`,
    disabled: agent.lifecycle === "deleted" && !selected.includes(agent.agentId),
  }));
  for (const id of selected) {
    if (!agents.some((agent) => agent.agentId === id)) {
      options.unshift({ agentId: id, label: `Agent không còn trong danh sách (mã ${shortId(id)})`, disabled: false });
    }
  }
  return options;
}

// ---------------------------------------------------------------- criteria and dependencies

export type CriteriaCount = { verified: number; total: number; requiredPending: number };

export function criteriaCount(criteria: readonly AcceptanceCriterion[], taskId: string): CriteriaCount {
  const own = criteria.filter((criterion) => criterion.taskId === taskId);
  return {
    verified: own.filter((criterion) => criterion.lifecycle === "verified").length,
    total: own.length,
    requiredPending: own.filter((criterion) => criterion.required && criterion.lifecycle !== "verified").length,
  };
}

export const criteriaText = (count: CriteriaCount): string =>
  count.total === 0 ? "Chưa có tiêu chí" : `${String(count.verified)}/${String(count.total)} tiêu chí đã xác minh`;

/** Vietnamese reason built from the structured fields; the server's English `reason` text is not shown. */
export function dependencyReason(dependency: Dependency): string {
  const state = describeTaskLifecycle(dependency.predecessorLifecycle).label.toLowerCase();
  switch (dependency.lifecycle) {
    case "satisfied":
      return `«${dependency.predecessorTitle}» đã hoàn tất.`;
    case "unsatisfied":
      return `«${dependency.predecessorTitle}» chưa hoàn tất (đang ở trạng thái “${state}”).`;
    case "failed":
      return `«${dependency.predecessorTitle}» đã thất bại nên task này không chạy được.`;
    case "blocked":
      return `«${dependency.predecessorTitle}» đang bị chặn (trạng thái “${state}”) nên task này chưa chạy được.`;
  }
}

export type DependencySummary = { total: number; satisfied: number; open: Dependency[] };

export function dependencySummary(taskId: string, dependencies: readonly Dependency[]): DependencySummary {
  const own = dependencies.filter((dependency) => dependency.successorTaskId === taskId);
  return {
    total: own.length,
    satisfied: own.filter((dependency) => dependency.lifecycle === "satisfied").length,
    open: own.filter((dependency) => dependency.lifecycle !== "satisfied"),
  };
}

export const dependencySummaryText = (summary: DependencySummary): string =>
  summary.total === 0 ? "Không có điều kiện tiên quyết" : `${String(summary.satisfied)}/${String(summary.total)} tiên quyết đã thỏa mãn`;

export const dispatchText = (eligible: boolean): string =>
  eligible ? "Đủ điều kiện điều phối" : "Chưa đủ điều kiện điều phối";

type Edge = { predecessorTaskId: string; successorTaskId: string };

/**
 * Path of the cycle a new dependency "predecessor must finish before successor" would close, as task
 * ids following the dependency direction: [predecessor, successor, ..., predecessor]. A cycle exists
 * exactly when the successor already (transitively) leads to the predecessor. null: no cycle.
 */
export function findCyclePath(edges: readonly Edge[], predecessorId: string, successorId: string): string[] | null {
  if (predecessorId === successorId) return [predecessorId, predecessorId];
  const next = new Map<string, string[]>();
  for (const edge of edges) next.set(edge.predecessorTaskId, [...(next.get(edge.predecessorTaskId) ?? []), edge.successorTaskId]);
  const parent = new Map<string, string>([[successorId, successorId]]);
  const queue = [successorId];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    if (current === undefined) continue;
    for (const follower of next.get(current) ?? []) {
      if (parent.has(follower)) continue;
      parent.set(follower, current);
      if (follower === predecessorId) {
        const chain = [predecessorId];
        let node = predecessorId;
        while (node !== successorId) {
          const before = parent.get(node);
          if (before === undefined) return null;
          chain.unshift(before);
          node = before;
        }
        return [predecessorId, ...chain];
      }
      queue.push(follower);
    }
  }
  return null;
}

export function cycleText(path: readonly string[], titleOf: (taskId: string) => string): string {
  return path.map((id) => `«${titleOf(id)}»`).join(" → ");
}

export const CYCLE_NOTE = "Mũi tên nghĩa là “phải xong trước”.";
export const GRAPH_UNAVAILABLE_TEXT =
  "Chưa tải được toàn bộ đồ thị dependency của project nên không vẽ được đường chu trình.";

type FailedCall = { code?: string | undefined; message: string; kind: string };

/**
 * Text for a refused `task.addDependency`. The server's cycle error carries no path for the client,
 * so the path is computed from the dependency graph the page already holds.
 */
export function dependencyFailureText(
  error: FailedCall,
  context: {
    edges: readonly Edge[];
    graphLoaded: boolean;
    predecessorId: string;
    successorId: string;
    titleOf: (taskId: string) => string;
  },
): string {
  if (error.code === TASK_ERROR_CODES.dependencyCycle) {
    if (!context.graphLoaded) return `${error.message} ${GRAPH_UNAVAILABLE_TEXT}`;
    const path = findCyclePath(context.edges, context.predecessorId, context.successorId);
    return path === null
      ? error.message
      : `${error.message} Chu trình: ${cycleText(path, context.titleOf)}. ${CYCLE_NOTE}`;
  }
  const unknown = error.kind === "network" ? " Kết quả chưa xác định; hãy tải lại task trước khi thử lại." : "";
  return `${error.message}${unknown}`;
}

export type TitleLookup = (taskId: string) => string;

export function titleLookup(tasks: readonly { taskId: string; title: string }[]): TitleLookup {
  const titles = new Map(tasks.map((task) => [task.taskId, task.title]));
  return (taskId) => titles.get(taskId) ?? `task ${shortId(taskId)}`;
}

export type TreeNode = { taskId: string; dependency: Dependency | undefined; repeated: boolean; children: TreeNode[] };

/**
 * Dependency map as a forest: roots are tasks with no prerequisite that have dependents; children are
 * the tasks that wait for their parent. A task reachable from several parents is expanded once and
 * marked `repeated` elsewhere, so the tree stays finite and readable.
 */
export function dependencyForest(
  tasks: readonly { taskId: string }[],
  dependencies: readonly Dependency[],
): TreeNode[] {
  const known = new Set(tasks.map((task) => task.taskId));
  const edges = dependencies.filter(
    (dependency) => known.has(dependency.predecessorTaskId) && known.has(dependency.successorTaskId),
  );
  const followers = new Map<string, Dependency[]>();
  const hasPredecessor = new Set<string>();
  for (const edge of edges) {
    followers.set(edge.predecessorTaskId, [...(followers.get(edge.predecessorTaskId) ?? []), edge]);
    hasPredecessor.add(edge.successorTaskId);
  }
  const expanded = new Set<string>();
  const build = (taskId: string, dependency: Dependency | undefined, path: ReadonlySet<string>): TreeNode => {
    if (expanded.has(taskId) || path.has(taskId)) return { taskId, dependency, repeated: true, children: [] };
    expanded.add(taskId);
    const nextPath = new Set(path).add(taskId);
    return {
      taskId,
      dependency,
      repeated: false,
      children: (followers.get(taskId) ?? []).map((edge) => build(edge.successorTaskId, edge, nextPath)),
    };
  };
  const roots = tasks
    .filter((task) => followers.has(task.taskId) && !hasPredecessor.has(task.taskId))
    .map((task) => build(task.taskId, undefined, new Set()));
  const leftovers = tasks
    .filter((task) => followers.has(task.taskId) && !expanded.has(task.taskId))
    .map((task) => build(task.taskId, undefined, new Set()));
  return [...roots, ...leftovers];
}

// ---------------------------------------------------------------- form

export type TaskFormField =
  | "title"
  | "description"
  | "priority"
  | "ownerAgentId"
  | "contributorAgentIds"
  | "reviewerAgentIds"
  | "acceptanceCriteria";

export type CriterionRow = { key: number; description: string; required: boolean };

export type TaskFormValues = {
  title: string;
  description: string;
  priority: TaskPriority;
  ownerAgentId: string;
  contributorAgentIds: string[];
  reviewerAgentIds: string[];
  criteria: CriterionRow[];
};

/** Keys are form fields, or `criterion-<index>` for one acceptance criterion row. */
export type FieldErrors = Readonly<Partial<Record<string, string>>>;

export const criterionErrorKey = (index: number): string => `criterion-${String(index)}`;

export const EMPTY_FORM: TaskFormValues = {
  title: "",
  description: "",
  priority: "medium",
  ownerAgentId: "",
  contributorAgentIds: [],
  reviewerAgentIds: [],
  criteria: [],
};

export function formFromTask(task: Task): TaskFormValues {
  return {
    title: task.title,
    description: task.description ?? "",
    priority: task.priority,
    ownerAgentId: task.ownerAgentId ?? "",
    contributorAgentIds: [...task.contributorAgentIds],
    reviewerAgentIds: [...task.reviewerAgentIds],
    criteria: [],
  };
}

const FIELD_MAX: Partial<Record<TaskFormField, number>> = {
  title: TASK_TITLE_MAX_LENGTH,
  description: TASK_DESCRIPTION_MAX_LENGTH,
  contributorAgentIds: TASK_MAX_ROLE_AGENTS,
  reviewerAgentIds: TASK_MAX_ROLE_AGENTS,
  acceptanceCriteria: TASK_MAX_CRITERIA,
};

export const FIELD_ORDER: readonly TaskFormField[] = [
  "title",
  "description",
  "priority",
  "ownerAgentId",
  "contributorAgentIds",
  "reviewerAgentIds",
  "acceptanceCriteria",
];

export const OWNER_EXCLUSIVE_TEXT = "Owner không được đồng thời là contributor hoặc reviewer.";

export function fieldMessage(field: TaskFormField | "criterion", code: string): string {
  switch (code) {
    case "too_small":
      return "Không được để trống.";
    case "too_big":
      if (field === "criterion") return `Tối đa ${String(CRITERION_DESCRIPTION_MAX_LENGTH)} ký tự.`;
      if (field === "contributorAgentIds" || field === "reviewerAgentIds") {
        return `Tối đa ${String(TASK_MAX_ROLE_AGENTS)} agent.`;
      }
      if (field === "acceptanceCriteria") return `Tối đa ${String(TASK_MAX_CRITERIA)} tiêu chí.`;
      return `Tối đa ${String(FIELD_MAX[field] ?? 0)} ký tự.`;
    case "invalid_value":
      return "Hãy chọn một giá trị trong danh sách.";
    default:
      if (field === "criterion") return "Mô tả không hợp lệ (không chứa ký tự điều khiển).";
      return field === "title" || field === "description"
        ? "Không được chứa ký tự điều khiển."
        : "Giá trị không hợp lệ.";
  }
}

const KNOWN_FIELDS: ReadonlySet<string> = new Set<TaskFormField>(FIELD_ORDER);

function toFieldErrors(issues: readonly { path: readonly PropertyKey[]; code: string; message: string }[], skip: number): FieldErrors {
  const errors: Record<string, string> = {};
  const put = (key: string, text: string): void => {
    if (errors[key] === undefined) errors[key] = text;
  };
  for (const issue of issues) {
    const head = issue.path[skip];
    if (head === undefined) {
      put("ownerAgentId", OWNER_EXCLUSIVE_TEXT);
      continue;
    }
    const name = String(head);
    if (name === "acceptanceCriteria" && typeof issue.path[skip + 1] === "number") {
      put(criterionErrorKey(Number(issue.path[skip + 1])), fieldMessage("criterion", issue.code));
    } else if (KNOWN_FIELDS.has(name)) {
      put(name, fieldMessage(name as TaskFormField, issue.code));
    }
  }
  return errors;
}

export function firstErrorKey(errors: FieldErrors, criteriaCount: number): string | undefined {
  const field = FIELD_ORDER.find((candidate) => errors[candidate] !== undefined);
  if (field !== undefined) return field;
  for (let index = 0; index < criteriaCount; index += 1) {
    if (errors[criterionErrorKey(index)] !== undefined) return criterionErrorKey(index);
  }
  return undefined;
}

/** Maps a server error code to the field it is about (undefined: a general message). */
export function fieldOfErrorCode(code: string | undefined): TaskFormField | undefined {
  switch (code) {
    case TASK_ERROR_CODES.ownerInvalid:
    case TASK_ERROR_CODES.rolesInvalid:
      return "ownerAgentId";
    default:
      return undefined;
  }
}

export type BuildResult<T> = { ok: true; value: T } | { ok: false; errors: FieldErrors; unchanged?: true };

export function buildCreateInput(projectId: string, values: TaskFormValues): BuildResult<CreateTaskInput> {
  const parsed = createTaskInputSchema.safeParse({
    projectId,
    title: values.title,
    priority: values.priority,
    ...(values.description === "" ? {} : { description: values.description }),
    ...(values.ownerAgentId === "" ? {} : { ownerAgentId: values.ownerAgentId }),
    ...(values.contributorAgentIds.length === 0 ? {} : { contributorAgentIds: values.contributorAgentIds }),
    ...(values.reviewerAgentIds.length === 0 ? {} : { reviewerAgentIds: values.reviewerAgentIds }),
    ...(values.criteria.length === 0
      ? {}
      : {
          acceptanceCriteria: values.criteria.map((row) => ({ description: row.description, required: row.required })),
        }),
  });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, errors: toFieldErrors(parsed.error.issues, 0) };
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((id) => right.includes(id));

/** Only the fields that differ from the stored task; an emptied optional field becomes `null`. */
export function diffChanges(task: Task, values: TaskFormValues): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  if (values.title.trim() !== task.title) changes["title"] = values.title;
  if (values.description !== (task.description ?? "")) {
    changes["description"] = values.description === "" ? null : values.description;
  }
  if (values.priority !== task.priority) changes["priority"] = values.priority;
  if (values.ownerAgentId !== (task.ownerAgentId ?? "")) {
    changes["ownerAgentId"] = values.ownerAgentId === "" ? null : values.ownerAgentId;
  }
  if (!sameSet(values.contributorAgentIds, task.contributorAgentIds)) {
    changes["contributorAgentIds"] = values.contributorAgentIds;
  }
  if (!sameSet(values.reviewerAgentIds, task.reviewerAgentIds)) changes["reviewerAgentIds"] = values.reviewerAgentIds;
  return changes;
}

export const isDirty = (task: Task, values: TaskFormValues): boolean => Object.keys(diffChanges(task, values)).length > 0;

export const NO_CHANGES_TEXT = "Chưa có thay đổi nào để lưu.";

/** Builds the `task.update` payload from the changed fields only, with the optimistic-concurrency stamp. */
export function buildUpdateInput(
  task: Task,
  values: TaskFormValues,
  expectedUpdatedAt: string = task.updatedAt,
): BuildResult<UpdateTaskInput> {
  const changes = diffChanges(task, values);
  if (Object.keys(changes).length === 0) return { ok: false, errors: {}, unchanged: true };
  const parsed = updateTaskInputSchema.safeParse({ taskId: task.taskId, expectedUpdatedAt, ...changes });
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues = parsed.error.issues.map((issue) => ({ ...issue, path: issue.path }));
  return { ok: false, errors: toFieldErrors(issues, 0) };
}

export const EVIDENCE_REFERENCE_MAX_LENGTH = 200;

export function buildEvidenceInput(
  taskId: string,
  acceptanceCriterionId: string,
  reference: string,
  now: Date,
): { ok: true; value: { taskId: string; acceptanceCriterionId: string; evidence: EvidenceRef[] } } | { ok: false; error: string } {
  const eventId = reference.trim();
  if (eventId.length > EVIDENCE_REFERENCE_MAX_LENGTH) {
    return { ok: false, error: `Mã tham chiếu tối đa ${String(EVIDENCE_REFERENCE_MAX_LENGTH)} ký tự.` };
  }
  return {
    ok: true,
    value: {
      taskId,
      acceptanceCriterionId,
      evidence: [
        {
          source: BROWSER_EVIDENCE_SOURCE,
          occurredAt: now.toISOString(),
          status: "pending",
          ...(eventId === "" ? {} : { eventId }),
        },
      ],
    },
  };
}

// ---------------------------------------------------------------- events

type EventLike = { eventType: string; seq: number; source?: string; payload?: unknown };

const TASK_EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(TASK_EVENT_TYPES));
const AGENT_EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(AGENT_EVENT_TYPES));
const PROJECT_EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(PROJECT_EVENT_TYPES));

function payloadProjectId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const value = (payload as Record<string, unknown>)["projectId"];
  return typeof value === "string" ? value : undefined;
}

function latestSeq(events: readonly EventLike[], accept: (event: EventLike) => boolean): number {
  let latest = 0;
  for (const event of events) if (event.seq > latest && accept(event)) latest = event.seq;
  return latest;
}

/** Highest journal `seq` of a MOD-04 event (for `projectId` when the event names one): a refresh trigger. */
export const latestTaskEventSeq = (events: readonly EventLike[], projectId?: string): number =>
  latestSeq(events, (event) => {
    if (event.source !== TASK_EVENT_SOURCE || !TASK_EVENT_TYPE_SET.has(event.eventType)) return false;
    const eventProject = payloadProjectId(event.payload);
    return projectId === undefined || eventProject === undefined || eventProject === projectId;
  });

export const latestAgentEventSeq = (events: readonly EventLike[]): number =>
  latestSeq(events, (event) => AGENT_EVENT_TYPE_SET.has(event.eventType));

export const latestProjectEventSeq = (events: readonly EventLike[]): number =>
  latestSeq(events, (event) => PROJECT_EVENT_TYPE_SET.has(event.eventType));

// ---------------------------------------------------------------- projects

export type ProjectChoice = { projectId: string; label: string; archived: boolean };

export function projectChoices(projects: readonly { projectId: string; name: string; lifecycle: string }[]): ProjectChoice[] {
  return projects.map((project) => {
    const archived = project.lifecycle === "archived";
    return {
      projectId: project.projectId,
      label: archived ? `${project.name} (đã lưu trữ, chỉ xem)` : project.name,
      archived,
    };
  });
}

/** Tasks that may be added as a prerequisite of `taskId`: not itself and not already a prerequisite. */
export function dependencyCandidates(
  projectTasks: readonly TaskView[],
  taskId: string,
  prerequisites: readonly Dependency[],
): TaskView[] {
  const existing = new Set(prerequisites.map((dependency) => dependency.predecessorTaskId));
  return projectTasks.filter((candidate) => candidate.taskId !== taskId && !existing.has(candidate.taskId));
}
