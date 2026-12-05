import { Alert, Button, Form, Input, Space } from "antd";
import { useState } from "react";
import { TASK_ERROR_CODES, type TaskDetail, type TaskLifecycle, type TaskView } from "../../../shared/contracts/index.js";
import { LiveMessage, type LiveTone } from "../../ui/LiveMessage.js";
import { useFocusRequest } from "../agents/useFocusRequest.js";
import { ACCEPTANCE_EXPLANATION, type TasksApi } from "./tasksApi.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { TaskStatusBadge } from "./TaskBadges.js";
import { SubSection } from "./TaskSections.js";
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

export const STATUS_MESSAGE_ID = "task-status-message";
export const TERMINAL_TEXT =
  "Task đã ở trạng thái cuối nên chỉ đọc: không sửa, không đổi trạng thái, không thêm dependency hay bằng chứng.";
export const RESERVED_TEXT =
  "Trạng thái “Bị chặn” và “Thất bại” do hệ thống đặt (đánh giá phụ thuộc, thực thi) nên không có nút chọn chúng.";

const targetButtonId = (target: TaskLifecycle): string => `task-status-${target}`;

type Message = { tone: LiveTone; text: string; conflict?: boolean };

type ActionsProps = {
  task: TaskView;
  busy: boolean;
  onRequest: (target: TaskLifecycle) => void;
};

/** One button per transition the browser may request; none for a terminal task. Presentational. */
export function StatusActions({ task, busy, onRequest }: ActionsProps) {
  if (isTerminalTask(task.lifecycle)) {
    return <Alert className="ui-notice" type="info" showIcon role="note" title={TERMINAL_TEXT} />;
  }
  const targets = browserTargets(task.lifecycle);
  return (
    <>
      <Space wrap size={[8, 8]}>
        {targets.map((target) => (
          <Button
            key={target}
            id={targetButtonId(target)}
            danger={target === "cancelled"}
            disabled={busy}
            onClick={() => {
              onRequest(target);
            }}
          >
            {transitionLabel(task.lifecycle, target)}
          </Button>
        ))}
      </Space>
      <p className="ui-muted task-status-note">{RESERVED_TEXT}</p>
      {targets.includes("completed") ? (
        <p className="ui-muted">Hoàn tất: {ACCEPTANCE_EXPLANATION}</p>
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
      setMessage({ tone: "success", text: `Đã chuyển task sang “${describeTaskLifecycle(target).label}”.` });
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
      tone: acceptance ? "warning" : "error",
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
  const tone: LiveTone | null = message === null ? null : message.tone;
  return (
    <SubSection id="task-status-heading" title="Trạng thái">
      <p>
        Hiện tại: <TaskStatusBadge lifecycle={task.lifecycle} />
      </p>

      <LiveMessage id={STATUS_MESSAGE_ID} focusable tone={tone} text={message?.text} />
      {message?.conflict === true ? (
        <Button className="task-status-reload" onClick={onReload}>
          Tải lại task
        </Button>
      ) : null}

      {terminal ? null : (
        <Form layout="vertical" disabled={busy} onFinish={() => undefined}>
          <Form.Item label="Lý do (tùy chọn, ghi vào lịch sử)" htmlFor="task-status-reason">
            <Input
              id="task-status-reason"
              value={reason}
              maxLength={MAX_REASON_LENGTH}
              onChange={(event) => {
                setReason(event.target.value);
              }}
            />
          </Form.Item>
        </Form>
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
          destructive={confirming === "cancelled"}
          error={confirmError}
          onConfirm={() => {
            void confirm();
          }}
          onCancel={closeConfirm}
        />
      )}
    </SubSection>
  );
}
