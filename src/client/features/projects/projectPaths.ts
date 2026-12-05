export const PROJECTS_ROUTE = "/projects";
export const PROJECT_QUERY_PARAM = "project";

/** The detail view lives on the same route (`/projects?project=<id>`), so navigation highlighting stays correct. */
export function projectDetailPath(projectId: string): string {
  return `${PROJECTS_ROUTE}?${PROJECT_QUERY_PARAM}=${encodeURIComponent(projectId)}`;
}
