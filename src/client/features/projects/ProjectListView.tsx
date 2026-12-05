import { Link } from "react-router-dom";
import type { Project, ProjectList } from "../../../shared/contracts/index.js";
import { isFiltering } from "./ProjectFilterForm.js";
import { AccessibilityBadge, LifecycleBadge } from "./StatusBadges.js";
import type { LoadState } from "./loadState.js";
import { describeProjectError, formatDateTime } from "./projectModel.js";
import { projectDetailPath } from "./projectPaths.js";
import { LIST_LIMIT, type ProjectFilters } from "./projectsApi.js";

export const LOADING_TEXT = "Đang tải danh sách project…";
export const REFRESHING_TEXT = "Đang làm mới danh sách…";
export const EMPTY_TEXT = "Chưa có project nào. Hãy tạo project đầu tiên bằng biểu mẫu bên dưới.";
export const EMPTY_FILTERED_TEXT = "Không có project nào khớp với bộ lọc hiện tại. Hãy đổi từ khóa hoặc xóa bộ lọc.";
export const STALE_TEXT = "Không làm mới được danh sách; dữ liệu bên dưới có thể đã cũ.";
export const LIMIT_TEXT = `Chỉ hiển thị tối đa ${String(LIST_LIMIT)} project mới nhất; hãy dùng ô tìm kiếm để thu hẹp.`;

function ProjectRow({ project }: { project: Project }) {
  return (
    <tr>
      <th scope="row">
        <Link to={projectDetailPath(project.projectId)}>{project.name}</Link>
      </th>
      <td><code className="projects-path">{project.workspacePath}</code></td>
      <td><LifecycleBadge value={project.lifecycle} /></td>
      <td><AccessibilityBadge value={project.accessibility} /></td>
      <td>
        <time dateTime={project.accessibilityCheckedAt}>{formatDateTime(project.accessibilityCheckedAt)}</time>
      </td>
    </tr>
  );
}

export type ProjectListViewProps = {
  state: LoadState<ProjectList>;
  filters: ProjectFilters;
  onRetry: () => void;
};

/** List states in words: loading, error (with retry), empty, empty-after-filter, populated. */
export function ProjectListView({ state, filters, onRetry }: ProjectListViewProps) {
  const projects = state.data?.projects ?? null;
  const filtering = isFiltering(filters);
  return (
    <section className="card" aria-labelledby="project-list-heading">
      <h2 id="project-list-heading">Danh sách project</h2>
      {state.phase === "loading" && projects === null ? (
        <p className="muted" role="status">{LOADING_TEXT}</p>
      ) : null}
      {state.phase === "loading" && projects !== null ? <p className="muted" role="status">{REFRESHING_TEXT}</p> : null}
      {state.phase === "error" ? (
        <div role="alert" className="result result--error">
          <p>{describeProjectError(state.error)}</p>
          {projects === null ? null : <p>{STALE_TEXT}</p>}
          {state.error.kind === "session_required" ? null : (
            <button type="button" className="btn btn--secondary" onClick={onRetry}>Thử lại</button>
          )}
        </div>
      ) : null}
      {projects !== null && projects.length === 0 && state.phase !== "loading" ? (
        <p className="muted">{filtering ? EMPTY_FILTERED_TEXT : EMPTY_TEXT}</p>
      ) : null}
      {projects !== null && projects.length > 0 ? (
        <>
          <div className="table-wrap">
            <table className="event-table projects-table">
              <caption>
                {String(projects.length)} project, sắp xếp theo thay đổi gần nhất
              </caption>
              <thead>
                <tr>
                  <th scope="col">Tên</th>
                  <th scope="col">Đường dẫn workspace</th>
                  <th scope="col">Vòng đời</th>
                  <th scope="col">Truy cập workspace</th>
                  <th scope="col">Kiểm tra lúc</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((project) => (
                  <ProjectRow key={project.projectId} project={project} />
                ))}
              </tbody>
            </table>
          </div>
          {projects.length >= LIST_LIMIT ? <p className="muted">{LIMIT_TEXT}</p> : null}
        </>
      ) : null}
    </section>
  );
}
