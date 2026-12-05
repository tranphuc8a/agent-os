import type { FormEvent, ReactNode } from "react";
import {
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  AGENT_MODEL_MAX_LENGTH,
  AGENT_NAME_MAX_LENGTH,
  AGENT_OUTPUT_FORMAT_MAX_LENGTH,
  AGENT_ROLE_MAX_LENGTH,
  AGENT_RUNTIME_ID_MAX_LENGTH,
} from "../../../shared/contracts/index.js";
import type { AgentFormField, AgentFormValues, FieldErrors, ProjectOption } from "./agentsView.js";
import "./agents.css";

export const FORM_MESSAGE_ID = "agent-form-message";
export const fieldId = (field: AgentFormField): string => `agent-field-${field}`;
const errorId = (field: AgentFormField): string => `${fieldId(field)}-error`;
const hintId = (field: AgentFormField): string => `${fieldId(field)}-hint`;

export type FormMessage = { tone: "ok" | "error" | "info"; text: string };

function messageClass(message: FormMessage | null): string {
  if (message === null) return "visually-hidden";
  if (message.tone === "error") return "result result--error";
  return message.tone === "ok" ? "result result--ok" : "notice";
}

type Props = {
  mode: "create" | "edit";
  values: AgentFormValues;
  errors: FieldErrors;
  projects: readonly ProjectOption[];
  projectsNote?: string | undefined;
  busy: boolean;
  message: FormMessage | null;
  submitLabel: string;
  onChange: (field: AgentFormField, value: string) => void;
  onSubmit: () => void;
  onCancel?: (() => void) | undefined;
};

type FieldProps = {
  field: AgentFormField;
  label: string;
  errors: FieldErrors;
  hint?: string | undefined;
  required?: boolean;
  children: (describedBy: string | undefined, invalid: boolean) => ReactNode;
};

function Field({ field, label, errors, hint, required = false, children }: FieldProps) {
  const error = errors[field];
  const describedBy = [hint === undefined ? undefined : hintId(field), error === undefined ? undefined : errorId(field)]
    .filter((id) => id !== undefined)
    .join(" ");
  return (
    <div className="form-field">
      <label htmlFor={fieldId(field)}>
        {label}
        {required ? <span className="form-field__required"> (bắt buộc)</span> : null}
      </label>
      {hint === undefined ? null : <p className="form-field__hint" id={hintId(field)}>{hint}</p>}
      {children(describedBy === "" ? undefined : describedBy, error !== undefined)}
      {error === undefined ? null : (
        <p className="form-field__error" id={errorId(field)}>
          <span aria-hidden="true">✕ </span>Lỗi: {error}
        </p>
      )}
    </div>
  );
}

export function AgentForm(props: Props) {
  const { mode, values, errors, projects, projectsNote, busy, message, submitLabel, onChange, onSubmit, onCancel } = props;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onSubmit();
  }

  const text = (field: AgentFormField, maxLength: number, label: string, extra: { required?: boolean; hint?: string } = {}) => (
    <Field field={field} label={label} errors={errors} hint={extra.hint} required={extra.required ?? false}>
      {(describedBy, invalid) => (
        <input
          id={fieldId(field)}
          type="text"
          value={values[field]}
          maxLength={maxLength}
          required={extra.required ?? false}
          aria-required={extra.required ?? false}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          disabled={busy}
          onChange={(event) => { onChange(field, event.target.value); }}
        />
      )}
    </Field>
  );

  return (
    <form className="agent-form" onSubmit={submit} noValidate aria-busy={busy}>
      <p
        id={FORM_MESSAGE_ID}
        tabIndex={-1}
        className={messageClass(message)}
        role={message?.tone === "error" ? "alert" : "status"}
      >
        {message?.text ?? ""}
      </p>

      {text("name", AGENT_NAME_MAX_LENGTH, "Tên agent", { required: true })}

      <Field
        field="roleDescription"
        label="Mô tả vai trò"
        errors={errors}
        hint={mode === "create" ? "Agent kích hoạt ngay bắt buộc có vai trò; bản nháp có thể để trống." : undefined}
      >
        {(describedBy, invalid) => (
          <textarea
            id={fieldId("roleDescription")}
            rows={3}
            value={values.roleDescription}
            maxLength={AGENT_ROLE_MAX_LENGTH}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            disabled={busy}
            onChange={(event) => { onChange("roleDescription", event.target.value); }}
          />
        )}
      </Field>

      <Field
        field="instructions"
        label="Chỉ dẫn (instructions)"
        errors={errors}
        hint="Nhiều dòng. Agent đang bật bắt buộc có chỉ dẫn."
      >
        {(describedBy, invalid) => (
          <textarea
            id={fieldId("instructions")}
            rows={10}
            value={values.instructions}
            maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            disabled={busy}
            onChange={(event) => { onChange("instructions", event.target.value); }}
          />
        )}
      </Field>

      {text("runtimeId", AGENT_RUNTIME_ID_MAX_LENGTH, "Runtime", { required: true, hint: "Mã runtime, ví dụ tên runtime đã phát hiện." })}
      {text("model", AGENT_MODEL_MAX_LENGTH, "Model (tùy chọn)")}
      {text("outputFormat", AGENT_OUTPUT_FORMAT_MAX_LENGTH, "Định dạng đầu ra (tùy chọn)")}

      <Field field="defaultProjectId" label="Project mặc định (tùy chọn)" errors={errors} hint={projectsNote}>
        {(describedBy, invalid) => (
          <select
            id={fieldId("defaultProjectId")}
            value={values.defaultProjectId}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            disabled={busy}
            onChange={(event) => { onChange("defaultProjectId", event.target.value); }}
          >
            <option value="">(Không chọn)</option>
            {projects.map((project) => (
              <option key={project.projectId} value={project.projectId} disabled={project.disabled}>
                {project.label}
              </option>
            ))}
          </select>
        )}
      </Field>

      {mode === "create" ? (
        <fieldset className="form-field" aria-describedby={errors.lifecycle === undefined ? undefined : errorId("lifecycle")}>
          <legend>Trạng thái khi tạo</legend>
          <label className="form-choice">
            <input
              type="radio"
              name="agent-create-lifecycle"
              id={fieldId("lifecycle")}
              checked={values.lifecycle === "draft"}
              disabled={busy}
              onChange={() => { onChange("lifecycle", "draft"); }}
            />
            Bản nháp
          </label>
          <label className="form-choice">
            <input
              type="radio"
              name="agent-create-lifecycle"
              checked={values.lifecycle === "active"}
              disabled={busy}
              onChange={() => { onChange("lifecycle", "active"); }}
            />
            Kích hoạt ngay
          </label>
          {errors.lifecycle === undefined ? null : (
            <p className="form-field__error" id={errorId("lifecycle")}>
              <span aria-hidden="true">✕ </span>Lỗi: {errors.lifecycle}
            </p>
          )}
        </fieldset>
      ) : null}

      <div className="btn-row">
        <button type="submit" className="btn" disabled={busy}>
          {busy ? "Đang lưu…" : submitLabel}
        </button>
        {onCancel === undefined ? null : (
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={onCancel}>
            Hủy
          </button>
        )}
      </div>
    </form>
  );
}
