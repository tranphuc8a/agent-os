/**
 * Single source of truth for primary navigation (UI-001), routes and placeholder content.
 * `moduleId` / `sourcePriority` are copied verbatim from docs/modules/README.md
 * (a unit test cross-checks them so the table cannot silently drift).
 */

export type PageId =
  | "overview"
  | "projects"
  | "tasks"
  | "agents"
  | "runtimes"
  | "sessions"
  | "runs"
  | "skills-tools"
  | "usage"
  | "settings";

export type PageDefinition = {
  id: PageId;
  path: string;
  /** Vietnamese label used in navigation and as the page heading. */
  label: string;
  moduleId: string;
  moduleName: string;
  /** Leading priority token of the module (P0 = required for MVP). */
  priority: "P0" | "P1";
  /** Priority cell of the module exactly as written in docs/modules/README.md. */
  sourcePriority: string;
  /** True when the whole module is outside MVP acceptance. */
  outsideMvp: boolean;
  /** One line describing what will appear once the module exists. */
  description: string;
  /** True when the page has no real feature behind it yet. */
  placeholder: boolean;
};

export const PAGES: readonly PageDefinition[] = [
  {
    id: "overview",
    path: "/",
    label: "Tổng quan",
    moduleId: "MOD-15",
    moduleName: "UI Experience",
    priority: "P0",
    sourcePriority: "P0 trải nghiệm cốt lõi",
    outsideMvp: false,
    description:
      "Tóm tắt project, run, task, approval và cảnh báo cần xử lý từ dữ liệu thật của backend.",
    placeholder: false,
  },
  {
    id: "projects",
    path: "/projects",
    label: "Projects",
    moduleId: "MOD-03",
    moduleName: "Project Management",
    priority: "P0",
    sourcePriority: "P0",
    outsideMvp: false,
    description:
      "Danh sách project, workspace và trạng thái truy cập; task, agent, session, run liên kết sẽ hiện khi các module đó có mặt.",
    placeholder: false,
  },
  {
    id: "tasks",
    path: "/tasks",
    label: "Tasks",
    moduleId: "MOD-04",
    moduleName: "Task Management",
    priority: "P0",
    sourcePriority: "P0",
    outsideMvp: false,
    description:
      "Task theo project với trạng thái, người phụ trách theo vai trò, phụ thuộc và tiêu chí nghiệm thu có bằng chứng.",
    placeholder: false,
  },
  {
    id: "agents",
    path: "/agents",
    label: "Agents",
    moduleId: "MOD-02",
    moduleName: "Agent Registry",
    priority: "P0",
    sourcePriority: "P0; template và skill/tool P1",
    outsideMvp: false,
    description:
      "Sẽ hiển thị cấu hình agent cùng bằng chứng capability của runtime đã phát hiện.",
    placeholder: false,
  },
  {
    id: "runtimes",
    path: "/runtimes",
    label: "Runtime",
    moduleId: "MOD-01",
    moduleName: "Runtime Manager",
    priority: "P0",
    sourcePriority: "P0",
    outsideMvp: false,
    description:
      "Tìm, đăng ký và kiểm tra runtime cài trên máy cùng bằng chứng khả năng start/output/stop; khả năng chưa xác minh không bao giờ hiển thị như hỗ trợ.",
    placeholder: false,
  },
  {
    id: "sessions",
    path: "/sessions",
    label: "Sessions",
    moduleId: "MOD-05",
    moduleName: "Session & Terminal",
    priority: "P0",
    sourcePriority: "P0; điều khiển riêng runtime tùy capability",
    outsideMvp: false,
    description:
      "Tạo và theo dõi phiên làm việc với runtime: vòng đời, output có giới hạn, gửi tin nhắn, dừng, đổi tên, lưu trữ; điều khiển riêng của runtime chỉ hiện khi có bằng chứng capability.",
    placeholder: false,
  },
  {
    id: "runs",
    path: "/runs",
    label: "Runs",
    moduleId: "MOD-07",
    moduleName: "Workflow & Orchestration",
    priority: "P0",
    sourcePriority: "P0; visual editor và dynamic orchestration P1",
    outsideMvp: false,
    description:
      "Sẽ hiển thị mục tiêu, trạng thái, tiến độ, timeline và các hành động khả dụng của từng run.",
    placeholder: true,
  },
  {
    id: "skills-tools",
    path: "/skills-tools",
    label: "Skills/Tools",
    moduleId: "MOD-10",
    moduleName: "Skills & Tools",
    priority: "P1",
    sourcePriority: "P1",
    outsideMvp: true,
    description:
      "Sẽ hiển thị danh mục skill và tool gán cho agent; tính năng này nằm ngoài MVP.",
    placeholder: true,
  },
  {
    id: "usage",
    path: "/usage",
    label: "Usage",
    moduleId: "MOD-12",
    moduleName: "Usage Analytics",
    priority: "P0",
    sourcePriority: "P0 ghi nhận và phân loại usage; báo cáo chi tiết/ngân sách P1",
    outsideMvp: false,
    description:
      "Sẽ hiển thị usage kèm nhãn nguồn reported, estimated hoặc unavailable; không có số liệu thì nói rõ là không có.",
    placeholder: true,
  },
  {
    id: "settings",
    path: "/settings",
    label: "Settings",
    moduleId: "MOD-15",
    moduleName: "UI Experience",
    priority: "P0",
    sourcePriority: "P0 trải nghiệm cốt lõi",
    outsideMvp: false,
    description:
      "Sẽ là điểm vào cấu hình runtime, project và quyền; chưa có tùy chọn nào hoạt động.",
    placeholder: true,
  },
];

export const APP_NAME = "Agent OS";

export function findPageByPath(pathname: string): PageDefinition | undefined {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return PAGES.find((page) => page.path === normalized);
}

export function documentTitleFor(page: PageDefinition | undefined): string {
  return page === undefined ? `Không tìm thấy — ${APP_NAME}` : `${page.label} — ${APP_NAME}`;
}
