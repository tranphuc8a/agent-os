import { lazy } from "react";
import { RouteTable, type PageComponents } from "./routeTable.js";

const LAZY_PAGES: PageComponents = {
  overview: lazy(() => import("../routes/OverviewPage.js").then((m) => ({ default: m.OverviewPage }))),
  projects: lazy(() => import("../features/projects/ProjectsPage.js").then((m) => ({ default: m.ProjectsRoute }))),
  tasks: lazy(() => import("../features/tasks/TasksPage.js").then((m) => ({ default: m.TasksRoute }))),
  agents: lazy(() => import("../features/agents/AgentsPage.js").then((m) => ({ default: m.AgentsPage }))),
  runtimes: lazy(() => import("../features/runtime/RuntimesPage.js").then((m) => ({ default: m.RuntimesRoute }))),
  sessions: lazy(() =>
    import("../features/session-terminal/SessionsPage.js").then((m) => ({ default: m.SessionsRoute })),
  ),
  placeholder: lazy(() => import("../routes/PlaceholderPage.js").then((m) => ({ default: m.PlaceholderPage }))),
  notFound: lazy(() => import("../routes/NotFoundPage.js").then((m) => ({ default: m.NotFoundPage }))),
};

/** Routes for the browser: each page is its own chunk, fetched when first visited. */
export function LazyAppRoutes() {
  return <RouteTable components={LAZY_PAGES} />;
}
