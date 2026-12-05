import { Button, Checkbox, Col, Form, Input, Row, Select, Space } from "antd";
import type { ReactNode } from "react";
import {
  CRITERION_DESCRIPTION_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_MAX_CRITERIA,
  TASK_TITLE_MAX_LENGTH,
  type AgentConfig,
} from "../../../shared/contracts/index.js";
import { LiveMessage, type LiveTone } from "../../ui/LiveMessage.js";
import {
  agentOptions,
  criterionErrorKey,
  PRIORITIES,
  PRIORITY_LABELS,
  type FieldErrors,
  type TaskFormValues,
} from "./tasksView.js";

export const FORM_MESSAGE_ID = "task-form-message";
export const fieldDomId = (key: string): string => `task-field-${key}`;
const errorId = (key: string): string => `${fieldDomId(key)}-error`;
const hintId = (key: string): string => `${fieldDomId(key)}-hint`;

export type FormMessage = { tone: "ok" | "error" | "info"; text: string };

const MESSAGE_TONES: Readonly<Record<FormMessage["tone"], LiveTone>> = { ok: "success", error: "error", info: "info" };

export const PRIORITY_OPTIONS = PRIORITIES.map((priority) => ({ value: priority, label: PRIORITY_LABELS[priority] }));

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
    <div className="task-field-error" id={errorId(name)}>
      <span aria-hidden="true">✕ </span>Lỗi: {text}
    </div>
  );
}

const status = (key: string, errors: FieldErrors): "error" | undefined => (errors[key] === undefined ? undefined : "error");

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
      className="task-fieldset"
      id={fieldDomId(field)}
      tabIndex={-1}
      aria-describedby={describedBy(field, errors, true)}
    >
      <legend>{legend}</legend>
      <p className="ui-muted task-fieldset__hint" id={hintId(field)}>{hint}</p>
      {options.length === 0 ? <p className="ui-muted">Chưa có agent nào để chọn.</p> : null}
      <Space orientation="vertical" size={4}>
        {options.map((option) => (
          <Checkbox
            key={option.agentId}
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
          >
            {option.label}
          </Checkbox>
        ))}
      </Space>
      {errors[field] === undefined ? null : (
        <div className="task-fieldset__error" role="alert">
          <FieldError name={field} errors={errors} />
        </div>
      )}
    </fieldset>
  );
}

export function TaskForm(props: Props) {
  const { mode, values, errors, agents, agentsNote, busy, message, submitLabel, onChange, onSubmit, onCancel } = props;

  const ownerOptions = agentOptions(agents, values.ownerAgentId === "" ? [] : [values.ownerAgentId]);
  const nextKey = values.criteria.reduce((max, row) => Math.max(max, row.key + 1), 0);

  return (
    <Form
      className="task-form"
      layout="vertical"
      disabled={busy}
      aria-busy={busy}
      onFinish={onSubmit}
    >
      <LiveMessage id={FORM_MESSAGE_ID} focusable tone={message === null ? null : MESSAGE_TONES[message.tone]} text={message?.text} />

      <Form.Item
        label={<>Tiêu đề<span className="task-required-note"> (bắt buộc)</span></>}
        htmlFor={fieldDomId("title")}
      >
        <Input
          id={fieldDomId("title")}
          value={values.title}
          maxLength={TASK_TITLE_MAX_LENGTH}
          required
          aria-required
          aria-invalid={errors["title"] !== undefined}
          status={status("title", errors)}
          aria-describedby={describedBy("title", errors, false)}
          onChange={(event) => { onChange({ ...values, title: event.target.value }); }}
        />
        <FieldError name="title" errors={errors} />
      </Form.Item>

      <Form.Item
        label="Mô tả (tùy chọn)"
        htmlFor={fieldDomId("description")}
      >
        <Input.TextArea
          id={fieldDomId("description")}
          rows={4}
          value={values.description}
          maxLength={TASK_DESCRIPTION_MAX_LENGTH}
          aria-invalid={errors["description"] !== undefined}
          status={status("description", errors)}
          aria-describedby={describedBy("description", errors, false)}
          onChange={(event) => { onChange({ ...values, description: event.target.value }); }}
        />
        <FieldError name="description" errors={errors} />
      </Form.Item>

      <Row gutter={16}>
        <Col xs={24} md={8}>
          <Form.Item
            label="Ưu tiên"
            htmlFor={fieldDomId("priority")}
          >
            <Select
              id={fieldDomId("priority")}
              value={values.priority}
              options={PRIORITY_OPTIONS}
              aria-invalid={errors["priority"] !== undefined}
              status={status("priority", errors)}
              aria-describedby={describedBy("priority", errors, false)}
              onChange={(value: string) => {
                const picked = PRIORITIES.find((priority) => priority === value);
                if (picked !== undefined) onChange({ ...values, priority: picked });
              }}
            />
            <FieldError name="priority" errors={errors} />
          </Form.Item>
        </Col>
        <Col xs={24} md={16}>
          <Form.Item
            label="Owner (tùy chọn, tối đa một agent)"
            htmlFor={fieldDomId("ownerAgentId")}
            extra={agentsNote === undefined ? undefined : <span id={hintId("ownerAgentId")}>{agentsNote}</span>}
          >
            <Select
              id={fieldDomId("ownerAgentId")}
              value={values.ownerAgentId === "" ? undefined : values.ownerAgentId}
              placeholder="(Chưa đặt owner)"
              allowClear
              options={ownerOptions.map((option) => ({ value: option.agentId, label: option.label, disabled: option.disabled }))}
              aria-invalid={errors["ownerAgentId"] !== undefined}
              status={status("ownerAgentId", errors)}
              aria-describedby={describedBy("ownerAgentId", errors, agentsNote !== undefined)}
              onChange={(value: string | undefined) => { onChange({ ...values, ownerAgentId: value ?? "" }); }}
            />
            <FieldError name="ownerAgentId" errors={errors} />
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={16}>
        <Col xs={24} md={12}>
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
        </Col>
        <Col xs={24} md={12}>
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
        </Col>
      </Row>

      {mode === "create" ? (
        <fieldset
          className="task-fieldset"
          id={fieldDomId("acceptanceCriteria")}
          tabIndex={-1}
          aria-describedby={describedBy("acceptanceCriteria", errors, true)}
        >
          <legend>Tiêu chí nghiệm thu (tùy chọn)</legend>
          <p className="ui-muted task-fieldset__hint" id={hintId("acceptanceCriteria")}>
            Tối đa {String(TASK_MAX_CRITERIA)} tiêu chí. Tiêu chí bắt buộc phải có bằng chứng đã xác minh do hệ thống ghi nhận thì task mới hoàn tất; không sửa được sau khi tạo.
          </p>
          {values.criteria.map((row, index) => {
            const key = criterionErrorKey(index);
            return (
              <Form.Item
                key={row.key}
                className="task-criterion-row"
                label={`Tiêu chí ${String(index + 1)}`}
                htmlFor={fieldDomId(key)}
              >
                <div className="task-criterion-row__controls">
                  <Input
                    id={fieldDomId(key)}
                    className="task-criterion-row__input"
                    value={row.description}
                    maxLength={CRITERION_DESCRIPTION_MAX_LENGTH}
                    aria-invalid={errors[key] !== undefined}
                    status={status(key, errors)}
                    aria-describedby={describedBy(key, errors, false)}
                    onChange={(event) => {
                      onChange({
                        ...values,
                        criteria: values.criteria.map((candidate) =>
                          candidate.key === row.key ? { ...candidate, description: event.target.value } : candidate,
                        ),
                      });
                    }}
                  />
                  <Checkbox
                    checked={row.required}
                    onChange={(event) => {
                      onChange({
                        ...values,
                        criteria: values.criteria.map((candidate) =>
                          candidate.key === row.key ? { ...candidate, required: event.target.checked } : candidate,
                        ),
                      });
                    }}
                  >
                    Bắt buộc
                  </Checkbox>
                  <Button
                    aria-label={`Xóa tiêu chí ${String(index + 1)}`}
                    onClick={() => { onChange({ ...values, criteria: values.criteria.filter((candidate) => candidate.key !== row.key) }); }}
                  >
                    Xóa
                  </Button>
                </div>
                <FieldError name={key} errors={errors} />
              </Form.Item>
            );
          })}
          {errors["acceptanceCriteria"] === undefined ? null : (
            <div className="task-fieldset__error" role="alert">
              <FieldError name="acceptanceCriteria" errors={errors} />
            </div>
          )}
          <Button
            disabled={busy || values.criteria.length >= TASK_MAX_CRITERIA}
            onClick={() => {
              onChange({ ...values, criteria: [...values.criteria, { key: nextKey, description: "", required: true }] });
            }}
          >
            Thêm tiêu chí
          </Button>
        </fieldset>
      ) : (
        <p className="ui-muted">Tiêu chí nghiệm thu không sửa được sau khi tạo task. Lifecycle chỉ đổi ở mục Trạng thái.</p>
      )}

      <Space wrap className="task-form__actions">
        <Button type="primary" htmlType="submit" loading={busy}>{busy ? "Đang lưu…" : submitLabel}</Button>
        {onCancel === undefined ? null : <Button disabled={busy} onClick={onCancel}>Hủy</Button>}
      </Space>
    </Form>
  );
}
