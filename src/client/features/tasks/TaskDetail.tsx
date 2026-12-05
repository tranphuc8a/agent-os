import { Alert, Button, Descriptions } from "antd";
import { useEffect, useRef, useState } from "react";
import {
  TASK_ERROR_CODES,
  type AgentConfig,
  type Dependency,
  type TaskDetail as TaskDetailData,
  type TaskView,
} from "../../../shared/contracts/index.js";
import type { ApiClientError } from "../../api/client.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { LoadErrorAlert } from "../../ui/LoadErrorAlert.js";
import { useFocusRequest } from "../agents/useFocusRequest.js";
import { useRemote } from "../projects/useRemote.js";
import type { TasksApi } from "./tasksApi.js";
import { CriteriaPanel } from "./CriteriaPanel.js";
import { DependencyPanel } from "./DependencyPanel.js";
import { HistoryList } from "./HistoryList.js";
import { RoleList } from "./RoleList.js";
import { StatusPanel, TERMINAL_TEXT } from "./StatusPanel.js";
import { TaskStatusBadge } from "./TaskBadges.js";
import { FocusCard, SubSection } from "./TaskSections.js";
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

export const DETAIL_HEADING_ID = "task-detail-heading";
export const DETAIL_LOADING_TEXT = "Đang tải task…";
export const STALE_TEXT =
  "Task đã được thay đổi ở nơi khác trong lúc bạn sửa. Thay đổi chưa lưu của bạn vẫn còn trong form; lưu lúc này sẽ bị từ chối. Hãy tải lại task để lấy bản mới.";

/** Read-only summary: facts, three separate role lines, description. */
export function TaskSummary({ task, agents }: { task: TaskView; agents: readonly AgentConfig[] }) {
  return (
    <>
      <Descriptions
        size="small"
        bordered
        column={{ xs: 1, md: 2 }}
        items={[
          { key: "status", label: "Trạng thái", children: <TaskStatusBadge lifecycle={task.lifecycle} /> },
          { key: "priority", label: "Ưu tiên", children: PRIORITY_LABELS[task.priority] },
          {
            key: "dispatch",
            label: "Điều phối",
            children: (
              <span className={task.dispatchEligible ? "task-dispatch task-dispatch--yes" : "task-dispatch"}>
                {dispatchText(task.dispatchEligible)}
              </span>
            ),
          },
          { key: "id", label: "Mã", children: <code>{shortId(task.taskId)}</code> },
          { key: "created", label: "Tạo lúc", children: <time dateTime={task.createdAt}>{formatDateTime(task.createdAt)}</time> },
          { key: "updated", label: "Cập nhật lúc", children: <time dateTime={task.updatedAt}>{formatDateTime(task.updatedAt)}</time> },
          { key: "roles", label: "Người phụ trách", span: "filled", children: <RoleList groups={roleGroups(task, agentIndex(agents))} /> },
        ]}
      />
      {task.description === undefined ? (
        <p className="ui-muted task-description-empty">Chưa có mô tả.</p>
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
        <FocusCard id={DETAIL_HEADING_ID} title="Chi tiết task">
          <LoadErrorAlert
            message={remote.state.error.message}
            onRetry={remote.state.error.kind === "session_required" ? undefined : remote.reload}
          />
        </FocusCard>
      );
    }
    return (
      <FocusCard id={DETAIL_HEADING_ID} title="Chi tiết task">
        <LoadingBlock label={DETAIL_LOADING_TEXT} />
      </FocusCard>
    );
  }

  const { task } = latest;
  const terminal = isTerminalTask(task.lifecycle);
  const stale = base !== null && task.updatedAt !== base.updatedAt;

  return (
    <FocusCard id={DETAIL_HEADING_ID} title={`Chi tiết task «${task.title}»`}>
      {remote.state.phase === "error" ? (
        <Alert className="ui-notice" type="warning" showIcon role="alert" title="Không làm mới được task; dữ liệu bên dưới có thể đã cũ." />
      ) : null}
      <TaskSummary task={task} agents={agents} />

      {stale || conflict ? (
        <Alert
          className="ui-notice task-stale"
          type="warning"
          showIcon
          role="alert"
          title={conflict ? "Lưu bị từ chối vì task đã đổi ở nơi khác. Chưa có gì được lưu." : STALE_TEXT}
          action={
            <Button size="small" onClick={reloadForced}>
              Tải lại task (bỏ thay đổi chưa lưu)
            </Button>
          }
        />
      ) : null}

      <StatusPanel
        api={api}
        task={task}
        onDetail={(detail) => { adoptDetail(detail, false); }}
        onReload={reloadForced}
      />

      <SubSection id="task-edit-heading" title="Sửa task">
        {terminal ? (
          <Alert type="info" showIcon role="note" title={TERMINAL_TEXT} />
        ) : values === null ? (
          <LoadingBlock label={DETAIL_LOADING_TEXT} rows={2} />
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
      </SubSection>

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

      <SubSection id="task-history-heading" title="Lịch sử trạng thái">
        <HistoryList history={latest.history} />
      </SubSection>
    </FocusCard>
  );
}
