import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { Button, Col, Form, Input, Row } from "antd";
import { useEffect } from "react";
import { PROJECT_NAME_MAX_LENGTH } from "../../../shared/contracts/index.js";
import { newRow, type FormErrors, type FormField, type FormValues, type MetadataRow } from "./projectForm.js";

export type FocusRequest = { field: FormField; nonce: number };

export type ProjectFormFieldsProps = {
  idPrefix: string;
  values: FormValues;
  errors: FormErrors;
  disabled: boolean;
  onChange: (values: FormValues) => void;
  nextRowId: () => string;
  focusRequest?: FocusRequest | null;
};

function metaKeyId(prefix: string, rowId: string): string {
  return `${prefix}-meta-key-${rowId}`;
}

function focusTargetId(prefix: string, field: FormField, values: FormValues): string {
  if (field === "name") return `${prefix}-name`;
  if (field === "workspacePath") return `${prefix}-path`;
  const first = values.rows[0];
  return first === undefined ? `${prefix}-meta-add` : metaKeyId(prefix, first.rowId);
}

export function ProjectFormFields({
  idPrefix,
  values,
  errors,
  disabled,
  onChange,
  nextRowId,
  focusRequest,
}: ProjectFormFieldsProps) {
  const nonce = focusRequest?.nonce;
  useEffect(() => {
    if (focusRequest === null || focusRequest === undefined) return;
    document.getElementById(focusTargetId(idPrefix, focusRequest.field, values))?.focus();
  }, [nonce]);

  const nameErrorId = `${idPrefix}-name-error`;
  const pathErrorId = `${idPrefix}-path-error`;
  const pathHintId = `${idPrefix}-path-hint`;
  const metaErrorId = `${idPrefix}-meta-error`;
  const metaHintId = `${idPrefix}-meta-hint`;

  function updateRow(rowId: string, patch: Partial<MetadataRow>): void {
    onChange({ ...values, rows: values.rows.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)) });
  }

  return (
    <>
      <Row gutter={[16, 0]}>
        <Col xs={24} md={9}>
          <Form.Item
            label="Tên project"
            htmlFor={`${idPrefix}-name`}
            required
            validateStatus={errors.name === undefined ? undefined : "error"}
            help={errors.name === undefined ? undefined : <span id={nameErrorId}>Lỗi: {errors.name}</span>}
          >
            <Input
              id={`${idPrefix}-name`}
              type="text"
              autoComplete="off"
              required
              maxLength={PROJECT_NAME_MAX_LENGTH}
              value={values.name}
              disabled={disabled}
              aria-invalid={errors.name === undefined ? undefined : true}
              aria-describedby={errors.name === undefined ? undefined : nameErrorId}
              onChange={(event) => {
                onChange({ ...values, name: event.target.value });
              }}
            />
          </Form.Item>
        </Col>
        <Col xs={24} md={15}>
          <Form.Item
            label="Đường dẫn workspace"
            htmlFor={`${idPrefix}-path`}
            required
            validateStatus={errors.workspacePath === undefined ? undefined : "error"}
            help={
              errors.workspacePath === undefined ? undefined : <span id={pathErrorId}>Lỗi: {errors.workspacePath}</span>
            }
            extra={
              <span id={pathHintId}>
                Đường dẫn tuyệt đối của thư mục trên máy chạy backend. Trình duyệt không kiểm tra thư mục; backend sẽ
                kiểm tra khi lưu. Nếu thư mục chưa sẵn sàng, project vẫn được lưu ở bản nháp.
              </span>
            }
          >
            <Input
              id={`${idPrefix}-path`}
              type="text"
              autoComplete="off"
              spellCheck={false}
              required
              value={values.workspacePath}
              disabled={disabled}
              aria-invalid={errors.workspacePath === undefined ? undefined : true}
              aria-describedby={errors.workspacePath === undefined ? pathHintId : `${pathHintId} ${pathErrorId}`}
              onChange={(event) => {
                onChange({ ...values, workspacePath: event.target.value });
              }}
            />
          </Form.Item>
        </Col>
      </Row>

      <fieldset
        className="projects-fieldset"
        aria-describedby={errors.metadata === undefined ? metaHintId : `${metaHintId} ${metaErrorId}`}
      >
        <legend>Metadata (tùy chọn)</legend>
        <p id={metaHintId} className="projects-hint">
          Các cặp khóa/giá trị dạng chữ để nhận diện và tìm kiếm project. Dòng trống sẽ được bỏ qua.
        </p>
        {values.rows.map((row, index) => {
          const position = String(index + 1);
          return (
            <Row gutter={[16, 0]} align="bottom" key={row.rowId}>
              <Col xs={24} md={9}>
                <Form.Item label={`Khóa ${position}`} htmlFor={metaKeyId(idPrefix, row.rowId)}>
                  <Input
                    id={metaKeyId(idPrefix, row.rowId)}
                    type="text"
                    autoComplete="off"
                    value={row.key}
                    disabled={disabled}
                    aria-invalid={errors.metadata === undefined ? undefined : true}
                    onChange={(event) => {
                      updateRow(row.rowId, { key: event.target.value });
                    }}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={11}>
                <Form.Item
                  label={`Giá trị ${position}`}
                  htmlFor={`${idPrefix}-meta-value-${row.rowId}`}
                  extra={
                    row.locked ? (
                      <span id={`${idPrefix}-meta-locked-${row.rowId}`}>
                        Giá trị không phải chuỗi (JSON); giữ nguyên, chỉ có thể xóa cả cặp.
                      </span>
                    ) : undefined
                  }
                >
                  <Input
                    id={`${idPrefix}-meta-value-${row.rowId}`}
                    type="text"
                    autoComplete="off"
                    value={row.value}
                    readOnly={row.locked}
                    disabled={disabled}
                    aria-describedby={row.locked ? `${idPrefix}-meta-locked-${row.rowId}` : undefined}
                    onChange={(event) => {
                      updateRow(row.rowId, { value: event.target.value, raw: event.target.value });
                    }}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={4}>
                <Form.Item>
                  <Button
                    block
                    icon={<DeleteOutlined aria-hidden />}
                    disabled={disabled}
                    onClick={() => {
                      onChange({ ...values, rows: values.rows.filter((other) => other.rowId !== row.rowId) });
                    }}
                  >
                    Xóa cặp {position}
                  </Button>
                </Form.Item>
              </Col>
            </Row>
          );
        })}
        <Button
          id={`${idPrefix}-meta-add`}
          icon={<PlusOutlined aria-hidden />}
          disabled={disabled}
          onClick={() => {
            onChange({ ...values, rows: [...values.rows, newRow(nextRowId())] });
          }}
        >
          Thêm cặp khóa/giá trị
        </Button>
        {errors.metadata === undefined ? null : (
          <p id={metaErrorId} className="projects-error">Lỗi: {errors.metadata}</p>
        )}
      </fieldset>
    </>
  );
}
