import { useEffect, useRef, useState } from "react";
import {
  TASK_ERROR_CODES,
  type AgentConfig,
  type Dependency,
  type TaskDetail as TaskDetailData,
  type TaskView,
} from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { useFocusRequest } from "../agents/useFocusRequest.js";
import { useRemote } from "../projects/useRemote.js";
import type { TasksApi } from "./tasksApi.js";
import { CriteriaPanel } from "./CriteriaPanel.js";
import { DependencyPanel } from "./DependencyPanel.js";
import { HistoryList } from "./HistoryList.js";
import { RoleList } from "./RoleList.js";
import { StatusPanel, TERMINAL_TEXT } from "./StatusPanel.js";
import { TaskStatusBadge } from "./TaskBadges.js";
import { fieldDomId, FORM_MESSAGE_ID, TaskForm, type FormMessage } from "./TaskForm.js";
import {
  agentIndex,
  buildUpdateInput,
  dispatchText,
  fieldOfErrorCode,
  firstErrorKey,
  formatDateTime,
  formFromTask,
  isDirty,
  isTerminalTask,
  NO_CHANGES_TEXT,
  PRIORITY_LABELS,
  roleGroups,
  shortId,
  type FieldErrors,
  type TaskFormValues,
} from "./tasksView.js";
import "./tasks.css";

export const DETAIL_HEADING_ID = "task-detail-heading";
export const DETAIL_LOADING_TEXT = "Đang tải task…";
export const STALE_TEXT =
  "Task đã được thay đổi ở nơi khác trong lúc bạn sửa. Thay đổi chưa lưu của bạn vẫn còn trong form; lưu lúc này sẽ bị từ chối. Hãy tải lại task để lấy bản mới.";

/** Read-only summary: facts, three separate role lines, description. */
export function TaskSummary({ task, agents }: { task: TaskView; agents: readonly AgentConfig[] }) {
  return (
    <>
      <p>
        <TaskStatusBadge lifecycle={task.lifecycle} />{" "}
        <span className="task-priority">Ưu tiên: {PRIORITY_LABELS[task.priority]}</span>{" "}
        <span className={task.dispatchEligible ? "task-dispatch task-dispatch--yes" : "task-dispatch"}>
          {dispatchText(task.dispatchEligible)}
        </span>
      </p>
      <p className="muted">
        Mã <code>{shortId(task.taskId)}</code> · tạo <time dateTime={task.createdAt}>{formatDateTime(task.createdAt)}</time>
        {" · "}cập nhật <time dateTime={task.updatedAt}>{formatDateTime(task.updatedAt)}</time>
      </p>
      <RoleList groups={roleGroups(task, agentIndex(agents))} />
      {task.description === undefined ? (
        <p className="muted">Chưa có mô tả.</p>
      ) : (
        <pre className="task-description">{task.description}</pre>
      )}
    </>
  );
}

type Props = {
  api: TasksApi;
  projectId: string;
  taskId: string;
  refreshKey: number;
  agents: readonly AgentConfig[];
  agentsNote?: string | undefined;
  projectTasks: readonly TaskView[];
  projectDependencies: readonly Dependency[];
  graphLoaded: boolean;
  onChanged: () => void;
  onOpen: (taskId: string) => void;
};

export function TaskDetail({
  api,
  projectId,
  taskId,
  refreshKey,
  agents,
  agentsNote,
  projectTasks,
  projectDependencies,
  graphLoaded,
  onChanged,
  onOpen,
}: Props) {
  const remote = useRemote((signal) => api.getTask(projectId, taskId, signal), `task:${projectId}:${taskId}`, refreshKey);
  const latest = remote.state.data;
  const [base, setBase] = useState<TaskView | null>(null);
  const [values, setValues] = useState<TaskFormValues | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<FormMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const baseRef = useRef<TaskView | null>(null);
  const valuesRef = useRef<TaskFormValues | null>(null);
  const forceRef = useRef(false);
  const requestFocus = useFocusRequest();

  useEffect(() => {
    if (latest === null) return;
    const force = forceRef.current;
    forceRef.current = false;
    const currentBase = baseRef.current;
    const currentValues = valuesRef.current;
    if (force || currentBase === null || currentValues === null || !isDirty(currentBase, currentValues)) {
      const next = formFromTask(latest.task);
      baseRef.current = latest.task;
      valuesRef.current = next;
      setBase(latest.task);
      setValues(next);
      setConflict(false);
    }
  }, [latest]);

  function reloadForced(): void {
    forceRef.current = true;
    setErrors({});
    setMessage(null);
    remote.reload();
  }

  function adoptDetail(detail: TaskDetailData, force: boolean): void {
    forceRef.current = force;
    remote.apply(detail);
    onChanged();
  }

  function failWith(error: ApiClientError): void {
    const field = fieldOfErrorCode(error.code);
    if (error.code === TASK_ERROR_CODES.updateConflict) setConflict(true);
    if (field !== undefined) {
      setErrors({ [field]: error.message });
      setMessage({ tone: "error", text: "Chưa lưu được: hãy sửa trường được đánh dấu rồi thử lại." });
      requestFocus(fieldDomId(field));
      return;
    }
    const unknown = error.kind === "network" ? " Kết quả chưa xác định; hãy tải lại task để kiểm tra trước khi thử lại." : "";
    setMessage({ tone: "error", text: `${error.message}${unknown}` });
    requestFocus(FORM_MESSAGE_ID);
  }

  async function save(): Promise<void> {
    if (base === null || values === null) return;
    const built = buildUpdateInput(base, values);
    if (!built.ok) {
      if (built.unchanged === true) {
        setErrors({});
        setMessage({ tone: "info", text: NO_CHANGES_TEXT });
        requestFocus(FORM_MESSAGE_ID);
        return;
      }
      setErrors(built.errors);
      setMessage({ tone: "error", text: "Dữ liệu chưa hợp lệ: hãy sửa các trường được đánh dấu." });
      const first = firstErrorKey(built.errors, 0);
      requestFocus(first === undefined ? FORM_MESSAGE_ID : fieldDomId(first));
      return;
    }
    setBusy(true);
    setMessage(null);
    setErrors({});
    const outcome = await api.updateTask(built.value);
    setBusy(false);
    if (!outcome.result.ok) {
      failWith(outcome.result.error);
      return;
    }
    setMessage({ tone: "ok", text: "Đã lưu thay đổi." });
    adoptDetail(outcome.result.data, true);
    requestFocus(FORM_MESSAGE_ID);
  }

  if (latest === null) {
    if (remote.state.phase === "error") {
      return (
        <div>
          <p className="result result--error" role="alert">{remote.state.error.message}</p>
          {remote.state.error.kind === "session_required" ? null : (
            <button type="button" className="btn btn--secondary" onClick={remote.reload}>Thử tải lại</button>
          )}
        </div>
      );
    }
    return <p className="muted" role="status">{DETAIL_LOADING_TEXT}</p>;
  }

  const { task } = latest;
  const terminal = isTerminalTask(task.lifecycle);
  const stale = base !== null && task.updatedAt !== base.updatedAt;

  return (
    <section className="card task-detail" aria-labelledby={DETAIL_HEADING_ID}>
      <h2 id={DETAIL_HEADING_ID} tabIndex={-1}>Chi tiết task «{task.title}»</h2>
      {remote.state.phase === "error" ? (
        <p className="notice" role="alert">Không làm mới được task; dữ liệu bên dưới có thể đã cũ.</p>
      ) : null}
      <TaskSummary task={task} agents={agents} />

      {stale || conflict ? (
        <div className="notice" role="alert">
          <p>{conflict ? "Lưu bị từ chối vì task đã đổi ở nơi khác. Chưa có gì được lưu." : STALE_TEXT}</p>
          <button type="button" className="btn btn--secondary" onClick={reloadForced}>
            Tải lại task (bỏ thay đổi chưa lưu)
          </button>
        </div>
      ) : null}

      <StatusPanel
        api={api}
        task={task}
        onDetail={(detail) => { adoptDetail(detail, false); }}
        onReload={reloadForced}
      />

      <section className="card" aria-labelledby="task-edit-heading">
        <h3 id="task-edit-heading">Sửa task</h3>
        {terminal ? (
          <p className="notice">{TERMINAL_TEXT}</p>
        ) : values === null ? (
          <p className="muted" role="status">{DETAIL_LOADING_TEXT}</p>
        ) : (
          <TaskForm
            mode="edit"
            values={values}
            errors={errors}
            agents={agents}
            agentsNote={agentsNote}
            busy={busy}
            message={message}
            submitLabel="Lưu thay đổi"
            onChange={(next) => {
              valuesRef.current = next;
              setValues(next);
            }}
            onSubmit={() => { void save(); }}
          />
        )}
      </section>

      <CriteriaPanel api={api} detail={latest} onDetail={(detail) => { adoptDetail(detail, false); }} />

      <DependencyPanel
        api={api}
        detail={latest}
        projectTasks={projectTasks}
        projectDependencies={projectDependencies}
        graphLoaded={graphLoaded}
        onDetail={(detail) => { adoptDetail(detail, false); }}
        onOpen={onOpen}
      />

      <section className="card" aria-labelledby="task-history-heading">
        <h3 id="task-history-heading">Lịch sử trạng thái</h3>
        <HistoryList history={latest.history} />
      </section>
    </section>
  );
}
