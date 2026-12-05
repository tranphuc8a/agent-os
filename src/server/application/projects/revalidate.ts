import { randomUUID } from "node:crypto";
import {
  PROJECT_EVENT_SOURCE,
  PROJECT_EVENT_TYPES,
  type Project,
} from "../../../shared/contracts/index.js";
import {
  getLiveGrant,
  getProject,
  listUnarchivedProjectIds,
  saveProject,
} from "../../infrastructure/sqlite/projectRepository.js";
import { buildSearchText } from "../../domain/projects/search.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import type { ProjectModuleDeps } from "./ports.js";
import { observeRoot } from "./rootInspection.js";

export type RevalidationSummary = {
  checked: number;
  changed: number;
  failed: number;
  /** Ids of projects whose revalidation threw (they are left untouched). */
  failures: string[];
};

/**
 * Startup revalidation (design MOD-03 §5.3, §7 "Restart"): rechecks every project that is not
 * archived against the real filesystem. Only a CHANGED accessibility is written (with its new
 * evidence) and published as WorkspaceAccessibilityChanged, in the same transaction. It never
 * moves a workspace, creates a replacement path, widens a grant or changes lifecycle. One failing
 * project is counted and skipped; it cannot stop the others or the startup.
 */
export function revalidateProjects(
  uow: UnitOfWorkDeps,
  deps: ProjectModuleDeps,
  clock: () => number = Date.now,
): RevalidationSummary {
  const summary: RevalidationSummary = { checked: 0, changed: 0, failed: 0, failures: [] };
  let ids: string[];
  try {
    ids = listUnarchivedProjectIds(uow.db);
  } catch {
    summary.failed = 1;
    return summary;
  }
  for (const projectId of ids) {
    try {
      const didChange = withTransaction(uow, (tx) => {
        const current = getProject(tx.db, projectId);
        if (current === undefined || current.lifecycle === "archived") return false;
        const now = new Date(clock()).toISOString();
        const grant = getLiveGrant(tx.db, projectId);
        const observed = observeRoot(deps, {
          projectId,
          workspacePath: current.workspacePath,
          ...(grant?.lifecycle === "granted" ? { grantedRoot: grant.canonicalWorkspaceRoot } : {}),
          now,
        });
        if (observed.classification.accessibility === current.accessibility) return false;
        const eventId = randomUUID();
        const { evidence } = observed.describe(eventId);
        const project: Project = {
          ...current,
          accessibility: observed.classification.accessibility,
          accessibilityCheckedAt: now,
          accessibilityEvidence: [evidence],
        };
        saveProject(tx.db, { project, searchText: buildSearchText(project.name, project.metadata) });
        tx.appendEvent({
          eventId,
          entityType: "project",
          entityId: projectId,
          eventType: PROJECT_EVENT_TYPES.accessibilityChanged,
          occurredAt: now,
          source: PROJECT_EVENT_SOURCE,
          correlationId: randomUUID(),
          payload: {
            previous: current.accessibility,
            current: project.accessibility,
            reason: observed.classification.reason,
            trigger: "startup",
          },
        });
        return true;
      });
      summary.checked += 1;
      if (didChange) summary.changed += 1;
    } catch {
      summary.failed += 1;
      summary.failures.push(projectId);
    }
  }
  return summary;
}
