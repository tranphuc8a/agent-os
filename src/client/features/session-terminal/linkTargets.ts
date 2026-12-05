/** Router targets of the pages a session links to (UX-002). Kept as plain strings so this feature does not import those pages' code. */
export const projectLink = (projectId: string): string => `/projects?project=${encodeURIComponent(projectId)}`;
export const taskLink = (projectId: string, taskId: string): string =>
  `/tasks?project=${encodeURIComponent(projectId)}&task=${encodeURIComponent(taskId)}`;
export const AGENTS_LINK = "/agents";
export const RUNTIMES_LINK = "/runtimes";
export const PROJECTS_LINK = "/projects";
