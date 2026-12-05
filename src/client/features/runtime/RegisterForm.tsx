import type { FormEvent } from "react";
import { RUNTIME_KINDS } from "../../../shared/contracts/index.js";
import {
  isRuntimeKind,
  KIND_FILE_HINTS,
  KIND_LABELS,
  type RegisterValues,
} from "./runtimeView.js";
import "../agents/agents.css";
import "./runtime.css";

export const REGISTER_PATH_ID = "runtime-register-path";
const KIND_ID = "runtime-register-kind";
const PATH_HINT_ID = "runtime-register-path-hint";
const PATH_ERROR_ID = "runtime-register-path-error";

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

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!inactive) onSubmit();
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="form-field">
        <label htmlFor={KIND_ID}>Loại runtime</label>
        <select
          id={KIND_ID}
          value={values.kind}
          onChange={(event) => {
            const kind = event.target.value;
            if (isRuntimeKind(kind)) onChange({ ...values, kind });
          }}
        >
          {RUNTIME_KINDS.map((kind) => (
            <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
          ))}
        </select>
      </div>
      <div className="form-field">
        <label htmlFor={REGISTER_PATH_ID}>Đường dẫn tuyệt đối tới tệp thực thi</label>
        <p id={PATH_HINT_ID} className="form-field__hint">
          Tên tệp phải là <code>{KIND_FILE_HINTS[values.kind]}</code> (trên Windows là <code>{KIND_FILE_HINTS[values.kind]}.exe</code>; không nhận <code>.cmd</code>/<code>.bat</code>).
          Ví dụ: <code>/usr/local/bin/{KIND_FILE_HINTS[values.kind]}</code>. Agent OS chỉ chạy tệp này với các tham số cố định để đọc phiên bản và trạng thái đăng nhập.
        </p>
        <input
          id={REGISTER_PATH_ID}
          type="text"
          value={values.executablePath}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={pathError === undefined ? undefined : true}
          aria-describedby={describedBy}
          onChange={(event) => { onChange({ ...values, executablePath: event.target.value }); }}
        />
        {pathError === undefined ? null : <p id={PATH_ERROR_ID} className="form-field__error">{pathError}</p>}
      </div>
      <div className="btn-row">
        <button type="submit" className="btn" aria-disabled={inactive}>
          {busy ? "Đang đăng ký…" : "Đăng ký runtime"}
        </button>
      </div>
    </form>
  );
}
