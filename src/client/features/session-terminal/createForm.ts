import {
  SESSION_PROMPT_MAX_LENGTH,
  startSessionPayloadSchema,
  type AgentConfig,
  type RuntimeDescriptor,
  type StartSessionPayload,
} from "../../../shared/contracts/index.js";
import { agentsForRuntime } from "./referenceData.js";
import { selectableRuntimes } from "./sessionsView.js";

export type CreateValues = { runtimeId: string; projectId: string; agentId: string; taskId: string; prompt: string };

export const EMPTY_CREATE: CreateValues = { runtimeId: "", projectId: "", agentId: "", taskId: "", prompt: "" };

export type CreateField = "runtimeId" | "projectId" | "prompt";
export type CreateErrors = Partial<Record<CreateField, string>>;

export const RUNTIME_REQUIRED_TEXT = "Hãy chọn một runtime đang ở trạng thái «Sẵn sàng».";
export const PROJECT_REQUIRED_TEXT = "Hãy chọn project: phiên cần workspace của project làm thư mục làm việc.";
export const PROMPT_TOO_LONG_TEXT = `Prompt khởi đầu dài tối đa ${String(SESSION_PROMPT_MAX_LENGTH)} ký tự.`;

export type CreateBuild = { ok: true; payload: StartSessionPayload } | { ok: false; errors: CreateErrors };

/** Checks the form like the backend does and builds the `session.start` payload; optional links are sent only when chosen. */
export function buildStartPayload(values: CreateValues, readyRuntimeIds: ReadonlySet<string>): CreateBuild {
  const errors: CreateErrors = {};
  if (values.runtimeId === "" || !readyRuntimeIds.has(values.runtimeId)) errors.runtimeId = RUNTIME_REQUIRED_TEXT;
  if (values.projectId === "") errors.projectId = PROJECT_REQUIRED_TEXT;
  if (values.prompt.length > SESSION_PROMPT_MAX_LENGTH) errors.prompt = PROMPT_TOO_LONG_TEXT;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const parsed = startSessionPayloadSchema.safeParse({
    runtimeId: values.runtimeId,
    projectId: values.projectId,
    ...(values.agentId === "" ? {} : { agentId: values.agentId }),
    ...(values.taskId === "" ? {} : { taskId: values.taskId }),
    ...(values.prompt.trim() === "" ? {} : { initialPrompt: values.prompt }),
  });
  if (!parsed.success) return { ok: false, errors: { projectId: PROJECT_REQUIRED_TEXT } };
  return { ok: true, payload: parsed.data };
}

/** The only runtime is chosen for the user; with several, they pick. */
export function defaultRuntimeId(runtimes: readonly RuntimeDescriptor[]): string {
  const ready = selectableRuntimes(runtimes);
  return ready.length === 1 && ready[0] !== undefined ? ready[0].runtimeId : "";
}

/** A new runtime drops an agent that is configured for another one. */
export function withRuntime(values: CreateValues, runtimeId: string, agents: readonly AgentConfig[]): CreateValues {
  const keepAgent = agentsForRuntime(agents, runtimeId).some((agent) => agent.agentId === values.agentId);
  return { ...values, runtimeId, agentId: keepAgent ? values.agentId : "" };
}

/** A new project drops the task (a task belongs to one project). */
export function withProject(values: CreateValues, projectId: string): CreateValues {
  return { ...values, projectId, taskId: projectId === values.projectId ? values.taskId : "" };
}
