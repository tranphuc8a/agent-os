import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { MESSAGES, type ApiClientError } from "../../../src/client/api/client.js";
import { AppRoutes } from "../../../src/client/app/AppRoutes.js";
import {
  INITIAL_SNAPSHOT,
  type EventStreamSnapshot,
} from "../../../src/client/features/events/eventStreamController.js";
import DataTable from "../../../src/client/ui/DataTable.js";
import { ArchiveConfirmBody, ArchiveConfirmModal, ARCHIVE_CANCEL_LABEL, ARCHIVE_CONFIRM_LABEL } from "../../../src/client/features/projects/ArchiveConfirmModal.js";
import { InspectionResult } from "../../../src/client/features/projects/InspectionResult.js";
import { ProjectDetailView, ARCHIVED_NOTICE_TEXT } from "../../../src/client/features/projects/ProjectDetailView.js";
import { ProjectFilterForm } from "../../../src/client/features/projects/ProjectFilterForm.js";
import { ProjectFormFields } from "../../../src/client/features/projects/ProjectFormFields.js";
import {
  EMPTY_FILTERED_TEXT,
  EMPTY_TEXT,
  LIMIT_TEXT,
  LOADING_TEXT,
  PROJECT_COLUMNS,
  ProjectCard,
  ProjectListView,
  STALE_TEXT,
} from "../../../src/client/features/projects/ProjectListView.js";
import {
  DETAIL_LOADING_TEXT,
  ProjectsPage,
  STREAM_STALE_TEXT,
} from "../../../src/client/features/projects/ProjectsPage.js";
import { PathConfirmPanel } from "../../../src/client/features/projects/PathConfirmPanel.js";
import { CreateProjectForm } from "../../../src/client/features/projects/CreateProjectForm.js";
import type { LoadState } from "../../../src/client/features/projects/loadState.js";
import { newRow } from "../../../src/client/features/projects/projectForm.js";
import { ARCHIVE_CONSEQUENCE_TEXT } from "../../../src/client/features/projects/projectModel.js";
import { EMPTY_FILTERS } from "../../../src/client/features/projects/projectsApi.js";
import { MISSING_SESSION_TEXT } from "../../../src/client/features/session/sessionState.js";
import type { Project, ProjectList } from "../../../src/shared/contracts/index.js";
import { showAllColumns } from "./tableTestKit.js";
import { makeDetail, makeInspection, makeProject, OTHER_ID, PROJECT_ID } from "./projectsTestKit.js";

function html(element: React.ReactElement, url = "/projects"): string {
  return renderToString(<StaticRouter location={url}>{element}</StaticRouter>).replaceAll("<!-- -->", "");
}

const ready = (projects: Project[]): LoadState<ProjectList> => ({ phase: "ready", data: { projects }, error: null });
const failure = (error: Partial<ApiClientError> = {}): ApiClientError => ({
  kind: "network",
  message: MESSAGES.network,
  retryable: true,
  ...error,
});

function list(state: LoadState<ProjectList>, filters = EMPTY_FILTERS): string {
  return html(<ProjectListView state={state} filters={filters} onRetry={() => undefined} />);
}

const PROJECT_COLUMNS_ALL = showAllColumns<Project>(PROJECT_COLUMNS);

function table(projects: Project[]): string {
  return html(<DataTable<Project> rows={projects} columns={PROJECT_COLUMNS_ALL} rowKey={(project) => project.projectId} />);
}

describe("ProjectListView", () => {
  it("shows a loading text before any data", () => {
    const out = list({ phase: "loading", data: null, error: null });
    expect(out).toContain(LOADING_TEXT);
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain("ant-table");
  });

  it("shows the empty state with guidance, and a different one when a filter is active", () => {
    expect(list(ready([]))).toContain(EMPTY_TEXT);
    const filtered = list(ready([]), { q: "zzz", lifecycle: "all" });
    expect(filtered).toContain(EMPTY_FILTERED_TEXT);
    expect(filtered).not.toContain(EMPTY_TEXT);
  });

  it("names the list as a labelled group with the count, and wraps both layouts in the same group", () => {
    const out = list(ready([makeProject(), makeProject({ projectId: OTHER_ID, name: "Bản nháp" })]));
    expect(out).toContain("2 project, sắp xếp theo thay đổi gần nhất");
    expect(out).toContain('role="group" aria-label="Danh sách project"');
    expect(out).toContain('aria-labelledby=');
  });

  it("table layout has column headers, a row header and a link to the detail page", () => {
    const out = table([
      makeProject(),
      makeProject({ projectId: OTHER_ID, name: "Bản nháp", lifecycle: "draft", accessibility: "invalid" }),
    ]);
    for (const column of ["Tên", "Đường dẫn workspace", "Vòng đời", "Truy cập workspace", "Kiểm tra lúc"]) {
      expect(out).toContain(column);
    }
    expect(out.match(/scope="col"/g)).toHaveLength(5);
    expect(out.match(/scope="row"/g)).toHaveLength(2);
    expect(out).toContain(`href="/projects?project=${PROJECT_ID}"`);
    expect(out).toContain("/work/portal");
    expect(out).toContain("projects-path");
  });

  it("labels lifecycle and workspace access in words with a status tag, never colour alone", () => {
    const out = table([
      makeProject(),
      makeProject({ projectId: OTHER_ID, lifecycle: "draft", accessibility: "outside_granted_scope" }),
    ]);
    for (const text of ["Đang hoạt động", "Khả dụng", "Bản nháp", "Ngoài phạm vi được cấp"]) {
      expect(out).toContain(text);
    }
    expect(out).toContain("ui-status-tag--success");
    expect(out).toContain("ui-status-tag--warning");
    expect(out).toContain('aria-hidden="true"');
  });

  it("card layout (< md) carries the same facts: name link, both tags, path and check time", () => {
    const out = html(<ProjectCard project={makeProject()} />);
    expect(out).toContain("Cổng thông tin");
    expect(out).toContain(`href="/projects?project=${PROJECT_ID}"`);
    expect(out).toContain("Đang hoạt động");
    expect(out).toContain("Khả dụng");
    expect(out).toContain("/work/portal");
    expect(out).toContain("Kiểm tra lúc");
  });

  it("shows the time of the last workspace check", () => {
    expect(table([makeProject()])).toContain('<time dateTime="2026-12-05T08:00:00.000Z">');
  });

  it("shows an alert with a retry button for a network error and no table", () => {
    const out = list({ phase: "error", data: null, error: failure() });
    expect(out).toContain('role="alert"');
    expect(out).toContain(MESSAGES.network);
    expect(out).toContain("Thử lại");
    expect(out).not.toContain("ant-table");
  });

  it("keeps the list on screen and says it may be outdated when a refresh fails", () => {
    const base = ready([makeProject()]);
    const out = list({ phase: "error", data: base.data, error: failure() });
    expect(out).toContain(STALE_TEXT);
    expect(out).toContain("1 project, sắp xếp theo thay đổi gần nhất");
  });

  it("shows the session guidance instead of a vague error when there is no session", () => {
    const out = list({ phase: "error", data: null, error: failure({ kind: "session_required", retryable: false }) });
    expect(out).toContain(MISSING_SESSION_TEXT.slice(0, 40));
    expect(out).not.toContain("Thử lại");
  });

  it("warns when the result reaches the page limit", () => {
    const projects = Array.from({ length: 100 }, (_, index) =>
      makeProject({ projectId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, name: `P${String(index)}` }),
    );
    expect(list(ready(projects))).toContain(LIMIT_TEXT);
    expect(list(ready(projects.slice(0, 3)))).not.toContain(LIMIT_TEXT);
  });
});

describe("ProjectFilterForm", () => {
  it("has labelled search and lifecycle controls and is a search landmark", () => {
    const out = html(<ProjectFilterForm applied={EMPTY_FILTERS} onApply={() => undefined} />);
    expect(out).toContain('role="search"');
    expect(out).toMatch(/<label[^>]*for="project-search"[^>]*>/);
    expect(out).toMatch(/<label[^>]*for="project-lifecycle"[^>]*>/);
    expect(out).toContain("Tìm theo tên hoặc metadata");
    expect(out).toContain("Tất cả vòng đời");
    expect(out).toContain('aria-label="Tìm và lọc project"');
  });
});

describe("ProjectFormFields", () => {
  const values = { name: "", workspacePath: "", rows: [{ ...newRow("a"), key: "k", value: "v", raw: "v" }, { ...newRow("b"), key: "n", value: "3", locked: true, raw: 3 }] };

  it("labels every input and gives each metadata line a text button to delete it", () => {
    const out = html(
      <ProjectFormFields idPrefix="t" values={values} errors={{}} disabled={false} onChange={() => undefined} nextRowId={() => "x"} />,
    );
    expect(out).toMatch(/<label[^>]*for="t-name"[^>]*>Tên project<\/label>/);
    expect(out).toMatch(/<label[^>]*for="t-path"[^>]*>Đường dẫn workspace<\/label>/);
    expect(out).toMatch(/<label[^>]*for="t-meta-key-a"[^>]*>Khóa 1<\/label>/);
    expect(out).toMatch(/<label[^>]*for="t-meta-value-b"[^>]*>Giá trị 2<\/label>/);
    expect(out).toContain("Xóa cặp 1");
    expect(out).toContain("Thêm cặp khóa/giá trị");
    expect(out).toContain("<legend>Metadata (tùy chọn)</legend>");
    expect(out).toContain("readOnly");
  });

  it("links each error to its field with aria-describedby and marks the field invalid", () => {
    const out = html(
      <ProjectFormFields
        idPrefix="t"
        values={values}
        errors={{ name: "Hãy nhập tên project.", workspacePath: "Sai đường dẫn", metadata: "Trùng khóa" }}
        disabled={false}
        onChange={() => undefined}
        nextRowId={() => "x"}
      />,
    );
    expect(out).toContain('aria-describedby="t-name-error"');
    expect(out).toContain("ant-form-item-has-error");
    expect(out).toContain('aria-describedby="t-path-hint t-path-error"');
    expect(out).toContain('id="t-meta-error"');
    expect(out).toContain('aria-describedby="t-meta-hint t-meta-error"');
    expect(out).toContain('aria-invalid="true"');
  });

  it("has no error nodes when everything is valid", () => {
    const out = html(
      <ProjectFormFields idPrefix="t" values={values} errors={{}} disabled={false} onChange={() => undefined} nextRowId={() => "x"} />,
    );
    expect(out).not.toContain("-error");
    expect(out).not.toContain("aria-invalid");
  });
});

describe("CreateProjectForm", () => {
  it("starts collapsed with an expandable button", () => {
    const out = html(<CreateProjectForm />);
    expect(out).toContain("Tạo project mới");
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain('aria-controls="create-project-form"');
    expect(out).not.toContain("<form");
  });
});

describe("PathConfirmPanel", () => {
  it("shows the canonical path, the consequences and a text button", () => {
    const out = html(<PathConfirmPanel canonicalPath="/real/dir" pending={false} onConfirm={() => undefined} />);
    expect(out).toContain("/real/dir");
    expect(out).toContain("thu hồi quyền truy cập workspace hiện tại");
    expect(out).toContain("Xác nhận dùng đường dẫn này");
    expect(out).toContain('aria-labelledby="path-confirm-heading"');
    expect(out).not.toContain("disabled");
  });

  it("disables the button while a confirmation is running", () => {
    const out = html(<PathConfirmPanel canonicalPath="/real/dir" pending onConfirm={() => undefined} />);
    expect(out).toContain("disabled");
    expect(out).toContain("Đang xác nhận…");
  });
});

describe("InspectionResult", () => {
  it("shows the backend evidence in words", () => {
    const out = html(
      <InspectionResult
        inspection={makeInspection({ code: "PROJECT_WORKSPACE_INVALID", reason: "missing" }, "invalid")}
      />,
    );
    expect(out).toContain("Không hợp lệ");
    expect(out).toContain("Thư mục workspace không tồn tại");
    expect(out).toContain("Không có liên kết tượng trưng");
  });
});

function detail(overrides: Partial<Project> = {}): string {
  return html(<ProjectDetailView detail={makeDetail(overrides)} onChanged={() => undefined} onReload={() => undefined} />);
}

describe("ProjectDetailView", () => {
  it("shows name, badges, facts, evidence, metadata and all three actions for an active project", () => {
    const out = detail();
    expect(out).toMatch(/<h2[^>]*id="project-detail-heading"[^>]*tabindex="-1"/);
    expect(out).toContain("Cổng thông tin");
    expect(out).toContain("Đủ điều kiện chạy agent");
    expect(out).toContain("/work/portal");
    expect(out).toContain("filesystem.inspection");
    expect(out).toContain("Đã xác minh");
    expect(out).toContain(">team<");
    for (const label of ["Sửa thông tin", "Kiểm tra lại workspace", "Lưu trữ"]) expect(out).toContain(label);
    expect(out).toContain("← Quay lại danh sách project");
  });

  it("explains why a draft project with an invalid workspace cannot run agents", () => {
    const out = detail({ lifecycle: "draft", accessibility: "invalid" });
    expect(out).toContain("Chưa thể chạy agent: project đang ở bản nháp");
    expect(out).toContain("Bản nháp");
  });

  it("explains an inaccessible workspace", () => {
    const out = detail({ accessibility: "inaccessible" });
    expect(out).toContain("Chưa thể chạy agent: workspace không truy cập được");
  });

  it("states that an archived project has its workspace grant revoked", () => {
    const out = html(
      <ProjectDetailView
        detail={{ ...makeDetail({ lifecycle: "archived" }), grant: { ...makeDetail().grant, lifecycle: "revoked" } }}
        onChanged={() => undefined}
        onReload={() => undefined}
      />,
    );
    expect(out).toContain("quyền truy cập workspace đã bị thu hồi");
    expect(out).toContain(">Đã thu hồi<");
  });

  it("an archived project is read-only: notice, no edit, validate or archive controls", () => {
    const out = detail({ lifecycle: "archived" });
    expect(out).toContain(ARCHIVED_NOTICE_TEXT);
    expect(out).toContain("Đã lưu trữ");
    for (const label of ["Sửa thông tin", "Kiểm tra lại workspace", ">Lưu trữ<"]) expect(out).not.toContain(label);
    expect(out).toContain("/work/portal");
  });

  it("does not show the archive confirmation until requested, and the archive button announces a dialog", () => {
    expect(detail()).not.toContain(ARCHIVE_CONSEQUENCE_TEXT);
    expect(detail()).toContain('aria-haspopup="dialog"');
  });

  it("renders no metadata text for an empty metadata object", () => {
    expect(detail({ metadata: {} })).toContain("Không có metadata.");
  });
});

const stream = (overrides: Partial<EventStreamSnapshot> = {}): EventStreamSnapshot => ({ ...INITIAL_SNAPSHOT, ...overrides });

describe("ArchiveConfirmModal", () => {
  it("states the consequence (grant revoked, nothing deleted) and has explicit confirm and cancel wording", () => {
    const out = html(<ArchiveConfirmBody />);
    expect(out).toContain(ARCHIVE_CONSEQUENCE_TEXT);
    expect(out).toContain("THU HỒI");
    expect(ARCHIVE_CONFIRM_LABEL).toBe("Xác nhận lưu trữ");
    expect(ARCHIVE_CANCEL_LABEL).toBe("Hủy");
  });

  it("renders nothing while closed", () => {
    const out = html(
      <ArchiveConfirmModal
        open={false}
        projectName="X"
        pending={null}
        onConfirm={() => undefined}
        onCancel={() => undefined}
        onClosed={() => undefined}
      />,
    );
    expect(out).toBe("");
  });
});

describe("ProjectsPage", () => {
  it("renders the heading, filter, loading state and the create form on the list route", () => {
    const out = html(<ProjectsPage stream={stream({ status: "open" })} />);
    expect(out).toMatch(/<h1[^>]*>Dự án \(Projects\)<\/h1>/);
    expect(out).toContain('role="search"');
    expect(out).toContain(LOADING_TEXT);
    expect(out).toContain("Tạo project mới");
    expect(out).not.toContain(STREAM_STALE_TEXT);
  });

  it("tells the user the list may not update by itself while the stream is not connected", () => {
    expect(html(<ProjectsPage stream={stream({ status: "reconnecting" })} />)).toContain(STREAM_STALE_TEXT);
  });

  it("shows the detail loading state for /projects?project=<id>", () => {
    const out = html(<ProjectsPage stream={stream({ status: "open" })} />, `/projects?project=${PROJECT_ID}`);
    expect(out).toContain(DETAIL_LOADING_TEXT);
    expect(out).not.toContain('role="search"');
  });
});

describe("AppRoutes /projects", () => {
  it("replaces the placeholder with the real page", () => {
    const out = html(<AppRoutes />, "/projects");
    expect(out).toMatch(/<h1[^>]*>Dự án \(Projects\)<\/h1>/);
    expect(out).not.toContain("trang giữ chỗ của bản demo D0");
  });
});
