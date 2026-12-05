import { useState } from "react";
import { TASK_ERROR_CODES, type TaskDetail, type TaskLifecycle, type TaskView } from "../../../shared/contracts/index.js";
import { useFocusRequest } from "../agents/useFocusRequest.js";
import { ACCEPTANCE_EXPLANATION, type TasksApi } from "./tasksApi.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { TaskStatusBadge } from "./TaskBadges.js";
import {
  browserTargets,
  buildStatusInput,
  confirmationLines,
  describeTaskLifecycle,
  isTerminalTask,
  MAX_REASON_LENGTH,
  needsConfirmation,
  transitionLabel,
} from "./tasksView.js";
import "./tasks.css";

export const STATUS_MESSAGE_ID = "task-status-message";
export const TERMINAL_TEXT =
  "Task đã ở trạng thái cuối nên chỉ đọc: không sửa, không đổi trạng thái, không thêm dependency hay bằng chứng.";
export const RESERVED_TEXT =
  "Trạng thái “Bị chặn” và “Thất bại” do hệ thống đặt (đánh giá phụ thuộc, thực thi) nên không có nút chọn chúng.";

const targetButtonId = (target: TaskLifecycle): string => `task-status-${target}`;

type Message = { tone: "ok" | "error" | "acceptance"; text: string; conflict?: boolean };

type ActionsProps = {
  task: TaskView;
  busy: boolean;
  onRequest: (target: TaskLifecycle) => void;
};

/** One button per transition the browser may request; none for a terminal task. Presentational. */
export function StatusActions({ task, busy, onRequest }: ActionsProps) {
  if (isTerminalTask(task.lifecycle)) {
    return <p className="notice">{TERMINAL_TEXT}</p>;
  }
  const targets = browserTargets(task.lifecycle);
  return (
    <>
      <div className="btn-row">
        {targets.map((target) => (
          <button
            key={target}
            type="button"
            id={targetButtonId(target)}
            className={target === "cancelled" ? "btn btn--secondary btn--danger-outline" : "btn btn--secondary"}
            disabled={busy}
            onClick={() => { onRequest(target); }}
          >
            {transitionLabel(task.lifecycle, target)}
          </button>
        ))}
      </div>
      <p className="muted">{RESERVED_TEXT}</p>
      {targets.includes("completed") ? (
        <p className="muted">Hoàn tất: {ACCEPTANCE_EXPLANATION}</p>
      ) : null}
    </>
  );
}

type Props = {
  api: TasksApi;
  task: TaskView;
  onDetail: (detail: TaskDetail) => void;
  onReload: () => void;
};

export function StatusPanel({ api, task, onDetail, onReload }: Props) {
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<TaskLifecycle | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const requestFocus = useFocusRequest();

  async function run(target: TaskLifecycle): Promise<boolean> {
    const built = buildStatusInput(task, target, reason);
    if (!built.ok) {
      setMessage({ tone: "error", text: built.error });
      requestFocus(STATUS_MESSAGE_ID);
      return false;
    }
    setBusy(true);
    const outcome = await api.setStatus(built.value);
    setBusy(false);
    if (outcome.result.ok) {
      setMessage({ tone: "ok", text: `Đã chuyển task sang “${describeTaskLifecycle(target).label}”.` });
      setReason("");
      onDetail(outcome.result.data);
      requestFocus(STATUS_MESSAGE_ID);
      return true;
    }
    const { error } = outcome.result;
    const acceptance =
      error.code === TASK_ERROR_CODES.acceptanceMissing || error.code === TASK_ERROR_CODES.acceptanceUnavailable;
    const unknown = error.kind === "network" ? " Kết quả chưa xác định; hãy tải lại task để kiểm tra trước khi thử lại." : "";
    setMessage({
      tone: acceptance ? "acceptance" : "error",
      text: `${error.message}${unknown}`,
      conflict: error.code === TASK_ERROR_CODES.updateConflict,
    });
    setConfirmError(error.message);
    requestFocus(STATUS_MESSAGE_ID);
    return false;
  }

  function request(target: TaskLifecycle): void {
    if (needsConfirmation(target)) {
      setConfirmError(null);
      setConfirming(target);
      return;
    }
    void run(target);
  }

  function closeConfirm(): void {
    const target = confirming;
    setConfirming(null);
    setConfirmError(null);
    if (target !== null) requestFocus(targetButtonId(target));
  }

  async function confirm(): Promise<void> {
    if (confirming === null) return;
    const done = await run(confirming);
    if (done) setConfirming(null);
  }

  const terminal = isTerminalTask(task.lifecycle);
  return (
    <section className="card" aria-labelledby="task-status-heading">
      <h3 id="task-status-heading">Trạng thái</h3>
      <p>
        Hiện tại: <TaskStatusBadge lifecycle={task.lifecycle} />
      </p>

      <p
        id={STATUS_MESSAGE_ID}
        tabIndex={-1}
        className={
          message === null
            ? "visually-hidden"
            : message.tone === "ok"
              ? "result result--ok"
              : message.tone === "acceptance"
                ? "notice task-notice"
                : "result result--error"
        }
        role={message?.tone === "error" ? "alert" : "status"}
      >
        {message?.text ?? ""}
      </p>
      {message?.conflict === true ? (
        <button type="button" className="btn btn--secondary" onClick={onReload}>Tải lại task</button>
      ) : null}

      {terminal ? null : (
        <div className="form-field">
          <label htmlFor="task-status-reason">Lý do (tùy chọn, ghi vào lịch sử)</label>
          <input
            id="task-status-reason"
            type="text"
            value={reason}
            maxLength={MAX_REASON_LENGTH}
            disabled={busy}
            onChange={(event) => { setReason(event.target.value); }}
          />
        </div>
      )}
      <StatusActions task={task} busy={busy} onRequest={request} />

      {confirming === null ? null : (
        <ConfirmDialog
          title={`${transitionLabel(task.lifecycle, confirming).replace("…", "")} task «${task.title}»?`}
          lines={confirmationLines(confirming)}
          confirmLabel={confirming === "cancelled" ? "Hủy task" : "Yêu cầu hoàn tất"}
          busyLabel="Đang gửi…"
          cancelLabel="Quay lại"
          busy={busy}
          error={confirmError}
          onConfirm={() => { void confirm(); }}
          onCancel={closeConfirm}
        />
      )}
    </section>
  );
}
