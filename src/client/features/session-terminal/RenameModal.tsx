import { Alert, Form, Input, Modal } from "antd";
import { useEffect, useState } from "react";
import { SESSION_NAME_MAX_LENGTH } from "../../../shared/contracts/index.js";
import { checkSessionName } from "./sessionsView.js";

export type RenameModalProps = {
  open: boolean;
  initialName: string;
  busy: boolean;
  error?: string | undefined;
  onSubmit: (name: string) => void;
  onCancel: () => void;
};

/** Rename dialog: 1–120 characters without control characters, checked before anything is sent; the text stays on failure. */
export function RenameModal({ open, initialName, busy, error, onSubmit, onCancel }: RenameModalProps) {
  const [value, setValue] = useState(initialName);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (open) {
      setValue(initialName);
      setProblem(undefined);
    }
  }, [open, initialName]);

  function submit(): void {
    const checked = checkSessionName(value);
    if (!checked.ok) {
      setProblem(checked.message);
      return;
    }
    setProblem(undefined);
    onSubmit(checked.value);
  }

  return (
    <Modal
      open={open}
      title="Đổi tên phiên"
      okText="Lưu tên"
      cancelText="Hủy"
      confirmLoading={busy}
      onOk={submit}
      onCancel={onCancel}
      destroyOnHidden
    >
      {error === undefined ? null : <Alert type="error" showIcon role="none" title={error} style={{ marginBottom: 12 }} />}
      <Form layout="vertical" onFinish={submit}>
        <Form.Item
          label="Tên phiên"
          htmlFor="st-rename-input"
          {...(problem === undefined ? {} : { validateStatus: "error" as const, help: problem })}
        >
          <Input
            id="st-rename-input"
            value={value}
            maxLength={SESSION_NAME_MAX_LENGTH + 20}
            showCount={{ formatter: ({ count }) => `${String(count)}/${String(SESSION_NAME_MAX_LENGTH)}` }}
            autoFocus
            onChange={(event) => {
              setValue(event.target.value);
            }}
            onPressEnter={submit}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
