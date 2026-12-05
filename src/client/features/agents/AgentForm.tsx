import { Alert, Button, Col, Form, Input, Radio, Row, Select, Space } from "antd";
import type { ReactNode } from "react";
import {
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  AGENT_MODEL_MAX_LENGTH,
  AGENT_NAME_MAX_LENGTH,
  AGENT_OUTPUT_FORMAT_MAX_LENGTH,
  AGENT_ROLE_MAX_LENGTH,
  AGENT_RUNTIME_ID_MAX_LENGTH,
} from "../../../shared/contracts/index.js";
import type { AgentFormField, AgentFormValues, FieldErrors, ProjectOption } from "./agentsView.js";

export const FORM_MESSAGE_ID = "agent-form-message";
export const fieldId = (field: AgentFormField): string => `agent-field-${field}`;
const errorId = (field: AgentFormField): string => `${fieldId(field)}-error`;
const hintId = (field: AgentFormField): string => `${fieldId(field)}-hint`;

export type FormMessage = { tone: "ok" | "error" | "info"; text: string };

const ALERT_TYPES = { ok: "success", error: "error", info: "info" } as const;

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
    <Form.Item
      htmlFor={fieldId(field)}
      label={
        <span>
          {label}
          {required ? <span className="ui-muted">{" (bắt buộc)"}</span> : null}
        </span>
      }
      validateStatus={error === undefined ? undefined : "error"}
      help={error === undefined ? undefined : <span id={errorId(field)}>Lỗi: {error}</span>}
      extra={hint === undefined ? undefined : <span id={hintId(field)}>{hint}</span>}
    >
      {children(describedBy === "" ? undefined : describedBy, error !== undefined)}
    </Form.Item>
  );
}

export function AgentForm(props: Props) {
  const { mode, values, errors, projects, projectsNote, busy, message, submitLabel, onChange, onSubmit, onCancel } = props;

  const text = (field: AgentFormField, maxLength: number, label: string, extra: { required?: boolean; hint?: string } = {}) => (
    <Field field={field} label={label} errors={errors} hint={extra.hint} required={extra.required ?? false}>
      {(describedBy, invalid) => (
        <Input
          id={fieldId(field)}
          type="text"
          value={values[field]}
          maxLength={maxLength}
          required={extra.required ?? false}
          aria-required={extra.required ?? false}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          disabled={busy}
          onChange={(event) => {
            onChange(field, event.target.value);
          }}
        />
      )}
    </Field>
  );

  return (
    <Form layout="vertical" noValidate aria-busy={busy} onFinish={onSubmit}>
      <div
        id={FORM_MESSAGE_ID}
        tabIndex={-1}
        className="agents-message"
        role={message?.tone === "error" ? "alert" : "status"}
      >
        {message === null ? null : <Alert type={ALERT_TYPES[message.tone]} showIcon role="none" title={message.text} />}
      </div>

      <Row gutter={[16, 0]}>
        <Col xs={24} md={12}>{text("name", AGENT_NAME_MAX_LENGTH, "Tên agent", { required: true })}</Col>
        <Col xs={24} md={12}>
          {text("runtimeId", AGENT_RUNTIME_ID_MAX_LENGTH, "Runtime", {
            required: true,
            hint: "Mã runtime, ví dụ tên runtime đã phát hiện.",
          })}
        </Col>
      </Row>

      <Field
        field="roleDescription"
        label="Mô tả vai trò"
        errors={errors}
        hint={mode === "create" ? "Agent kích hoạt ngay bắt buộc có vai trò; bản nháp có thể để trống." : undefined}
      >
        {(describedBy, invalid) => (
          <Input.TextArea
            id={fieldId("roleDescription")}
            rows={3}
            value={values.roleDescription}
            maxLength={AGENT_ROLE_MAX_LENGTH}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            disabled={busy}
            onChange={(event) => {
              onChange("roleDescription", event.target.value);
            }}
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
          <Input.TextArea
            id={fieldId("instructions")}
            rows={10}
            value={values.instructions}
            maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            disabled={busy}
            onChange={(event) => {
              onChange("instructions", event.target.value);
            }}
          />
        )}
      </Field>

      <Row gutter={[16, 0]}>
        <Col xs={24} md={12}>{text("model", AGENT_MODEL_MAX_LENGTH, "Model (tùy chọn)")}</Col>
        <Col xs={24} md={12}>{text("outputFormat", AGENT_OUTPUT_FORMAT_MAX_LENGTH, "Định dạng đầu ra (tùy chọn)")}</Col>
      </Row>

      <Row gutter={[16, 0]}>
        <Col xs={24} md={12}>
          <Field field="defaultProjectId" label="Project mặc định (tùy chọn)" errors={errors} hint={projectsNote}>
            {(describedBy, invalid) => (
              <Select
                id={fieldId("defaultProjectId")}
                value={values.defaultProjectId}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                disabled={busy}
                onChange={(value: string) => {
                  onChange("defaultProjectId", value);
                }}
                options={[
                  { value: "", label: "(Không chọn)" },
                  ...projects.map((project) => ({
                    value: project.projectId,
                    label: project.label,
                    disabled: project.disabled,
                  })),
                ]}
              />
            )}
          </Field>
        </Col>
      </Row>

      {mode === "create" ? (
        <fieldset className="agents-fieldset" aria-describedby={errors.lifecycle === undefined ? undefined : errorId("lifecycle")}>
          <legend>Trạng thái khi tạo</legend>
          <Radio.Group
            value={values.lifecycle}
            disabled={busy}
            onChange={(event) => {
              onChange("lifecycle", String(event.target.value));
            }}
          >
            <Space wrap>
              <Radio id={fieldId("lifecycle")} name="agent-create-lifecycle" value="draft">Bản nháp</Radio>
              <Radio name="agent-create-lifecycle" value="active">Kích hoạt ngay</Radio>
            </Space>
          </Radio.Group>
          {errors.lifecycle === undefined ? null : (
            <p className="agents-error" id={errorId("lifecycle")}>Lỗi: {errors.lifecycle}</p>
          )}
        </fieldset>
      ) : null}

      <Space wrap>
        <Button type="primary" htmlType="submit" loading={busy} disabled={busy}>
          {busy ? "Đang lưu…" : submitLabel}
        </Button>
        {onCancel === undefined ? null : (
          <Button disabled={busy} onClick={onCancel}>
            Hủy
          </Button>
        )}
      </Space>
    </Form>
  );
}
