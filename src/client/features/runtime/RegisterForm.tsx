import { Button, Form, Input, Select } from "antd";
import { RUNTIME_KINDS } from "../../../shared/contracts/index.js";
import {
  isRuntimeKind,
  KIND_FILE_HINTS,
  KIND_LABELS,
  type RegisterValues,
} from "./runtimeView.js";

export const REGISTER_PATH_ID = "runtime-register-path";
const KIND_ID = "runtime-register-kind";
const PATH_HINT_ID = "runtime-register-path-hint";
const PATH_ERROR_ID = "runtime-register-path-error";

export const KIND_OPTIONS = RUNTIME_KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }));

type RegisterFormProps = {
  values: RegisterValues;
  pathError: string | undefined;
  busy: boolean;
  blocked: boolean;
  onChange: (values: RegisterValues) => void;
  onSubmit: () => void;
};

export function RegisterForm({ values, pathError, busy, blocked, onChange, onSubmit }: RegisterFormProps) {
  const inactive = busy || blocked;
  const describedBy = pathError === undefined ? PATH_HINT_ID : `${PATH_HINT_ID} ${PATH_ERROR_ID}`;
  const fileHint = KIND_FILE_HINTS[values.kind];

  return (
    <Form
      className="runtime-register-form"
      layout="vertical"
      onFinish={() => {
        if (!inactive) onSubmit();
      }}
    >
      <Form.Item label="Loại runtime" htmlFor={KIND_ID}>
        <Select
          id={KIND_ID}
          value={values.kind}
          options={KIND_OPTIONS}
          onChange={(kind: string) => {
            if (isRuntimeKind(kind)) onChange({ ...values, kind });
          }}
        />
      </Form.Item>
      <Form.Item
        label="Đường dẫn tuyệt đối tới tệp thực thi"
        htmlFor={REGISTER_PATH_ID}
        extra={
          <span id={PATH_HINT_ID}>
            Tên tệp phải là <code>{fileHint}</code> (trên Windows là <code>{fileHint}.exe</code>; không nhận <code>.cmd</code>/<code>.bat</code>).
            Ví dụ: <code>/usr/local/bin/{fileHint}</code>. Agent OS chỉ chạy tệp này với các tham số cố định để đọc phiên bản và trạng thái đăng nhập.
          </span>
        }
      >
        <Input
          id={REGISTER_PATH_ID}
          value={values.executablePath}
          autoComplete="off"
          spellCheck={false}
          status={pathError === undefined ? undefined : "error"}
          aria-invalid={pathError === undefined ? undefined : true}
          aria-describedby={describedBy}
          onChange={(event) => {
            onChange({ ...values, executablePath: event.target.value });
          }}
        />
        {pathError === undefined ? null : (
          <div className="runtime-field-error" id={PATH_ERROR_ID}>
            <span aria-hidden="true">✕ </span>
            {pathError}
          </div>
        )}
      </Form.Item>
      <Button type="primary" htmlType="submit" loading={busy} aria-disabled={inactive}>
        {busy ? "Đang đăng ký…" : "Đăng ký runtime"}
      </Button>
    </Form>
  );
}
