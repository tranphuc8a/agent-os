import { Route, Routes } from "react-router-dom";
import { OverviewPage } from "../routes/OverviewPage.js";
import { NotFoundPage } from "../routes/NotFoundPage.js";
import { AgentsPage } from "../features/agents/AgentsPage.js";
import { PlaceholderPage } from "../routes/PlaceholderPage.js";
import { RuntimesRoute } from "../features/runtime/RuntimesPage.js";
import { ProjectsRoute } from "../features/projects/ProjectsPage.js";
import { TasksRoute } from "../features/tasks/TasksPage.js";
import { AppLayout } from "./AppLayout.js";
import { PAGES, type PageDefinition } from "./navigation.js";

function pageElement(page: PageDefinition) {
  switch (page.id) {
    case "overview":
      return <OverviewPage />;
    case "projects":
      return <ProjectsRoute />;
    case "tasks":
      return <TasksRoute />;
    case "agents":
      return <AgentsPage />;
    case "runtimes":
      return <RuntimesRoute />;
    default:
      return <PlaceholderPage page={page} />;
  }
}

/** Routes are derived from the navigation table; router-agnostic so tests can wrap it in StaticRouter. */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        {PAGES.map((page) => (
          <Route
            key={page.id}
            path={page.path}
            element={pageElement(page)}
          />
        ))}
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
