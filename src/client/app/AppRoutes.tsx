import { AgentsPage } from "../features/agents/AgentsPage.js";
import { RuntimesRoute } from "../features/runtime/RuntimesPage.js";
import { SessionsRoute } from "../features/session-terminal/SessionsPage.js";
import { ProjectsRoute } from "../features/projects/ProjectsPage.js";
import { TasksRoute } from "../features/tasks/TasksPage.js";
import { NotFoundPage } from "../routes/NotFoundPage.js";
import { OverviewPage } from "../routes/OverviewPage.js";
import { PlaceholderPage } from "../routes/PlaceholderPage.js";
import { RouteTable, type PageComponents } from "./routeTable.js";

const EAGER_PAGES: PageComponents = {
  overview: OverviewPage,
  projects: ProjectsRoute,
  tasks: TasksRoute,
  agents: AgentsPage,
  runtimes: RuntimesRoute,
  sessions: SessionsRoute,
  placeholder: PlaceholderPage,
  notFound: NotFoundPage,
};

/**
 * Synchronous routes for server rendering and unit tests (renderToString cannot wait for lazy chunks).
 * The browser bundle uses LazyAppRoutes instead and never imports this module.
 */
export function AppRoutes() {
  return <RouteTable components={EAGER_PAGES} />;
}
