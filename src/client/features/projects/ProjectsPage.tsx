import { useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import type { ShellContext } from "../../app/AppLayout.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import { CreateProjectForm } from "./CreateProjectForm.js";
import { ProjectDetailView } from "./ProjectDetailView.js";
import { ProjectFilterForm } from "./ProjectFilterForm.js";
import { ProjectListView } from "./ProjectListView.js";
import { describeProjectError, isNotFound } from "./projectModel.js";
import { PROJECT_QUERY_PARAM, PROJECTS_ROUTE } from "./projectPaths.js";
import { EMPTY_FILTERS, projectsApi, type ProjectFilters, type ProjectsApi } from "./projectsApi.js";
import { useProjectEventRefresh } from "./useProjectEventRefresh.js";
import { useRemote } from "./useRemote.js";
import "./projects.css";

export const STREAM_STALE_TEXT =
  "Luồng sự kiện chưa ở trạng thái “Đã kết nối” nên danh sách có thể không tự cập nhật; hãy bấm “Làm mới”.";
export const DETAIL_LOADING_TEXT = "Đang tải thông tin project…";
export const DETAIL_STALE_TEXT = "Không làm mới được thông tin project; dữ liệu bên dưới có thể đã cũ.";
export const NOT_FOUND_HINT = "Project có thể không tồn tại. Hãy quay lại danh sách để chọn project khác.";

type ScreenProps = { api: ProjectsApi; refreshToken: number };

function ListScreen({ api, refreshToken, stream }: ScreenProps & { stream: EventStreamSnapshot }) {
  const [filters, setFilters] = useState<ProjectFilters>(EMPTY_FILTERS);
  const remote = useRemote(
    (signal) => api.listProjects(filters, signal),
    `list:${filters.q}:${filters.lifecycle}`,
    refreshToken,
  );
  return (
    <>
      <p className="lead">
        Project gắn một thư mục workspace trên máy chạy backend. Chỉ project “Đang hoạt động” có workspace “Khả dụng”
        mới có thể chạy agent.
      </p>
      <ProjectFilterForm applied={filters} onApply={setFilters} />
      <div className="btn-row">
        <button type="button" className="btn btn--secondary" onClick={remote.reload}>Làm mới</button>
      </div>
      {stream.status === "open" ? null : <p className="notice" role="status">{STREAM_STALE_TEXT}</p>}
      <ProjectListView state={remote.state} filters={filters} onRetry={remote.reload} />
      <CreateProjectForm api={api} onCreated={remote.reload} />
    </>
  );
}

function DetailScreen({ api, refreshToken, projectId }: ScreenProps & { projectId: string }) {
  const remote = useRemote((signal) => api.getProject(projectId, signal), `detail:${projectId}`, refreshToken);
  const { state } = remote;
  return (
    <>
      {state.phase === "loading" && state.data === null ? (
        <p className="muted" role="status">{DETAIL_LOADING_TEXT}</p>
      ) : null}
      {state.phase === "error" ? (
        <div role="alert" className="result result--error">
          <p>{describeProjectError(state.error)}</p>
          {isNotFound(state.error) ? <p>{NOT_FOUND_HINT}</p> : null}
          {state.data === null ? null : <p>{DETAIL_STALE_TEXT}</p>}
          {state.error.kind === "session_required" || isNotFound(state.error) ? null : (
            <button type="button" className="btn btn--secondary" onClick={remote.reload}>Thử lại</button>
          )}
        </div>
      ) : null}
      {state.data === null && state.phase === "error" && isNotFound(state.error) ? (
        <p><Link to={PROJECTS_ROUTE}>← Quay lại danh sách project</Link></p>
      ) : null}
      {state.data === null ? null : (
        <ProjectDetailView
          key={state.data.project.projectId}
          detail={state.data}
          api={api}
          onChanged={remote.apply}
          onReload={remote.reload}
        />
      )}
    </>
  );
}

export type ProjectsPageProps = {
  stream: EventStreamSnapshot;
  api?: ProjectsApi;
};

/** MOD-03 UI: list/search/create, and detail/edit/validate/archive at `/projects?project=<id>`. */
export function ProjectsPage({ stream, api = projectsApi }: ProjectsPageProps) {
  const [params] = useSearchParams();
  const projectId = params.get(PROJECT_QUERY_PARAM);
  const refreshToken = useProjectEventRefresh(stream.events);
  return (
    <article className="page projects-page">
      <h1>Dự án (Projects)</h1>
      {projectId === null || projectId === "" ? (
        <ListScreen api={api} refreshToken={refreshToken} stream={stream} />
      ) : (
        <DetailScreen api={api} refreshToken={refreshToken} projectId={projectId} />
      )}
    </article>
  );
}

/** Route element: takes the shared event stream from the shell's outlet context. */
export function ProjectsRoute() {
  const { stream } = useOutletContext<ShellContext>();
  return <ProjectsPage stream={stream} />;
}
