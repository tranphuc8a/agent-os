import { PlusOutlined } from "@ant-design/icons";
import { Alert, Button, Form, Space } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { CreateProjectData } from "../../../shared/contracts/index.js";
import type { CommandIds } from "../../api/systemApi.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { InspectionResult } from "./InspectionResult.js";
import { ProjectFormFields, type FocusRequest } from "./ProjectFormFields.js";
import {
  buildCreateInput,
  describeFormFailure,
  EMPTY_FORM,
  firstInvalidField,
  type FormErrors,
  type FormValues,
} from "./projectForm.js";
import { describeInspectionOutcome } from "./projectModel.js";
import { projectDetailPath } from "./projectPaths.js";
import { projectsApi, type ProjectsApi } from "./projectsApi.js";

type Created = { data: CreateProjectData; replayed: boolean };
type FocusTarget = "summary" | "outcome" | "field";

export type CreateProjectFormProps = {
  api?: ProjectsApi;
  onCreated?: () => void;
};

/** Create form. The backend is the only judge of the path; its inspection is shown as returned. */
export function CreateProjectForm({ api = projectsApi, onCreated }: CreateProjectFormProps) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<FormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [pending, setPending] = useState(false);
  const [focus, setFocus] = useState<{ target: FocusTarget; field: FocusRequest["field"]; nonce: number } | null>(null);
  const rowCounter = useRef(0);
  const lastAttempt = useRef<{ payload: string; ids: CommandIds } | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);

  const nextRowId = (): string => {
    rowCounter.current += 1;
    return `new-${String(rowCounter.current)}`;
  };

  useEffect(() => {
    if (focus?.target === "summary") summaryRef.current?.focus();
    if (focus?.target === "outcome") outcomeRef.current?.focus();
  }, [focus]);

  function requestFocus(target: FocusTarget, field: FocusRequest["field"] = "name"): void {
    setFocus((previous) => ({ target, field, nonce: (previous?.nonce ?? 0) + 1 }));
  }

  async function submit(): Promise<void> {
    if (pending) return;
    setCreated(null);
    setFailure(null);
    const built = buildCreateInput(values);
    if (built.kind !== "ok") {
      const invalid = built.kind === "invalid" ? built.errors : {};
      setErrors(invalid);
      const field = firstInvalidField(invalid);
      if (field !== undefined) requestFocus("field", field);
      return;
    }
    setErrors({});
    setPending(true);
    const payload = JSON.stringify(built.input);
    const ids = lastAttempt.current?.payload === payload ? lastAttempt.current.ids : undefined;
    try {
      const outcome = await api.createProject(built.input, ids);
      if (outcome.result.ok) {
        lastAttempt.current = null;
        setCreated({ data: outcome.result.data, replayed: outcome.result.replayed === true });
        setValues(EMPTY_FORM);
        requestFocus("outcome");
        onCreated?.();
        return;
      }
      // Only an unknown outcome may be retried under the same commandId; a definite answer starts fresh.
      lastAttempt.current =
        outcome.result.error.kind === "network"
          ? { payload, ids: { commandId: outcome.commandId, correlationId: outcome.correlationId } }
          : null;
      const described = describeFormFailure(outcome.result.error);
      setFailure(described.summary);
      setErrors(described.fields);
      requestFocus("summary");
    } finally {
      setPending(false);
    }
  }

  const outcomeView =
    created === null
      ? null
      : describeInspectionOutcome(created.data.project, created.data.inspection, "created");

  return (
    <SectionCard title="Tạo project mới">
      {created === null || outcomeView === null ? null : (
        <div ref={outcomeRef} tabIndex={-1} role="status" className="projects-outcome">
          <Alert
            type={outcomeView.tone === "ok" ? "success" : "warning"}
            showIcon
            role="group"
            title={
              <>
                {outcomeView.text}
                {created.replayed ? " (Kết quả được phát lại từ lần gửi trước, không tạo thêm project.)" : ""}
              </>
            }
          />
          <InspectionResult inspection={created.data.inspection} />
          <p>
            <Link to={projectDetailPath(created.data.project.projectId)}>Xem chi tiết project vừa tạo</Link>
          </p>
        </div>
      )}
      {open ? null : (
        <Button
          ref={openRef}
          type="primary"
          icon={<PlusOutlined aria-hidden />}
          aria-expanded={false}
          aria-controls="create-project-form"
          onClick={() => {
            setOpen(true);
            requestFocus("field", "name");
          }}
        >
          Mở biểu mẫu tạo project
        </Button>
      )}
      {open ? (
        <Form
          id="create-project-form"
          layout="vertical"
          noValidate
          onFinish={() => {
            void submit();
          }}
        >
          {failure === null ? null : (
            <div ref={summaryRef} tabIndex={-1} className="projects-summary">
              <Alert type="error" showIcon role="alert" title={failure} />
            </div>
          )}
          <ProjectFormFields
            idPrefix="create"
            values={values}
            errors={errors}
            disabled={pending}
            onChange={setValues}
            nextRowId={nextRowId}
            focusRequest={focus?.target === "field" ? { field: focus.field, nonce: focus.nonce } : null}
          />
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={pending} disabled={pending}>
              {pending ? "Đang tạo…" : "Tạo project"}
            </Button>
            <Button
              disabled={pending}
              onClick={() => {
                setOpen(false);
                setErrors({});
                setFailure(null);
                setValues(EMPTY_FORM);
                setTimeout(() => openRef.current?.focus(), 0);
              }}
            >
              Đóng biểu mẫu
            </Button>
          </Space>
        </Form>
      ) : null}
    </SectionCard>
  );
}
