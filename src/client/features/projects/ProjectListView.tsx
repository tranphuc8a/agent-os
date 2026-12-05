import { Flex, Typography, type TableProps } from "antd";
import { Link } from "react-router-dom";
import type { Project, ProjectList } from "../../../shared/contracts/index.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { LoadingBlock } from "../../ui/LoadingBlock.js";
import { ResponsiveTable } from "../../ui/ResponsiveTable.js";
import { SectionCard } from "../../ui/SectionCard.js";
import { isFiltering } from "./ProjectFilterForm.js";
import { LoadErrorAlert } from "./LoadErrorAlert.js";
import { PathText } from "./PathText.js";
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

export const describeCount = (count: number): string => `${String(count)} project, sắp xếp theo thay đổi gần nhất`;

const checkedAt = (project: Project) => (
  <time dateTime={project.accessibilityCheckedAt}>{formatDateTime(project.accessibilityCheckedAt)}</time>
);

/** Table layout (>= md). Secondary columns drop out below lg; the card layout keeps every fact. */
export const PROJECT_COLUMNS: NonNullable<TableProps<Project>["columns"]> = [
  {
    key: "name",
    title: "Tên",
    rowScope: "row",
    render: (_value, project) => (
      <Link to={projectDetailPath(project.projectId)} className="projects-name">
        {project.name}
      </Link>
    ),
  },
  {
    key: "path",
    title: "Đường dẫn workspace",
    render: (_value, project) => <PathText path={project.workspacePath} compact />,
  },
  { key: "lifecycle", title: "Vòng đời", render: (_value, project) => <LifecycleBadge value={project.lifecycle} /> },
  {
    key: "accessibility",
    title: "Truy cập workspace",
    render: (_value, project) => <AccessibilityBadge value={project.accessibility} />,
  },
  { key: "checked", title: "Kiểm tra lúc", responsive: ["xl"], render: (_value, project) => checkedAt(project) },
];

/** Narrow layout (< md): one card per project with the same facts as the table. */
export function ProjectCard({ project }: { project: Project }) {
  return (
    <Flex vertical gap={6}>
      <Link to={projectDetailPath(project.projectId)} className="projects-card__name">
        {project.name}
      </Link>
      <Flex wrap gap={8}>
        <LifecycleBadge value={project.lifecycle} />
        <AccessibilityBadge value={project.accessibility} />
      </Flex>
      <PathText path={project.workspacePath} />
      <Typography.Text type="secondary">Kiểm tra lúc {checkedAt(project)}</Typography.Text>
    </Flex>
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
    <SectionCard title="Danh sách project">
      <Flex vertical gap={12}>
        {state.phase === "loading" && projects === null ? <LoadingBlock label={LOADING_TEXT} /> : null}
        {state.phase === "loading" && projects !== null ? (
          <Typography.Text type="secondary" role="status">{REFRESHING_TEXT}</Typography.Text>
        ) : null}
        {state.phase === "error" ? (
          <LoadErrorAlert
            message={describeProjectError(state.error)}
            extra={projects === null ? undefined : STALE_TEXT}
            onRetry={state.error.kind === "session_required" ? undefined : onRetry}
          />
        ) : null}
        {projects !== null && projects.length === 0 && state.phase !== "loading" ? (
          <EmptyState description={filtering ? EMPTY_FILTERED_TEXT : EMPTY_TEXT} />
        ) : null}
        {projects !== null && projects.length > 0 ? (
          <>
            <Typography.Text type="secondary">{describeCount(projects.length)}</Typography.Text>
            <ResponsiveTable
              label="Danh sách project"
              rows={projects}
              rowKey={(project) => project.projectId}
              columns={PROJECT_COLUMNS}
              renderCard={(project) => <ProjectCard project={project} />}
            />
            {projects.length >= LIST_LIMIT ? <Typography.Text type="secondary">{LIMIT_TEXT}</Typography.Text> : null}
          </>
        ) : null}
      </Flex>
    </SectionCard>
  );
}
