import type { ComponentType } from "react";
import { Route, Routes } from "react-router-dom";
import { AppLayout } from "./AppLayout.js";
import { PAGES, type PageDefinition } from "./navigation.js";

/** Page components by role. Eager (tests/SSR) and lazy (browser bundle) variants plug into the same table. */
export type PageComponents = {
  overview: ComponentType;
  projects: ComponentType;
  tasks: ComponentType;
  agents: ComponentType;
  runtimes: ComponentType;
  sessions: ComponentType;
  placeholder: ComponentType<{ page: PageDefinition }>;
  notFound: ComponentType;
};

function pageElement(page: PageDefinition, c: PageComponents) {
  switch (page.id) {
    case "overview":
      return <c.overview />;
    case "projects":
      return <c.projects />;
    case "tasks":
      return <c.tasks />;
    case "agents":
      return <c.agents />;
    case "runtimes":
      return <c.runtimes />;
    case "sessions":
      return <c.sessions />;
    default:
      return <c.placeholder page={page} />;
  }
}

/** Routes are derived from the navigation table; router-agnostic so tests can wrap it in StaticRouter. */
export function RouteTable({ components }: { components: PageComponents }) {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        {PAGES.map((page) => (
          <Route key={page.id} path={page.path} element={pageElement(page, components)} />
        ))}
        <Route path="*" element={<components.notFound />} />
      </Route>
    </Routes>
  );
}
