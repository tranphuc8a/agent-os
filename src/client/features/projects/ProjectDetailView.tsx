import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { ProjectDetail, UpdateProjectData, WorkspaceInspection } from "../../../shared/contracts/index.js";
import type { CommandIds } from "../../api/systemApi.js";
import { InspectionResult } from "./InspectionResult.js";
import { PathConfirmPanel } from "./PathConfirmPanel.js";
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
  ARCHIVE_CONSEQUENCE_TEXT,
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
type FocusTarget = "heading" | "notice" | "failure" | "confirm" | "archive-button" | "field";

export type ProjectDetailViewProps = {
  detail: ProjectDetail;
  api?: ProjectsApi;
  /** Called with fresher data returned by a successful command. */
  onChanged: (detail: ProjectDetail) => void;
  /** Reload from the backend (used after a conflict). */
  onReload: () => void;
};

function ReadOnlyFacts({ detail }: { detail: ProjectDetail }) {
  const { project, grant } = detail;
  const metadata = Object.entries(project.metadata);
  return (
    <>
      <dl className="facts projects-facts">
        <div>
          <dt>Đường dẫn workspace</dt>
          <dd><code className="projects-path">{project.workspacePath}</code></dd>
        </div>
        <div>
          <dt>Gốc workspace đã chuẩn hóa (backend)</dt>
          <dd><code className="projects-path">{grant.canonicalWorkspaceRoot}</code></dd>
        </div>
        <div>
          <dt>Quyền truy cập workspace</dt>
          <dd>{describeGrant(grant.lifecycle)}</dd>
        </div>
        <div>
          <dt>Kiểm tra workspace lúc</dt>
          <dd>
            <time dateTime={project.accessibilityCheckedAt}>{formatDateTime(project.accessibilityCheckedAt)}</time>
          </dd>
        </div>
        <div>
          <dt>Tạo lúc</dt>
          <dd><time dateTime={project.createdAt}>{formatDateTime(project.createdAt)}</time></dd>
        </div>
        <div>
          <dt>Cập nhật lúc</dt>
          <dd><time dateTime={project.updatedAt}>{formatDateTime(project.updatedAt)}</time></dd>
        </div>
        <div>
          <dt>Mã project</dt>
          <dd><code>{project.projectId}</code></dd>
        </div>
      </dl>

      <h3>Bằng chứng truy cập workspace</h3>
      {project.accessibilityEvidence.length === 0 ? (
        <p className="muted">Chưa có bằng chứng nào được ghi.</p>
      ) : (
        <ul className="projects-evidence">
          {project.accessibilityEvidence.map((evidence) => (
            <li key={`${evidence.source}-${evidence.occurredAt}-${evidence.eventId ?? ""}`}>
              <code>{evidence.source}</code> — {describeEvidenceStatus(evidence.status)} lúc{" "}
              <time dateTime={evidence.occurredAt}>{formatDateTime(evidence.occurredAt)}</time>
            </li>
          ))}
        </ul>
      )}

      <h3>Metadata</h3>
      {metadata.length === 0 ? (
        <p className="muted">Không có metadata.</p>
      ) : (
        <dl className="facts projects-facts">
          {metadata.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{typeof value === "string" ? value : JSON.stringify(value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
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
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const archiveButtonRef = useRef<HTMLButtonElement>(null);

  const nextRowId = (): string => {
    rowCounter.current += 1;
    return `edit-${String(rowCounter.current)}`;
  };

  useEffect(() => {
    const refs: Partial<Record<FocusTarget, HTMLElement | null>> = {
      heading: headingRef.current,
      notice: noticeRef.current,
      failure: failureRef.current,
      confirm: confirmRef.current,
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

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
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
    <article aria-labelledby="project-detail-heading">
      <p>
        <Link to={PROJECTS_ROUTE}>← Quay lại danh sách project</Link>
      </p>
      <header className="page__header">
        <h2 id="project-detail-heading" ref={headingRef} tabIndex={-1}>{project.name}</h2>
        <LifecycleBadge value={project.lifecycle} />
        <AccessibilityBadge value={project.accessibility} />
      </header>

      {archived ? <p className="notice" role="status">{ARCHIVED_NOTICE_TEXT}</p> : null}

      <section className="card" aria-labelledby="readiness-heading">
        <h3 id="readiness-heading">{readiness.headline}</h3>
        <p>{readiness.detail}</p>
      </section>

      {notice === null ? null : (
        <div ref={noticeRef} tabIndex={-1} role="status" className="projects-outcome">
          <p className={notice.tone === "ok" ? "result" : "result projects-warning"}>{notice.text}</p>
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
        </div>
      )}
      {failure === null ? null : (
        <div ref={failureRef} tabIndex={-1} role="alert" className="result result--error">
          <p>{failure.text}</p>
          {failure.conflict ? (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => {
                setEditBase(null);
                setFailure(null);
                setConfirmingArchive(false);
                onReload();
                requestFocus("heading");
              }}
            >
              Tải lại dữ liệu mới nhất
            </button>
          ) : null}
        </div>
      )}

      <section className="card" aria-labelledby="project-info-heading">
        <h3 id="project-info-heading">Thông tin project</h3>
        {editBase === null ? (
          <>
            <ReadOnlyFacts detail={detail} />
            {archived ? null : (
              <div className="btn-row">
                <button type="button" className="btn" disabled={pending !== null} onClick={startEdit}>
                  Sửa thông tin
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={pending !== null}
                  onClick={() => {
                    void revalidate();
                  }}
                >
                  {pending === "validate" ? "Đang kiểm tra…" : "Kiểm tra lại workspace"}
                </button>
                <button
                  ref={archiveButtonRef}
                  type="button"
                  className="btn btn--secondary"
                  aria-expanded={confirmingArchive}
                  aria-controls="archive-confirm"
                  disabled={pending !== null}
                  onClick={() => {
                    setConfirmingArchive(true);
                    requestFocus("confirm");
                  }}
                >
                  Lưu trữ
                </button>
              </div>
            )}
          </>
        ) : (
          <form
            noValidate
            aria-label="Sửa thông tin project"
            onSubmit={(event) => {
              void save(event);
            }}
          >
            {editBase.updatedAt !== project.updatedAt ? (
              <p className="notice" role="status">{STALE_EDIT_TEXT}</p>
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
            <div className="btn-row">
              <button type="submit" className="btn" disabled={pending === "save"}>
                {pending === "save" ? "Đang lưu…" : "Lưu thay đổi"}
              </button>
              <button type="button" className="btn btn--secondary" disabled={pending === "save"} onClick={cancelEdit}>
                Hủy sửa
              </button>
            </div>
          </form>
        )}
      </section>

      {confirmingArchive && !archived ? (
        <section
          id="archive-confirm"
          className="card projects-confirm"
          aria-labelledby="archive-confirm-heading"
          onKeyDown={(event) => {
            if (event.key === "Escape" && pending === null) {
              setConfirmingArchive(false);
              requestFocus("archive-button");
            }
          }}
        >
          <h3 id="archive-confirm-heading" ref={confirmRef} tabIndex={-1}>
            Xác nhận lưu trữ project “{project.name}”
          </h3>
          <p>{ARCHIVE_CONSEQUENCE_TEXT}</p>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              disabled={pending !== null}
              onClick={() => {
                void archive();
              }}
            >
              {pending === "archive" ? "Đang lưu trữ…" : "Xác nhận lưu trữ"}
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={pending !== null}
              onClick={() => {
                setConfirmingArchive(false);
                requestFocus("archive-button");
              }}
            >
              Hủy
            </button>
          </div>
        </section>
      ) : null}
    </article>
  );
}
