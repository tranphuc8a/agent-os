import { Alert, Form, Input, Select } from "antd";
import type { AgentConfig, Project, RuntimeDescriptor, TaskView } from "../../../shared/contracts/index.js";
import { SESSION_PROMPT_MAX_LENGTH } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { ErrorState } from "../../ui/ErrorState.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { withProject, withRuntime, type CreateErrors, type CreateValues } from "./createForm.js";
import { agentsForRuntime, openTasks } from "./referenceData.js";
import { LinkButton } from "./SessionLinks.js";
import { PROJECTS_LINK, RUNTIMES_LINK } from "./sessionLinks.js";
import { NO_READY_RUNTIME_TEXT, selectableRuntimes } from "./sessionsView.js";
import "./session-terminal.css";

export const CREATE_FORM_ID = "st-create-form";

export const NO_PROJECT_TEXT =
  "Chưa có project nào. Phiên làm việc cần một project vì workspace của project là thư mục làm việc của runtime. Hãy tạo project trước.";

export type Loadable<T> = { phase: "loading" | "ready" | "error"; data: T | null; error: ApiClientError | null };

export type CreateSessionFormProps = {
  values: CreateValues;
  onChange: (values: CreateValues) => void;
  errors: CreateErrors;
  runtimes: Loadable<RuntimeDescriptor[]>;
  projects: Loadable<Project[]>;
  agents: readonly AgentConfig[];
  tasks: Loadable<TaskView[]>;
  /** Failure text of the last submit, shown inside the form where the user is looking. */
  submitError?: string | undefined;
  onSubmit: () => void;
  onRetryRuntimes: () => void;
};

const runtimeLabel = (runtime: RuntimeDescriptor): string =>
  runtime.installedVersion === undefined ? runtime.name : `${runtime.name} (${runtime.installedVersion})`;

/** The creation form of `session.start`: only ready runtimes are offered; project is required; links are checked against each other. */
export function CreateSessionForm({
  values,
  onChange,
  errors,
  runtimes,
  projects,
  agents,
  tasks,
  submitError,
  onSubmit,
  onRetryRuntimes,
}: CreateSessionFormProps) {
  if (runtimes.data === null) {
    return runtimes.phase === "error" && runtimes.error !== null ? (
      <ErrorState kind={runtimes.error.kind} title="Không tải được danh sách runtime" onRetry={onRetryRuntimes} />
    ) : (
      <LoadingBlock label="Đang tải danh sách runtime…" />
    );
  }
  const ready = selectableRuntimes(runtimes.data);
  if (ready.length === 0) {
    return (
      <EmptyState
        description={NO_READY_RUNTIME_TEXT}
        action={<LinkButton type="primary" to={RUNTIMES_LINK}>Mở trang Runtime</LinkButton>}
      />
    );
  }
  if (projects.data !== null && projects.data.length === 0) {
    return (
      <EmptyState
        description={NO_PROJECT_TEXT}
        action={<LinkButton type="primary" to={PROJECTS_LINK}>Mở trang Projects</LinkButton>}
      />
    );
  }
  const projectList = (projects.data ?? []).filter((project) => project.lifecycle !== "archived");
  const compatibleAgents = agentsForRuntime(agents, values.runtimeId);
  const taskList = openTasks(tasks.data ?? []);

  return (
    <Form id={CREATE_FORM_ID} layout="vertical" requiredMark onFinish={onSubmit} autoComplete="off">
      <p className="st-form-note">
        Tạo phiên chỉ khởi động runtime; phiên ở «Đang tạo» cho tới khi runtime xác nhận chạy. Chưa chạy xong khi vừa tạo xong.
      </p>
      {submitError === undefined ? null : <Alert className="st-composer__reason" type="error" showIcon role="none" title={submitError} />}
      <Form.Item
        label="Runtime"
        required
        htmlFor="st-create-runtime"
        {...(errors.runtimeId === undefined ? {} : { validateStatus: "error" as const, help: errors.runtimeId })}
        extra="Chỉ hiện runtime đang «Sẵn sàng» (đã có bằng chứng bắt đầu, đọc đầu ra và dừng)."
      >
        <Select
          id="st-create-runtime"
          value={values.runtimeId === "" ? undefined : values.runtimeId}
          placeholder="Chọn runtime"
          options={ready.map((runtime) => ({ value: runtime.runtimeId, label: runtimeLabel(runtime) }))}
          onChange={(value: string) => {
            onChange(withRuntime(values, value, agents));
          }}
        />
      </Form.Item>
      <Form.Item
        label="Project"
        required
        htmlFor="st-create-project"
        {...(errors.projectId === undefined ? {} : { validateStatus: "error" as const, help: errors.projectId })}
        extra="Bắt buộc: workspace của project là thư mục làm việc của phiên."
      >
        <Select
          id="st-create-project"
          showSearch
          optionFilterProp="label"
          loading={projects.data === null}
          value={values.projectId === "" ? undefined : values.projectId}
          placeholder="Chọn project"
          options={projectList.map((project) => ({ value: project.projectId, label: project.name }))}
          onChange={(value: string) => {
            onChange(withProject(values, value));
          }}
        />
      </Form.Item>
      <Form.Item label="Agent (tùy chọn)" htmlFor="st-create-agent" extra="Chỉ hiện agent đang bật và dùng cùng runtime đã chọn.">
        <Select
          id="st-create-agent"
          allowClear
          showSearch
          optionFilterProp="label"
          disabled={values.runtimeId === ""}
          value={values.agentId === "" ? undefined : values.agentId}
          placeholder={values.runtimeId === "" ? "Chọn runtime trước" : "Không dùng agent"}
          notFoundContent="Không có agent phù hợp với runtime này"
          options={compatibleAgents.map((agent) => ({ value: agent.agentId, label: agent.name }))}
          onChange={(value: string | undefined) => {
            onChange({ ...values, agentId: value ?? "" });
          }}
        />
      </Form.Item>
      <Form.Item label="Task (tùy chọn)" htmlFor="st-create-task" extra="Chỉ hiện task chưa kết thúc của project đã chọn.">
        <Select
          id="st-create-task"
          allowClear
          showSearch
          optionFilterProp="label"
          disabled={values.projectId === ""}
          loading={values.projectId !== "" && tasks.phase === "loading" && tasks.data === null}
          value={values.taskId === "" ? undefined : values.taskId}
          placeholder={values.projectId === "" ? "Chọn project trước" : "Không gắn task"}
          notFoundContent="Project này chưa có task đang mở"
          options={taskList.map((task) => ({ value: task.taskId, label: task.title }))}
          onChange={(value: string | undefined) => {
            onChange({ ...values, taskId: value ?? "" });
          }}
        />
      </Form.Item>
      <Form.Item
        label="Prompt khởi đầu (tùy chọn)"
        htmlFor="st-create-prompt"
        {...(errors.prompt === undefined ? {} : { validateStatus: "error" as const, help: errors.prompt })}
      >
        <Input.TextArea
          id="st-create-prompt"
          value={values.prompt}
          rows={6}
          count={{ show: true, max: SESSION_PROMPT_MAX_LENGTH }}
          placeholder="Để trống để tạo phiên rồi gửi tin nhắn sau"
          onChange={(event) => {
            onChange({ ...values, prompt: event.target.value });
          }}
        />
      </Form.Item>
    </Form>
  );
}
