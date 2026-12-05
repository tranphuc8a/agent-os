import { EditOutlined, InboxOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { Alert, Button, Descriptions, Flex, Form, Space, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { ProjectDetail, UpdateProjectData, WorkspaceInspection } from "../../../shared/contracts/index.js";
import type { CommandIds } from "../../api/systemApi.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { useIsMd } from "../../ui/useMediaQuery.js";
import { ArchiveConfirmModal } from "./ArchiveConfirmModal.js";
import { InspectionResult } from "./InspectionResult.js";
import { PathConfirmPanel } from "./PathConfirmPanel.js";
import { PathText } from "./PathText.js";
import { ProjectFormFields, type FocusRequest } from "./ProjectFormFields.js";
import { AccessibilityBadge, LifecycleBadge } from "./StatusBadges.js";
import {
  buildUpdateInput,
  describeFormFailure,
  firstInvalidField,
  formFromProject,
  type FormErrors,
  type FormValues,
} from "./projectForm.js";
import {
  ARCHIVED_GRANT_REVOKED_TEXT,
  describeEvidenceStatus,
  describeGrant,
  describeInspectionOutcome,
  describeProjectError,
  describeRunReadiness,
  formatDateTime,
  pathChangeCandidate,
} from "./projectModel.js";
import { PROJECTS_ROUTE } from "./projectPaths.js";
import { projectsApi, type ProjectsApi } from "./projectsApi.js";

export const ARCHIVED_NOTICE_TEXT =
  "Project đã lưu trữ nên chỉ đọc: không thể sửa, kiểm tra lại workspace hay lưu trữ lại. Task, session, run và artifact liên quan vẫn được giữ.";
export const NO_CHANGE_TEXT = "Chưa có thay đổi nào để lưu.";
export const STALE_EDIT_TEXT =
  "Project đã được thay đổi ở nơi khác kể từ khi bạn bắt đầu sửa. Nếu lưu bị từ chối, hãy tải lại dữ liệu mới nhất.";

type Pending = "save" | "validate" | "archive" | "confirm-path" | null;
type Notice = { tone: "ok" | "warn"; text: string; inspection?: WorkspaceInspection };
type Failure = { text: string; conflict: boolean };
type FocusTarget = "heading" | "notice" | "failure" | "archive-button" | "field";

export type ProjectDetailViewProps = {
  detail: ProjectDetail;
  api?: ProjectsApi;
  /** Called with fresher data returned by a successful command. */
  onChanged: (detail: ProjectDetail) => void;
  /** Reload from the backend (used after a conflict). */
  onReload: () => void;
};

function dateItem(key: string, label: string, iso: string) {
  return { key, label, children: <time dateTime={iso}>{formatDateTime(iso)}</time> };
}

function ReadOnlyFacts({ detail }: { detail: ProjectDetail }) {
  const { project, grant } = detail;
  const metadata = Object.entries(project.metadata);
  const wide = useIsMd();
  const layout = wide ? "horizontal" : "vertical";
  return (
    <Flex vertical gap={16}>
      <Descriptions
        size="small"
        bordered
        layout={layout}
        column={{ xs: 1, md: 2 }}
        items={[
          { key: "path", span: "filled", label: "Đường dẫn workspace", children: <PathText path={project.workspacePath} /> },
          {
            key: "canonical",
            span: "filled",
            label: "Gốc workspace đã chuẩn hóa (backend)",
            children: <PathText path={grant.canonicalWorkspaceRoot} />,
          },
          { key: "grant", label: "Quyền truy cập workspace", children: describeGrant(grant.lifecycle) },
          dateItem("checked", "Kiểm tra workspace lúc", project.accessibilityCheckedAt),
          dateItem("created", "Tạo lúc", project.createdAt),
          dateItem("updated", "Cập nhật lúc", project.updatedAt),
          { key: "id", span: "filled", label: "Mã project", children: <code className="projects-path">{project.projectId}</code> },
        ]}
      />

      <section aria-labelledby="project-evidence-heading">
        <Typography.Title level={3} id="project-evidence-heading" className="projects-subheading">
          Bằng chứng truy cập workspace
        </Typography.Title>
        {project.accessibilityEvidence.length === 0 ? (
          <Typography.Text type="secondary">Chưa có bằng chứng nào được ghi.</Typography.Text>
        ) : (
          <ul className="ui-plain-list">
            {project.accessibilityEvidence.map((evidence) => (
              <li key={`${evidence.source}-${evidence.occurredAt}-${evidence.eventId ?? ""}`}>
                <code>{evidence.source}</code> — {describeEvidenceStatus(evidence.status)} lúc{" "}
                <time dateTime={evidence.occurredAt}>{formatDateTime(evidence.occurredAt)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="project-metadata-heading">
        <Typography.Title level={3} id="project-metadata-heading" className="projects-subheading">
          Metadata
        </Typography.Title>
        {metadata.length === 0 ? (
          <Typography.Text type="secondary">Không có metadata.</Typography.Text>
        ) : (
          <Descriptions
            size="small"
            bordered
            layout={layout}
            column={{ xs: 1, md: 2 }}
            items={metadata.map(([key, value]) => ({
              key,
              label: key,
              children: typeof value === "string" ? value : JSON.stringify(value),
            }))}
          />
        )}
      </section>
    </Flex>
  );
}

export function ProjectDetailView({ detail, api = projectsApi, onChanged, onReload }: ProjectDetailViewProps) {
  const { project } = detail;
  const archived = project.lifecycle === "archived";
  const readiness = describeRunReadiness(project);

  const [editBase, setEditBase] = useState<typeof project | null>(null);
  const [values, setValues] = useState<FormValues>({ name: "", workspacePath: "", rows: [] });
  const [errors, setErrors] = useState<FormErrors>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const reported = notice?.inspection === undefined ? undefined : pathChangeCandidate(notice.inspection);
  const candidate = !archived && reported !== project.workspacePath ? reported : undefined;
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [focus, setFocus] = useState<{ target: FocusTarget; field: FocusRequest["field"]; nonce: number }>({
    target: "heading",
    field: "name",
    nonce: 0,
  });
  const rowCounter = useRef(0);
  const lastSave = useRef<{ payload: string; ids: CommandIds } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const archiveButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);

  const nextRowId = (): string => {
    rowCounter.current += 1;
    return `edit-${String(rowCounter.current)}`;
  };

  useEffect(() => {
    const refs: Partial<Record<FocusTarget, HTMLElement | null>> = {
      heading: headingRef.current,
      notice: noticeRef.current,
      failure: failureRef.current,
      "archive-button": archiveButtonRef.current,
    };
    refs[focus.target]?.focus();
  }, [focus]);

  function requestFocus(target: FocusTarget, field: FocusRequest["field"] = "name"): void {
    setFocus((previous) => ({ target, field, nonce: previous.nonce + 1 }));
  }

  function startEdit(): void {
    setNotice(null);
    setFailure(null);
    setErrors({});
    setConfirmingArchive(false);
    setValues(formFromProject(project, nextRowId));
    setEditBase(project);
    requestFocus("field", "name");
  }

  function cancelEdit(): void {
    setEditBase(null);
    setErrors({});
    setFailure(null);
    requestFocus("heading");
  }

  function applyUpdated(data: UpdateProjectData): void {
    onChanged({ project: data.project, grant: data.grant });
    setEditBase(null);
    setNotice(
      data.inspection === undefined
        ? { tone: "ok", text: `Đã lưu thay đổi của project “${data.project.name}”.` }
        : {
            ...describeInspectionOutcome(data.project, data.inspection, "updated"),
            inspection: data.inspection,
          },
    );
    requestFocus("notice");
  }

  async function confirmNewPath(canonicalPath: string): Promise<void> {
    if (pending !== null) return;
    setPending("confirm-path");
    setFailure(null);
    try {
      const outcome = await api.updateProject({
        projectId: project.projectId,
        expectedUpdatedAt: project.updatedAt,
        workspacePath: canonicalPath,
      });
      if (outcome.result.ok) {
        applyUpdated(outcome.result.data);
        return;
      }
      const described = describeFormFailure(outcome.result.error);
      setFailure({ text: described.summary, conflict: described.conflict });
      requestFocus("failure");
    } finally {
      setPending(null);
    }
  }

  async function save(): Promise<void> {
    if (pending !== null || editBase === null) return;
    setFailure(null);
    setNotice(null);
    const built = buildUpdateInput(editBase, values);
    if (built.kind === "unchanged") {
      setErrors({});
      setNotice({ tone: "ok", text: NO_CHANGE_TEXT });
      requestFocus("notice");
      return;
    }
    if (built.kind === "invalid") {
      setErrors(built.errors);
      const field = firstInvalidField(built.errors);
      if (field !== undefined) requestFocus("field", field);
      return;
    }
    setErrors({});
    setPending("save");
    const payload = JSON.stringify(built.input);
    const ids = lastSave.current?.payload === payload ? lastSave.current.ids : undefined;
    try {
      const outcome = await api.updateProject(built.input, ids);
      if (outcome.result.ok) {
        lastSave.current = null;
        applyUpdated(outcome.result.data);
        return;
      }
      lastSave.current =
        outcome.result.error.kind === "network"
          ? { payload, ids: { commandId: outcome.commandId, correlationId: outcome.correlationId } }
          : null;
      const described = describeFormFailure(outcome.result.error);
      setErrors(described.fields);
      setFailure({ text: described.summary, conflict: described.conflict });
      requestFocus("failure");
    } finally {
      setPending(null);
    }
  }

  async function revalidate(): Promise<void> {
    if (pending !== null) return;
    setPending("validate");
    setFailure(null);
    setNotice(null);
    try {
      const outcome = await api.validateWorkspace(project.projectId);
      if (outcome.result.ok) {
        const { data } = outcome.result;
        onChanged({ project: data.project, grant: data.grant });
        setNotice({
          ...describeInspectionOutcome(data.project, data.inspection, "validated"),
          inspection: data.inspection,
        });
        requestFocus("notice");
      } else {
        setFailure({ text: describeProjectError(outcome.result.error, true), conflict: false });
        requestFocus("failure");
      }
    } finally {
      setPending(null);
    }
  }

  async function archive(): Promise<void> {
    if (pending !== null) return;
    setPending("archive");
    setFailure(null);
    setNotice(null);
    try {
      const outcome = await api.archiveProject({ projectId: project.projectId, expectedUpdatedAt: project.updatedAt });
      setConfirmingArchive(false);
      if (outcome.result.ok) {
        const { data } = outcome.result;
        onChanged(data);
        setNotice({
          tone: "ok",
          text:
            `Đã lưu trữ project “${data.project.name}”. Task, session, run và artifact liên quan không bị xóa.` +
            (data.grant.lifecycle === "revoked" ? ` ${ARCHIVED_GRANT_REVOKED_TEXT}` : ""),
        });
        requestFocus("notice");
      } else {
        const error = outcome.result.error;
        setFailure({ text: describeProjectError(error, true), conflict: describeFormFailure(error).conflict });
        requestFocus("failure");
      }
    } finally {
      setPending(null);
    }
  }

  return (
    <article aria-labelledby="project-detail-heading" className="projects-detail">
      <Flex vertical gap={16}>
        <p className="projects-back">
          <Link to={PROJECTS_ROUTE}>← Quay lại danh sách project</Link>
        </p>
        <Flex wrap align="center" gap="4px 12px">
          <Typography.Title level={2} id="project-detail-heading" ref={headingRef} tabIndex={-1} className="projects-detail__title">
            {project.name}
          </Typography.Title>
          <LifecycleBadge value={project.lifecycle} />
          <AccessibilityBadge value={project.accessibility} />
        </Flex>

        {archived ? <Alert type="info" showIcon role="status" title={ARCHIVED_NOTICE_TEXT} /> : null}

        <section aria-labelledby="readiness-heading">
          <Alert
            type={readiness.ready ? "success" : "warning"}
            showIcon
            role="group"
            title={<h3 id="readiness-heading" className="projects-alert-title">{readiness.headline}</h3>}
            description={readiness.detail}
          />
        </section>

        {notice === null ? null : (
          <div ref={noticeRef} tabIndex={-1} role="status" className="projects-outcome">
            <Flex vertical gap={12}>
              <Alert type={notice.tone === "ok" ? "success" : "warning"} showIcon role="group" title={notice.text} />
              {notice.inspection === undefined ? null : <InspectionResult inspection={notice.inspection} />}
              {candidate === undefined ? null : (
                <PathConfirmPanel
                  canonicalPath={candidate}
                  pending={pending !== null}
                  onConfirm={() => {
                    void confirmNewPath(candidate);
                  }}
                />
              )}
            </Flex>
          </div>
        )}
        {failure === null ? null : (
          <div ref={failureRef} tabIndex={-1} className="projects-summary">
            <Alert
              type="error"
              showIcon
              role="alert"
              title={failure.text}
              description={
                failure.conflict ? (
                  <Button
                    onClick={() => {
                      setEditBase(null);
                      setFailure(null);
                      setConfirmingArchive(false);
                      onReload();
                      requestFocus("heading");
                    }}
                  >
                    Tải lại dữ liệu mới nhất
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        <SectionCard title="Thông tin project">
          {editBase === null ? (
            <Flex vertical gap={16}>
              <ReadOnlyFacts detail={detail} />
              {archived ? null : (
                <Flex wrap justify="space-between" gap={12}>
                  <Space wrap>
                    <Button
                      type="primary"
                      icon={<EditOutlined aria-hidden />}
                      disabled={pending !== null}
                      onClick={startEdit}
                    >
                      Sửa thông tin
                    </Button>
                    <Button
                      icon={<SafetyCertificateOutlined aria-hidden />}
                      disabled={pending !== null}
                      loading={pending === "validate"}
                      onClick={() => {
                        void revalidate();
                      }}
                    >
                      {pending === "validate" ? "Đang kiểm tra…" : "Kiểm tra lại workspace"}
                    </Button>
                  </Space>
                  <Button
                    ref={archiveButtonRef}
                    danger
                    icon={<InboxOutlined aria-hidden />}
                    aria-haspopup="dialog"
                    disabled={pending !== null}
                    onClick={() => {
                      setConfirmingArchive(true);
                    }}
                  >
                    Lưu trữ
                  </Button>
                </Flex>
              )}
            </Flex>
          ) : (
            <Form
              layout="vertical"
              noValidate
              aria-label="Sửa thông tin project"
              onFinish={() => {
                void save();
              }}
            >
              {editBase.updatedAt !== project.updatedAt ? (
                <Alert type="warning" showIcon role="status" title={STALE_EDIT_TEXT} className="projects-stale" />
              ) : null}
              <ProjectFormFields
                idPrefix="edit"
                values={values}
                errors={errors}
                disabled={pending === "save"}
                onChange={setValues}
                nextRowId={nextRowId}
                focusRequest={focus.target === "field" ? { field: focus.field, nonce: focus.nonce } : null}
              />
              <p className="projects-hint">
                Đổi đường dẫn workspace sẽ kiểm tra lại thư mục và cấp lại quyền truy cập; phạm vi không tự mở rộng.
              </p>
              <Space wrap>
                <Button type="primary" htmlType="submit" loading={pending === "save"} disabled={pending === "save"}>
                  {pending === "save" ? "Đang lưu…" : "Lưu thay đổi"}
                </Button>
                <Button disabled={pending === "save"} onClick={cancelEdit}>
                  Hủy sửa
                </Button>
              </Space>
            </Form>
          )}
        </SectionCard>
      </Flex>

      <ArchiveConfirmModal
        open={confirmingArchive && !archived}
        projectName={project.name}
        pending={pending === "archive" ? "archive" : pending === null ? null : "other"}
        onConfirm={() => {
          void archive();
        }}
        onCancel={() => {
          setConfirmingArchive(false);
        }}
        onClosed={() => {
          requestFocus("archive-button");
        }}
      />
    </article>
  );
}
