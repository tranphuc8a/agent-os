import {
  AGENT_EVENT_TYPES,
  AGENT_ERROR_CODES,
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  AGENT_MODEL_MAX_LENGTH,
  AGENT_NAME_MAX_LENGTH,
  AGENT_OUTPUT_FORMAT_MAX_LENGTH,
  AGENT_ROLE_MAX_LENGTH,
  AGENT_RUNTIME_ID_MAX_LENGTH,
  PROJECT_EVENT_TYPES,
  createAgentInputSchema,
  updateAgentInputSchema,
  type AgentCompatibilityResult,
  type AgentConfig,
  type AgentLifecycle,
  type CreateAgentInput,
  type EvidenceRef,
  type UpdateAgentInput,
} from "../../../shared/contracts/index.js";
import type { StatusTone } from "../../ui/StatusTag.js";
import type { ListFilter } from "./agentsApi.js";

export type LifecycleView = {
  label: "Bản nháp" | "Đang bật" | "Đã tắt" | "Đã xóa";
  icon: "◇" | "●" | "■" | "✕";
  tone: AgentLifecycle;
};

const LIFECYCLE_VIEWS: Record<AgentLifecycle, LifecycleView> = {
  draft: { label: "Bản nháp", icon: "◇", tone: "draft" },
  active: { label: "Đang bật", icon: "●", tone: "active" },
  disabled: { label: "Đã tắt", icon: "■", tone: "disabled" },
  deleted: { label: "Đã xóa", icon: "✕", tone: "deleted" },
};

export function describeLifecycle(lifecycle: AgentLifecycle): LifecycleView {
  return LIFECYCLE_VIEWS[lifecycle];
}

/** Visual tone of a lifecycle tag; the text label stays the primary signal. */
export const LIFECYCLE_TONES: Record<AgentLifecycle, StatusTone> = {
  draft: "warning",
  active: "success",
  disabled: "neutral",
  deleted: "error",
};

export type LifecycleFilterValue = "visible" | "all" | AgentLifecycle;

export const LIFECYCLE_FILTERS: readonly { value: LifecycleFilterValue; label: string }[] = [
  { value: "visible", label: "Chưa xóa (mặc định)" },
  { value: "draft", label: "Chỉ bản nháp" },
  { value: "active", label: "Chỉ đang bật" },
  { value: "disabled", label: "Chỉ đã tắt" },
  { value: "deleted", label: "Chỉ đã xóa" },
  { value: "all", label: "Tất cả, gồm cả đã xóa" },
];

export function isLifecycleFilterValue(value: string): value is LifecycleFilterValue {
  return LIFECYCLE_FILTERS.some((option) => option.value === value);
}

export function toListFilter(q: string, lifecycle: LifecycleFilterValue): ListFilter {
  return { q, lifecycle: lifecycle === "visible" ? undefined : lifecycle };
}

export type AgentFormField =
  | "name"
  | "roleDescription"
  | "instructions"
  | "runtimeId"
  | "model"
  | "outputFormat"
  | "defaultProjectId"
  | "lifecycle";

export type FieldErrors = Partial<Record<AgentFormField, string>>;

export type AgentFormValues = {
  name: string;
  roleDescription: string;
  instructions: string;
  runtimeId: string;
  model: string;
  outputFormat: string;
  defaultProjectId: string;
  lifecycle: "draft" | "active";
};

export const FORM_FIELD_ORDER: readonly AgentFormField[] = [
  "name",
  "roleDescription",
  "instructions",
  "runtimeId",
  "model",
  "outputFormat",
  "defaultProjectId",
  "lifecycle",
];

export const EMPTY_FORM: AgentFormValues = {
  name: "",
  roleDescription: "",
  instructions: "",
  runtimeId: "",
  model: "",
  outputFormat: "",
  defaultProjectId: "",
  lifecycle: "draft",
};

export function formFromAgent(agent: AgentConfig): AgentFormValues {
  return {
    name: agent.name,
    roleDescription: agent.roleDescription,
    instructions: agent.instructions,
    runtimeId: agent.runtimeId,
    model: agent.model ?? "",
    outputFormat: agent.limits?.outputFormat ?? "",
    defaultProjectId: agent.defaultProjectId ?? "",
    lifecycle: "draft",
  };
}

const FIELD_MAX: Partial<Record<AgentFormField, number>> = {
  name: AGENT_NAME_MAX_LENGTH,
  roleDescription: AGENT_ROLE_MAX_LENGTH,
  instructions: AGENT_INSTRUCTIONS_MAX_LENGTH,
  runtimeId: AGENT_RUNTIME_ID_MAX_LENGTH,
  model: AGENT_MODEL_MAX_LENGTH,
  outputFormat: AGENT_OUTPUT_FORMAT_MAX_LENGTH,
};

export function fieldMessage(field: AgentFormField, code: string): string {
  switch (code) {
    case "too_small":
      return "Không được để trống.";
    case "too_big":
      return `Tối đa ${String(FIELD_MAX[field] ?? 0)} ký tự.`;
    case "invalid_format":
      return field === "name"
        ? "Tên không được chứa ký tự điều khiển (như xuống dòng)."
        : "Mã project không hợp lệ.";
    case "invalid_value":
      return "Hãy chọn Bản nháp hoặc Kích hoạt ngay.";
    default:
      return "Giá trị không hợp lệ.";
  }
}

const KNOWN_FIELDS: ReadonlySet<string> = new Set<AgentFormField>(FORM_FIELD_ORDER);

function toFieldErrors(issues: readonly { path: readonly PropertyKey[]; code: string }[], skip: number): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const head = String(issue.path[skip] ?? "");
    const field: AgentFormField | undefined =
      head === "limits" ? "outputFormat" : KNOWN_FIELDS.has(head) ? (head as AgentFormField) : undefined;
    if (field !== undefined && errors[field] === undefined) errors[field] = fieldMessage(field, issue.code);
  }
  return errors;
}

/** Maps a server error code to the form field it is about (undefined: a general message). */
export function fieldOfErrorCode(code: string | undefined): AgentFormField | undefined {
  switch (code) {
    case AGENT_ERROR_CODES.nameTaken:
      return "name";
    case AGENT_ERROR_CODES.roleRequired:
      return "roleDescription";
    case AGENT_ERROR_CODES.instructionsRequired:
      return "instructions";
    case AGENT_ERROR_CODES.projectUnavailable:
      return "defaultProjectId";
    default:
      return undefined;
  }
}

export type BuildResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldErrors; unchanged?: true };

/** Builds the `agent.create` payload; the contract schema yields field errors before any request. */
export function buildCreateInput(values: AgentFormValues): BuildResult<CreateAgentInput> {
  const model = values.model.trim();
  const outputFormat = values.outputFormat.trim();
  const parsed = createAgentInputSchema.safeParse({
    name: values.name,
    roleDescription: values.roleDescription,
    instructions: values.instructions,
    runtimeId: values.runtimeId,
    lifecycle: values.lifecycle,
    ...(model === "" ? {} : { model }),
    ...(values.defaultProjectId === "" ? {} : { defaultProjectId: values.defaultProjectId }),
    ...(outputFormat === "" ? {} : { limits: { outputFormat } }),
  });
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, errors: toFieldErrors(parsed.error.issues, 0) };
}

/** Fields that differ from the stored agent; an emptied optional field becomes `null` (clears it). */
export function diffChanges(agent: AgentConfig, values: AgentFormValues): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  if (values.name.trim() !== agent.name) changes["name"] = values.name;
  if (values.roleDescription !== agent.roleDescription) changes["roleDescription"] = values.roleDescription;
  if (values.instructions !== agent.instructions) changes["instructions"] = values.instructions;
  if (values.runtimeId.trim() !== agent.runtimeId) changes["runtimeId"] = values.runtimeId;
  const model = values.model.trim();
  if (model !== (agent.model ?? "")) changes["model"] = model === "" ? null : model;
  if (values.defaultProjectId !== (agent.defaultProjectId ?? "")) {
    changes["defaultProjectId"] = values.defaultProjectId === "" ? null : values.defaultProjectId;
  }
  const outputFormat = values.outputFormat.trim();
  if (outputFormat !== (agent.limits?.outputFormat ?? "")) {
    changes["limits"] = outputFormat === "" ? null : { outputFormat };
  }
  return changes;
}

export function isDirty(agent: AgentConfig, values: AgentFormValues): boolean {
  return Object.keys(diffChanges(agent, values)).length > 0;
}

/** Builds the `agent.update` payload from the fields that changed. Lifecycle is never part of it. */
export function buildUpdateInput(
  agent: AgentConfig,
  values: AgentFormValues,
  expectedUpdatedAt: string = agent.updatedAt,
): BuildResult<UpdateAgentInput> {
  const changes = diffChanges(agent, values);
  if (Object.keys(changes).length === 0) return { ok: false, errors: {}, unchanged: true };
  const parsed = updateAgentInputSchema.safeParse({ agentId: agent.agentId, expectedUpdatedAt, changes });
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, errors: toFieldErrors(parsed.error.issues, 1) };
}

export const NO_CHANGES_TEXT = "Chưa có thay đổi nào để lưu.";

export type CompatibilityView = {
  verdict: AgentCompatibilityResult["compatible"];
  label: "Tương thích" | "Không tương thích" | "Chưa xác định";
  icon: "✓" | "✕" | "?";
  tone: "compatible" | "incompatible" | "unknown";
  summary: string;
};

/** Text for the server's verdict. `unknown` is never worded as compatible. */
export function describeCompatibility(result: AgentCompatibilityResult): CompatibilityView {
  switch (result.compatible) {
    case "compatible":
      return {
        verdict: "compatible",
        label: "Tương thích",
        icon: "✓",
        tone: "compatible",
        summary: "Backend xác nhận runtime hỗ trợ các khả năng đã chọn, dựa trên bằng chứng bên dưới.",
      };
    case "incompatible":
      return {
        verdict: "incompatible",
        label: "Không tương thích",
        icon: "✕",
        tone: "incompatible",
        summary: "Runtime thiếu ít nhất một khả năng đã chọn. Hãy sửa cấu hình agent hoặc đổi runtime.",
      };
    case "unknown":
      return {
        verdict: "unknown",
        label: "Chưa xác định",
        icon: "?",
        tone: "unknown",
        summary:
          "Chưa có bằng chứng về khả năng của runtime này, nên chưa thể coi agent là dùng được. Hãy xác minh runtime rồi kiểm tra lại.",
      };
  }
}

/** `unknown` is a warning, never a success: no evidence means the agent is not known to be usable. */
export const COMPATIBILITY_ALERT_TYPES: Record<CompatibilityView["tone"], "success" | "error" | "warning"> = {
  compatible: "success",
  incompatible: "error",
  unknown: "warning",
};

export const EVIDENCE_STATUS_LABELS: Record<EvidenceRef["status"], string> = {
  verified: "Đã xác minh",
  pending: "Đang chờ",
  unknown: "Chưa rõ",
};

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("vi-VN", { hour12: false });
}

export const SHORT_ID_LENGTH = 8;
export const shortId = (id: string): string => id.slice(0, SHORT_ID_LENGTH);

const AGENT_EVENT_TYPE_SET: ReadonlySet<string> = new Set(Object.values(AGENT_EVENT_TYPES));
const PROJECT_EVENT_TYPE_SET: ReadonlySet<string> = new Set([
  PROJECT_EVENT_TYPES.created,
  PROJECT_EVENT_TYPES.updated,
  PROJECT_EVENT_TYPES.archived,
]);

type EventLike = { eventType: string; seq: number };

function latestSeqOf(events: readonly EventLike[], types: ReadonlySet<string>): number {
  let latest = 0;
  for (const event of events) {
    if (types.has(event.eventType) && event.seq > latest) latest = event.seq;
  }
  return latest;
}

/** Highest journal `seq` of any MOD-02 event in the shared stream (0 when none): a refresh trigger. */
export const latestAgentEventSeq = (events: readonly EventLike[]): number => latestSeqOf(events, AGENT_EVENT_TYPE_SET);

export const latestProjectEventSeq = (events: readonly EventLike[]): number =>
  latestSeqOf(events, PROJECT_EVENT_TYPE_SET);

export type ProjectOption = { projectId: string; label: string; disabled: boolean };

type ProjectLike = { projectId: string; name: string; lifecycle: string };

/** Select options: archived projects are listed but disabled; a stored project missing from the list stays selectable. */
export function projectOptions(projects: readonly ProjectLike[], currentId: string): ProjectOption[] {
  const options = projects.map((project) => {
    const archived = project.lifecycle === "archived";
    return {
      projectId: project.projectId,
      label: archived ? `${project.name} (đã lưu trữ, không chọn được)` : project.name,
      disabled: archived && project.projectId !== currentId,
    };
  });
  if (currentId !== "" && !projects.some((project) => project.projectId === currentId)) {
    options.unshift({
      projectId: currentId,
      label: `Project hiện tại (mã ${shortId(currentId)}, không có trong danh sách)`,
      disabled: false,
    });
  }
  return options;
}

export function deleteImpactLines(agent: AgentConfig): string[] {
  const lines = [
    "Đây là xóa mềm: cấu hình agent được đánh dấu đã xóa và không còn bắt đầu session hay run mới.",
    "Snapshot và lịch sử đã có vẫn được giữ và vẫn xem được.",
    "Chưa kiểm tra được agent này có đang được session, task hoặc run dùng hay không; hãy tự chắc chắn trước khi xóa.",
  ];
  if (agent.lifecycle === "active") {
    lines.push("Agent đang bật nên việc xóa cần bạn xác nhận rõ ràng.");
  }
  return lines;
}
