import { PlusOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { Alert, Button, Col, Form, Input, Row, Select, Space } from "antd";
import { useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import { z } from "zod";
import type { AgentConfig, TaskDetail as TaskDetailData, TaskList as TaskListData } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import type { ShellContext } from "../../app/AppLayout.js";
import { LiveMessage } from "../../ui/LiveMessage.js";
import { LoadErrorAlert } from "../../ui/LoadErrorAlert.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { PageHeader } from "../../ui/PageHeader.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { useFocusRequest } from "../agents/useFocusRequest.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import type { LoadState } from "../projects/loadState.js";
import { PROJECTS_ROUTE } from "../projects/projectPaths.js";
import { useRemote } from "../projects/useRemote.js";
import { MISSING_SESSION_TEXT } from "../session/sessionState.js";
import { tasksApi, type TaskListFilter, type TasksApi } from "./tasksApi.js";
import { DependencyMap } from "./DependencyMap.js";
import { fieldDomId, FORM_MESSAGE_ID, TaskForm, type FormMessage } from "./TaskForm.js";
import { TaskDetail } from "./TaskDetail.js";
import { FocusCard } from "./TaskSections.js";
import { TaskList } from "./TaskList.js";
import {
  agentIndex,
  buildCreateInput,
  DEFAULT_LIMIT,
  EMPTY_FORM,
  fieldOfErrorCode,
  firstErrorKey,
  isLifecycleFilterValue,
  isLimitOption,
  latestAgentEventSeq,
  latestProjectEventSeq,
  latestTaskEventSeq,
  LIFECYCLE_FILTERS,
  LIMIT_OPTIONS,
  projectChoices,
  type FieldErrors,
  type ProjectChoice,
  type TaskFormValues,
} from "./tasksView.js";
import "./tasks.css";

export const PROJECT_PARAM = "project";
export const TASK_PARAM = "task";
export const LOADING_TEXT = "Đang tải danh sách task…";
export const PROJECTS_LOADING_TEXT = "Đang tải danh sách project…";
export const NO_PROJECTS_TEXT =
  "Chưa có project nào. Task luôn thuộc một project; hãy tạo project ở trang Projects trước, rồi quay lại đây.";
export const PICK_PROJECT_TEXT = "Hãy chọn một project để xem và quản lý task của nó.";
export const INVALID_PROJECT_TEXT = "Mã project trong địa chỉ không hợp lệ. Hãy chọn project trong danh sách.";
export const ARCHIVED_CREATE_TEXT = "Project đã lưu trữ nên không thể tạo task mới; task hiện có vẫn xem được.";
export const AGENTS_UNAVAILABLE_TEXT =
  "Không tải được danh sách agent nên chưa chọn được owner, contributor, reviewer và tên agent hiện bằng mã; các trường khác vẫn dùng được.";
export const STREAM_STALE_TEXT =
  "Luồng sự kiện chưa ở trạng thái “Đã kết nối” nên danh sách có thể không tự cập nhật; hãy bấm “Làm mới”.";

/** Fixed guidance for a failed read; a missing session gets the launch instructions instead of a vague error. */
export function describeLoadError(error: ApiClientError): string {
  return error.kind === "session_required" ? MISSING_SESSION_TEXT : error.message;
}

const isUuid = (value: string): boolean => z.uuid().safeParse(value).success;

type ProjectPickerProps = {
  choices: readonly ProjectChoice[];
  value: string;
  onChange: (projectId: string) => void;
};

export function ProjectPicker({ choices, value, onChange }: ProjectPickerProps) {
  return (
    <Form layout="vertical" className="task-project-picker">
      <Form.Item label="Project" htmlFor="task-project-picker">
        <Select
          id="task-project-picker"
          value={value === "" ? undefined : value}
          placeholder="(Chọn project)"
          showSearch={{ optionFilterProp: "label" }}
          options={choices.map((choice) => ({ value: choice.projectId, label: choice.label }))}
          onChange={(next: string) => {
            onChange(next);
          }}
        />
      </Form.Item>
    </Form>
  );
}

type ListBodyProps = {
  state: LoadState<TaskListData>;
  agents: readonly AgentConfig[];
  selectedId: string | null;
  limit: number;
  onSelect: (taskId: string) => void;
  onRetry: () => void;
};

export function ListBody({ state, agents, selectedId, limit, onSelect, onRetry }: ListBodyProps) {
  if (state.data === null) {
    if (state.phase === "error") {
      return (
        <LoadErrorAlert
          message={describeLoadError(state.error)}
          onRetry={state.error.kind === "session_required" ? undefined : onRetry}
        />
      );
    }
    return <LoadingBlock label={LOADING_TEXT} />;
  }
  return (
    <>
      {state.phase === "error" ? (
        <Alert className="ui-notice" type="warning" showIcon role="alert" title={`${describeLoadError(state.error)} Dữ liệu bên dưới có thể đã cũ.`} />
      ) : null}
      <TaskList
        tasks={state.data.tasks}
        criteria={state.data.acceptanceCriteria}
        dependencies={state.data.dependencies}
        agents={agentIndex(agents)}
        selectedId={selectedId}
        limit={limit}
        onSelect={onSelect}
      />
    </>
  );
}

type CreateProps = {
  api: TasksApi;
  projectId: string;
  agents: readonly AgentConfig[];
  agentsNote: string | undefined;
  onCreated: (detail: TaskDetailData) => void;
  onCancel: () => void;
};

function CreatePanel({ api, projectId, agents, agentsNote, onCreated, onCancel }: CreateProps) {
  const [values, setValues] = useState<TaskFormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<FormMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const requestFocus = useFocusRequest();

  function fail(next: FieldErrors, text: string): void {
    setErrors(next);
    setMessage({ tone: "error", text });
    const first = firstErrorKey(next, values.criteria.length);
    requestFocus(first === undefined ? FORM_MESSAGE_ID : fieldDomId(first));
  }

  async function submit(): Promise<void> {
    const built = buildCreateInput(projectId, values);
    if (!built.ok) {
      fail(built.errors, "Dữ liệu chưa hợp lệ: hãy sửa các trường được đánh dấu.");
      return;
    }
    setBusy(true);
    setMessage(null);
    setErrors({});
    const outcome = await api.createTask(built.value);
    setBusy(false);
    if (outcome.result.ok) {
      onCreated(outcome.result.data);
      return;
    }
    const { error } = outcome.result;
    const field = fieldOfErrorCode(error.code);
    if (field !== undefined) {
      fail({ [field]: error.message }, "Chưa tạo được task: hãy sửa trường được đánh dấu rồi thử lại.");
      return;
    }
    const unknown = error.kind === "network" ? " Kết quả chưa xác định; hãy kiểm tra danh sách task trước khi tạo lại." : "";
    setMessage({ tone: "error", text: `${error.message}${unknown}` });
    requestFocus(FORM_MESSAGE_ID);
  }

  return (
    <FocusCard id="task-create-heading" title="Tạo task mới">
      <TaskForm
        mode="create"
        values={values}
        errors={errors}
        agents={agents}
        agentsNote={agentsNote}
        busy={busy}
        message={message}
        submitLabel="Tạo task"
        onChange={setValues}
        onSubmit={() => { void submit(); }}
        onCancel={onCancel}
      />
    </FocusCard>
  );
}

type Applied = { q: string; lifecycle: (typeof LIFECYCLE_FILTERS)[number]["value"]; limit: number };

type WorkspaceProps = {
  api: TasksApi;
  choice: ProjectChoice;
  taskId: string;
  events: ShellContext["stream"]["events"]["events"];
  streamOpen: boolean;
  agents: readonly AgentConfig[];
  agentsNote: string | undefined;
  onOpenTask: (taskId: string | null) => void;
};

function Workspace({ api, choice, taskId, events, streamOpen, agents, agentsNote, onOpenTask }: WorkspaceProps) {
  const { projectId } = choice;
  const [queryText, setQueryText] = useState("");
  const [applied, setApplied] = useState<Applied>({ q: "", lifecycle: "all", limit: DEFAULT_LIMIT });
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const requestFocus = useFocusRequest();
  const taskSeq = latestTaskEventSeq(events, projectId);

  const filter: TaskListFilter = {
    q: applied.q,
    limit: applied.limit,
    ...(applied.lifecycle === "all" ? {} : { lifecycle: applied.lifecycle }),
  };
  const list = useRemote(
    (signal) => api.listTasks(projectId, filter, signal),
    `list:${projectId}:${applied.q}:${applied.lifecycle}:${String(applied.limit)}`,
    taskSeq,
  );
  const all = useRemote((signal) => api.listTasks(projectId, { limit: 1000 }, signal), `all:${projectId}`, taskSeq);
  const projectTasks = all.state.data?.tasks ?? [];
  const projectDependencies = all.state.data?.dependencies ?? [];

  function reloadBoth(): void {
    list.reload();
    all.reload();
  }

  function search(): void {
    setApplied({ ...applied, q: queryText.trim() });
  }

  function open(id: string): void {
    setCreating(false);
    setNotice(null);
    onOpenTask(id);
    requestFocus("task-detail-heading");
  }

  return (
    <div className="task-workspace">
      <div className="task-toolbar">
        <Button
          type="primary"
          icon={<PlusOutlined aria-hidden />}
          disabled={choice.archived}
          aria-describedby={choice.archived ? "task-archived-note" : undefined}
          onClick={() => {
            setCreating(true);
            setNotice(null);
            onOpenTask(null);
            requestFocus("task-create-heading");
          }}
        >
          Tạo task mới
        </Button>
      </div>
      {choice.archived ? (
        <Alert className="ui-notice" id="task-archived-note" type="info" showIcon role="note" title={ARCHIVED_CREATE_TEXT} />
      ) : null}
      {notice === null ? null : <Alert className="ui-notice" type="success" showIcon role="status" title={notice} />}
      {streamOpen ? null : <Alert className="ui-notice" type="warning" showIcon role="status" title={STREAM_STALE_TEXT} />}

      <SectionCard title="Danh sách task">
        <Form className="task-filters" layout="vertical" role="search" onFinish={search}>
          <Row gutter={[16, 0]}>
            <Col xs={24} md={10}>
              <Form.Item label="Tìm theo tiêu đề hoặc mô tả" htmlFor="task-search">
                <Input
                  id="task-search"
                  type="search"
                  value={queryText}
                  maxLength={200}
                  onChange={(event) => { setQueryText(event.target.value); }}
                />
              </Form.Item>
            </Col>
            <Col xs={12} md={7}>
              <Form.Item label="Trạng thái" htmlFor="task-lifecycle-filter">
                <Select
                  id="task-lifecycle-filter"
                  value={applied.lifecycle}
                  options={LIFECYCLE_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
                  onChange={(value: string) => {
                    if (isLifecycleFilterValue(value)) setApplied({ ...applied, lifecycle: value });
                  }}
                />
              </Form.Item>
            </Col>
            <Col xs={12} md={7}>
              <Form.Item label="Giới hạn số task" htmlFor="task-limit">
                <Select
                  id="task-limit"
                  value={applied.limit}
                  options={LIMIT_OPTIONS.map((option) => ({ value: option, label: String(option) }))}
                  onChange={(value: number) => {
                    if (isLimitOption(value)) setApplied({ ...applied, limit: value });
                  }}
                />
              </Form.Item>
            </Col>
          </Row>
          <Space wrap size={[8, 8]} className="task-filters__actions">
            <Button htmlType="submit" icon={<SearchOutlined aria-hidden />}>Tìm</Button>
            <Button icon={<ReloadOutlined aria-hidden />} onClick={reloadBoth}>Làm mới</Button>
          </Space>
        </Form>
        <ListBody
          state={list.state}
          agents={agents}
          selectedId={taskId === "" ? null : taskId}
          limit={applied.limit}
          onSelect={open}
          onRetry={list.reload}
        />
      </SectionCard>

      {all.state.data === null ? null : <DependencyMap tasks={projectTasks} dependencies={projectDependencies} onOpen={open} />}

      {creating ? (
        <CreatePanel
          api={api}
          projectId={projectId}
          agents={agents}
          agentsNote={agentsNote}
          onCreated={(detail) => {
            reloadBoth();
            setCreating(false);
            setNotice(`Đã tạo task «${detail.task.title}».`);
            onOpenTask(detail.task.taskId);
            requestFocus("task-detail-heading");
          }}
          onCancel={() => { setCreating(false); }}
        />
      ) : null}

      {taskId !== "" && !creating ? (
        <TaskDetail
          key={taskId}
          api={api}
          projectId={projectId}
          taskId={taskId}
          refreshKey={taskSeq}
          agents={agents}
          agentsNote={agentsNote}
          projectTasks={projectTasks}
          projectDependencies={projectDependencies}
          graphLoaded={all.state.data !== null}
          onChanged={reloadBoth}
          onOpen={open}
        />
      ) : null}
    </div>
  );
}

export type TasksPageProps = {
  stream: EventStreamSnapshot;
  api?: TasksApi;
};

/** MOD-04 UI: tasks of one project at `/tasks?project=<id>&task=<id>`. One shared event stream, no second EventSource. */
export function TasksPage({ stream, api = tasksApi }: TasksPageProps) {
  const [params, setParams] = useSearchParams();
  const projectId = params.get(PROJECT_PARAM) ?? "";
  const taskId = params.get(TASK_PARAM) ?? "";
  const events = stream.events.events;
  const projects = useRemote((signal) => api.listProjects(signal), "projects", latestProjectEventSeq(events));
  const agents = useRemote((signal) => api.listAgents(signal), "agents", latestAgentEventSeq(events));
  const agentList = agents.state.data ?? [];
  const agentsNote = agents.state.phase === "error" && agents.state.data === null ? AGENTS_UNAVAILABLE_TEXT : undefined;
  const choices = projectChoices(projects.state.data ?? []);
  const choice = choices.find((candidate) => candidate.projectId === projectId);

  function selectProject(next: string): void {
    setParams(next === "" ? {} : { [PROJECT_PARAM]: next });
  }

  function openTask(id: string | null): void {
    setParams(id === null ? { [PROJECT_PARAM]: projectId } : { [PROJECT_PARAM]: projectId, [TASK_PARAM]: id });
  }

  let body;
  if (projects.state.data === null) {
    body =
      projects.state.phase === "error" ? (
        <LoadErrorAlert
          message={describeLoadError(projects.state.error)}
          onRetry={projects.state.error.kind === "session_required" ? undefined : projects.reload}
        />
      ) : (
        <LoadingBlock label={PROJECTS_LOADING_TEXT} />
      );
  } else if (choices.length === 0) {
    body = (
      <Alert
        type="info"
        showIcon
        role="note"
        title={NO_PROJECTS_TEXT}
        action={<Link to={PROJECTS_ROUTE}>Đi tới trang Projects</Link>}
      />
    );
  } else {
    body = (
      <>
        <ProjectPicker choices={choices} value={choice?.projectId ?? ""} onChange={selectProject} />
        {projectId === "" ? <p className="ui-muted">{PICK_PROJECT_TEXT}</p> : null}
        {projectId !== "" && !isUuid(projectId) ? <LiveMessage tone="error" text={INVALID_PROJECT_TEXT} /> : null}
        {projectId !== "" && isUuid(projectId) && choice === undefined ? (
          <LiveMessage
            tone="error"
            text="Không tìm thấy project này trong danh sách; có thể nó không còn tồn tại. Hãy chọn project khác."
          />
        ) : null}
        {choice === undefined ? null : (
          <Workspace
            key={choice.projectId}
            api={api}
            choice={choice}
            taskId={taskId}
            events={events}
            streamOpen={stream.status === "open"}
            agents={agentList}
            agentsNote={agentsNote}
            onOpenTask={openTask}
          />
        )}
      </>
    );
  }

  return (
    <article className="tasks-page">
      <PageHeader
        title="Tasks"
        description="Quản lý task theo project: trạng thái, người phụ trách theo vai trò, dependency và tiêu chí nghiệm thu. Task chỉ hoàn tất khi có bằng chứng đã xác minh do hệ thống ghi nhận."
      />
      {body}
    </article>
  );
}

/** Route element: takes the shared event stream from the shell's outlet context. */
export function TasksRoute() {
  const { stream } = useOutletContext<ShellContext>();
  return <TasksPage stream={stream} />;
}
