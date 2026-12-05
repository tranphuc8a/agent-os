import { useState, type FormEvent } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import { z } from "zod";
import type { AgentConfig, TaskDetail as TaskDetailData, TaskList as TaskListData } from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import type { ShellContext } from "../../app/AppLayout.js";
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
import "../agents/agents.css";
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
    <div className="form-field">
      <label htmlFor="task-project-picker">Project</label>
      <select
        id="task-project-picker"
        value={value}
        onChange={(event) => { onChange(event.target.value); }}
      >
        <option value="">(Chọn project)</option>
        {choices.map((choice) => (
          <option key={choice.projectId} value={choice.projectId}>{choice.label}</option>
        ))}
      </select>
    </div>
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
        <div>
          <p className="result result--error" role="alert">{describeLoadError(state.error)}</p>
          {state.error.kind === "session_required" ? null : (
            <button type="button" className="btn btn--secondary" onClick={onRetry}>Thử tải lại</button>
          )}
        </div>
      );
    }
    return <p className="muted" role="status">{LOADING_TEXT}</p>;
  }
  return (
    <>
      {state.phase === "error" ? (
        <p className="notice" role="alert">{describeLoadError(state.error)} Dữ liệu bên dưới có thể đã cũ.</p>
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
    <section className="card" aria-labelledby="task-create-heading">
      <h2 id="task-create-heading" tabIndex={-1}>Tạo task mới</h2>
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
    </section>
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

  function search(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setApplied({ ...applied, q: queryText.trim() });
  }

  function open(id: string): void {
    setCreating(false);
    setNotice(null);
    onOpenTask(id);
    requestFocus("task-detail-heading");
  }

  return (
    <>
      <p>
        <button
          type="button"
          className="btn"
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
        </button>
      </p>
      {choice.archived ? <p className="notice" id="task-archived-note">{ARCHIVED_CREATE_TEXT}</p> : null}
      {notice === null ? null : <p className="result result--ok" role="status">{notice}</p>}
      {streamOpen ? null : <p className="notice" role="status">{STREAM_STALE_TEXT}</p>}

      <section className="card" aria-labelledby="task-list-heading">
        <h2 id="task-list-heading">Danh sách task</h2>
        <form className="task-filters" role="search" onSubmit={search}>
          <div className="form-field">
            <label htmlFor="task-search">Tìm theo tiêu đề hoặc mô tả</label>
            <input
              id="task-search"
              type="search"
              value={queryText}
              maxLength={200}
              onChange={(event) => { setQueryText(event.target.value); }}
            />
          </div>
          <div className="form-field">
            <label htmlFor="task-lifecycle-filter">Trạng thái</label>
            <select
              id="task-lifecycle-filter"
              value={applied.lifecycle}
              onChange={(event) => {
                const value = event.target.value;
                if (isLifecycleFilterValue(value)) setApplied({ ...applied, lifecycle: value });
              }}
            >
              {LIFECYCLE_FILTERS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="task-limit">Giới hạn số task</label>
            <select
              id="task-limit"
              value={String(applied.limit)}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (isLimitOption(value)) setApplied({ ...applied, limit: value });
              }}
            >
              {LIMIT_OPTIONS.map((option) => (
                <option key={option} value={String(option)}>{String(option)}</option>
              ))}
            </select>
          </div>
          <div className="btn-row">
            <button type="submit" className="btn btn--secondary">Tìm</button>
            <button type="button" className="btn btn--secondary" onClick={reloadBoth}>Làm mới</button>
          </div>
        </form>
        <ListBody
          state={list.state}
          agents={agents}
          selectedId={taskId === "" ? null : taskId}
          limit={applied.limit}
          onSelect={open}
          onRetry={list.reload}
        />
      </section>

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
    </>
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
        <div>
          <p className="result result--error" role="alert">{describeLoadError(projects.state.error)}</p>
          {projects.state.error.kind === "session_required" ? null : (
            <button type="button" className="btn btn--secondary" onClick={projects.reload}>Thử tải lại</button>
          )}
        </div>
      ) : (
        <p className="muted" role="status">{PROJECTS_LOADING_TEXT}</p>
      );
  } else if (choices.length === 0) {
    body = (
      <p className="notice">
        {NO_PROJECTS_TEXT} <Link to={PROJECTS_ROUTE}>Đi tới trang Projects</Link>
      </p>
    );
  } else {
    body = (
      <>
        <ProjectPicker choices={choices} value={choice?.projectId ?? ""} onChange={selectProject} />
        {projectId === "" ? <p className="muted">{PICK_PROJECT_TEXT}</p> : null}
        {projectId !== "" && !isUuid(projectId) ? <p className="result result--error" role="alert">{INVALID_PROJECT_TEXT}</p> : null}
        {projectId !== "" && isUuid(projectId) && choice === undefined ? (
          <p className="result result--error" role="alert">
            Không tìm thấy project này trong danh sách; có thể nó không còn tồn tại. Hãy chọn project khác.
          </p>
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
    <article className="page tasks-page">
      <header className="page__header">
        <h1>Tasks</h1>
      </header>
      <p className="lead">
        Quản lý task theo project: trạng thái, người phụ trách theo vai trò, dependency và tiêu chí nghiệm thu. Task chỉ
        hoàn tất khi có bằng chứng đã xác minh do hệ thống ghi nhận.
      </p>
      {body}
    </article>
  );
}

/** Route element: takes the shared event stream from the shell's outlet context. */
export function TasksRoute() {
  const { stream } = useOutletContext<ShellContext>();
  return <TasksPage stream={stream} />;
}
