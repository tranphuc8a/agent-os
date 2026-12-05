import type { FormEvent, ReactNode } from "react";
import {
  CRITERION_DESCRIPTION_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_MAX_CRITERIA,
  TASK_TITLE_MAX_LENGTH,
  type AgentConfig,
} from "../../../shared/contracts/index.js";
import {
  agentOptions,
  criterionErrorKey,
  PRIORITIES,
  PRIORITY_LABELS,
  type FieldErrors,
  type TaskFormValues,
} from "./tasksView.js";
import "../agents/agents.css";
import "./tasks.css";

export const FORM_MESSAGE_ID = "task-form-message";
export const fieldDomId = (key: string): string => `task-field-${key}`;
const errorId = (key: string): string => `${fieldDomId(key)}-error`;
const hintId = (key: string): string => `${fieldDomId(key)}-hint`;

export type FormMessage = { tone: "ok" | "error" | "info"; text: string };

function messageClass(message: FormMessage | null): string {
  if (message === null) return "visually-hidden";
  if (message.tone === "error") return "result result--error";
  return message.tone === "ok" ? "result result--ok" : "notice";
}

type Props = {
  mode: "create" | "edit";
  values: TaskFormValues;
  errors: FieldErrors;
  agents: readonly AgentConfig[];
  agentsNote?: string | undefined;
  busy: boolean;
  message: FormMessage | null;
  submitLabel: string;
  onChange: (values: TaskFormValues) => void;
  onSubmit: () => void;
  onCancel?: (() => void) | undefined;
};

function describedBy(key: string, errors: FieldErrors, hint: boolean): string | undefined {
  const ids = [hint ? hintId(key) : undefined, errors[key] === undefined ? undefined : errorId(key)].filter(
    (id) => id !== undefined,
  );
  return ids.length === 0 ? undefined : ids.join(" ");
}

function FieldError({ name, errors }: { name: string; errors: FieldErrors }) {
  const text = errors[name];
  if (text === undefined) return null;
  return (
    <p className="form-field__error" id={errorId(name)}>
      <span aria-hidden="true">✕ </span>Lỗi: {text}
    </p>
  );
}

type AgentCheckProps = {
  field: "contributorAgentIds" | "reviewerAgentIds";
  legend: string;
  hint: string;
  values: TaskFormValues;
  errors: FieldErrors;
  agents: readonly AgentConfig[];
  busy: boolean;
  onChange: (values: TaskFormValues) => void;
};

function AgentChecklist({ field, legend, hint, values, errors, agents, busy, onChange }: AgentCheckProps): ReactNode {
  const selected = values[field];
  const options = agentOptions(agents, selected);
  return (
    <fieldset
      className="form-field task-fieldset"
      id={fieldDomId(field)}
      tabIndex={-1}
      aria-describedby={describedBy(field, errors, true)}
    >
      <legend>{legend}</legend>
      <p className="form-field__hint" id={hintId(field)}>{hint}</p>
      {options.length === 0 ? <p className="muted">Chưa có agent nào để chọn.</p> : null}
      {options.map((option) => (
        <label key={option.agentId} className="form-choice">
          <input
            type="checkbox"
            checked={selected.includes(option.agentId)}
            disabled={busy || option.disabled}
            onChange={(event) => {
              onChange({
                ...values,
                [field]: event.target.checked
                  ? [...selected, option.agentId]
                  : selected.filter((id) => id !== option.agentId),
              });
            }}
          />
          {option.label}
        </label>
      ))}
      <FieldError name={field} errors={errors} />
    </fieldset>
  );
}

export function TaskForm(props: Props) {
  const { mode, values, errors, agents, agentsNote, busy, message, submitLabel, onChange, onSubmit, onCancel } = props;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onSubmit();
  }

  const ownerOptions = agentOptions(agents, values.ownerAgentId === "" ? [] : [values.ownerAgentId]);
  const nextKey = values.criteria.reduce((max, row) => Math.max(max, row.key + 1), 0);

  return (
    <form className="task-form" onSubmit={submit} noValidate aria-busy={busy}>
      <p id={FORM_MESSAGE_ID} tabIndex={-1} className={messageClass(message)} role={message?.tone === "error" ? "alert" : "status"}>
        {message?.text ?? ""}
      </p>

      <div className="form-field">
        <label htmlFor={fieldDomId("title")}>
          Tiêu đề<span className="form-field__required"> (bắt buộc)</span>
        </label>
        <input
          id={fieldDomId("title")}
          type="text"
          value={values.title}
          maxLength={TASK_TITLE_MAX_LENGTH}
          required
          aria-required
          aria-invalid={errors["title"] !== undefined}
          aria-describedby={describedBy("title", errors, false)}
          disabled={busy}
          onChange={(event) => { onChange({ ...values, title: event.target.value }); }}
        />
        <FieldError name="title" errors={errors} />
      </div>

      <div className="form-field">
        <label htmlFor={fieldDomId("description")}>Mô tả (tùy chọn)</label>
        <textarea
          id={fieldDomId("description")}
          rows={5}
          value={values.description}
          maxLength={TASK_DESCRIPTION_MAX_LENGTH}
          aria-invalid={errors["description"] !== undefined}
          aria-describedby={describedBy("description", errors, false)}
          disabled={busy}
          onChange={(event) => { onChange({ ...values, description: event.target.value }); }}
        />
        <FieldError name="description" errors={errors} />
      </div>

      <div className="form-field">
        <label htmlFor={fieldDomId("priority")}>Ưu tiên</label>
        <select
          id={fieldDomId("priority")}
          value={values.priority}
          aria-invalid={errors["priority"] !== undefined}
          aria-describedby={describedBy("priority", errors, false)}
          disabled={busy}
          onChange={(event) => {
            const picked = PRIORITIES.find((priority) => priority === event.target.value);
            if (picked !== undefined) onChange({ ...values, priority: picked });
          }}
        >
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>{PRIORITY_LABELS[priority]}</option>
          ))}
        </select>
        <FieldError name="priority" errors={errors} />
      </div>

      <div className="form-field">
        <label htmlFor={fieldDomId("ownerAgentId")}>Owner (tùy chọn, tối đa một agent)</label>
        {agentsNote === undefined ? null : <p className="form-field__hint" id={hintId("ownerAgentId")}>{agentsNote}</p>}
        <select
          id={fieldDomId("ownerAgentId")}
          value={values.ownerAgentId}
          aria-invalid={errors["ownerAgentId"] !== undefined}
          aria-describedby={describedBy("ownerAgentId", errors, agentsNote !== undefined)}
          disabled={busy}
          onChange={(event) => { onChange({ ...values, ownerAgentId: event.target.value }); }}
        >
          <option value="">(Chưa đặt owner)</option>
          {ownerOptions.map((option) => (
            <option key={option.agentId} value={option.agentId} disabled={option.disabled}>{option.label}</option>
          ))}
        </select>
        <FieldError name="ownerAgentId" errors={errors} />
      </div>

      <AgentChecklist
        field="contributorAgentIds"
        legend="Contributor (tùy chọn)"
        hint="Các agent cùng thực hiện task. Owner không được chọn ở đây."
        values={values}
        errors={errors}
        agents={agents}
        busy={busy}
        onChange={onChange}
      />
      <AgentChecklist
        field="reviewerAgentIds"
        legend="Reviewer (tùy chọn)"
        hint="Các agent rà soát kết quả. Owner không được chọn ở đây."
        values={values}
        errors={errors}
        agents={agents}
        busy={busy}
        onChange={onChange}
      />

      {mode === "create" ? (
        <fieldset
          className="form-field task-fieldset"
          id={fieldDomId("acceptanceCriteria")}
          tabIndex={-1}
          aria-describedby={describedBy("acceptanceCriteria", errors, true)}
        >
          <legend>Tiêu chí nghiệm thu (tùy chọn)</legend>
          <p className="form-field__hint" id={hintId("acceptanceCriteria")}>
            Tối đa {String(TASK_MAX_CRITERIA)} tiêu chí. Tiêu chí bắt buộc phải có bằng chứng đã xác minh do hệ thống ghi nhận thì task mới hoàn tất; không sửa được sau khi tạo.
          </p>
          {values.criteria.map((row, index) => {
            const key = criterionErrorKey(index);
            return (
              <div key={row.key} className="task-criterion-row">
                <label htmlFor={fieldDomId(key)}>Tiêu chí {String(index + 1)}</label>
                <input
                  id={fieldDomId(key)}
                  type="text"
                  value={row.description}
                  maxLength={CRITERION_DESCRIPTION_MAX_LENGTH}
                  aria-invalid={errors[key] !== undefined}
                  aria-describedby={describedBy(key, errors, false)}
                  disabled={busy}
                  onChange={(event) => {
                    onChange({
                      ...values,
                      criteria: values.criteria.map((candidate) =>
                        candidate.key === row.key ? { ...candidate, description: event.target.value } : candidate,
                      ),
                    });
                  }}
                />
                <label className="form-choice">
                  <input
                    type="checkbox"
                    checked={row.required}
                    disabled={busy}
                    onChange={(event) => {
                      onChange({
                        ...values,
                        criteria: values.criteria.map((candidate) =>
                          candidate.key === row.key ? { ...candidate, required: event.target.checked } : candidate,
                        ),
                      });
                    }}
                  />
                  Bắt buộc
                </label>
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  disabled={busy}
                  aria-label={`Xóa tiêu chí ${String(index + 1)}`}
                  onClick={() => { onChange({ ...values, criteria: values.criteria.filter((candidate) => candidate.key !== row.key) }); }}
                >
                  Xóa
                </button>
                <FieldError name={key} errors={errors} />
              </div>
            );
          })}
          <FieldError name="acceptanceCriteria" errors={errors} />
          <button
            type="button"
            className="btn btn--secondary btn--small"
            disabled={busy || values.criteria.length >= TASK_MAX_CRITERIA}
            onClick={() => {
              onChange({ ...values, criteria: [...values.criteria, { key: nextKey, description: "", required: true }] });
            }}
          >
            Thêm tiêu chí
          </button>
        </fieldset>
      ) : (
        <p className="muted">Tiêu chí nghiệm thu không sửa được sau khi tạo task. Lifecycle chỉ đổi ở mục Trạng thái.</p>
      )}

      <div className="btn-row">
        <button type="submit" className="btn" disabled={busy}>{busy ? "Đang lưu…" : submitLabel}</button>
        {onCancel === undefined ? null : (
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={onCancel}>Hủy</button>
        )}
      </div>
    </form>
  );
}
