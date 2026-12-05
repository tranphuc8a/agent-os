import { ReloadOutlined } from "@ant-design/icons";
import { Alert, Button, Flex } from "antd";
import { useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import type { ShellContext } from "../../app/AppLayout.js";
import { PageHeader } from "../../ui/PageHeader.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import type { EventStreamSnapshot } from "../events/eventStreamController.js";
import { CreateProjectForm } from "./CreateProjectForm.js";
import { LoadErrorAlert } from "./LoadErrorAlert.js";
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
      <PageHeader
        title="Dự án (Projects)"
        description="Project gắn một thư mục workspace trên máy chạy backend. Chỉ project “Đang hoạt động” có workspace “Khả dụng” mới có thể chạy agent."
        actions={
          <Button icon={<ReloadOutlined aria-hidden />} onClick={remote.reload}>
            Làm mới
          </Button>
        }
      />
      <Flex vertical gap={16}>
        <ProjectFilterForm applied={filters} onApply={setFilters} />
        {stream.status === "open" ? null : <Alert type="warning" showIcon role="status" title={STREAM_STALE_TEXT} />}
        <ProjectListView state={remote.state} filters={filters} onRetry={remote.reload} />
        <CreateProjectForm api={api} onCreated={remote.reload} />
      </Flex>
    </>
  );
}

function DetailScreen({ api, refreshToken, projectId }: ScreenProps & { projectId: string }) {
  const remote = useRemote((signal) => api.getProject(projectId, signal), `detail:${projectId}`, refreshToken);
  const { state } = remote;
  return (
    <>
      <PageHeader title="Dự án (Projects)" />
      <Flex vertical gap={16}>
        {state.phase === "loading" && state.data === null ? <LoadingBlock label={DETAIL_LOADING_TEXT} /> : null}
        {state.phase === "error" ? (
          <LoadErrorAlert
            message={describeProjectError(state.error)}
            extra={
              <>
                {isNotFound(state.error) ? <p>{NOT_FOUND_HINT}</p> : null}
                {state.data === null ? null : <p>{DETAIL_STALE_TEXT}</p>}
              </>
            }
            onRetry={state.error.kind === "session_required" || isNotFound(state.error) ? undefined : remote.reload}
          />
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
      </Flex>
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
    <article className="projects-page">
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
