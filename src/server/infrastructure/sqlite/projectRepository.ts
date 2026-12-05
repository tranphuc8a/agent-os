import { z } from "zod";
import {
  evidenceRefSchema,
  projectMetadataSchema,
  type EvidenceRef,
  type Project,
  type ProjectLifecycle,
  type WorkspaceAccessibility,
  type WorkspaceGrant,
  type WorkspaceGrantLifecycle,
} from "../../../shared/contracts/index.js";
import type { Db } from "./database.js";

type ProjectRow = {
  project_id: string;
  name: string;
  workspace_path: string;
  metadata_json: string;
  lifecycle: ProjectLifecycle;
  accessibility: WorkspaceAccessibility;
  accessibility_checked_at: string;
  accessibility_evidence_json: string;
  search_text: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
};

type GrantRow = {
  grant_id: string;
  project_id: string;
  canonical_workspace_root: string;
  scope: "project_workspace";
  lifecycle: WorkspaceGrantLifecycle;
  granted_at: string | null;
  checked_at: string;
  evidence_json: string;
  created_at: string;
};

const evidenceListSchema = z.array(evidenceRefSchema);

function parseEvidence(json: string): EvidenceRef[] {
  return evidenceListSchema.parse(JSON.parse(json));
}

function toProject(row: ProjectRow): Project {
  return {
    projectId: row.project_id,
    name: row.name,
    workspacePath: row.workspace_path,
    metadata: projectMetadataSchema.parse(JSON.parse(row.metadata_json)),
    lifecycle: row.lifecycle,
    accessibility: row.accessibility,
    accessibilityCheckedAt: row.accessibility_checked_at,
    accessibilityEvidence: parseEvidence(row.accessibility_evidence_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toGrant(row: GrantRow): WorkspaceGrant {
  const grant: WorkspaceGrant = {
    projectId: row.project_id,
    grantId: row.grant_id,
    canonicalWorkspaceRoot: row.canonical_workspace_root,
    scope: row.scope,
    lifecycle: row.lifecycle,
    checkedAt: row.checked_at,
    evidence: parseEvidence(row.evidence_json),
  };
  if (row.granted_at !== null) grant.grantedAt = row.granted_at;
  return grant;
}

export type NewProject = { project: Project; searchText: string; archivedAt?: string };

export function insertProject(db: Db, { project, searchText, archivedAt }: NewProject): void {
  db.prepare(
    `INSERT INTO projects
       (project_id, name, workspace_path, metadata_json, lifecycle, accessibility, accessibility_checked_at,
        accessibility_evidence_json, search_text, created_at, updated_at, archived_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    project.projectId,
    project.name,
    project.workspacePath,
    JSON.stringify(project.metadata),
    project.lifecycle,
    project.accessibility,
    project.accessibilityCheckedAt,
    JSON.stringify(project.accessibilityEvidence),
    searchText,
    project.createdAt,
    project.updatedAt,
    archivedAt ?? null,
  );
}

/** Rewrites every mutable column of an existing project (the caller passes the full new state). */
export function saveProject(db: Db, { project, searchText, archivedAt }: NewProject): void {
  const info = db
    .prepare(
      `UPDATE projects SET
         name = ?, workspace_path = ?, metadata_json = ?, lifecycle = ?, accessibility = ?,
         accessibility_checked_at = ?, accessibility_evidence_json = ?, search_text = ?, updated_at = ?,
         archived_at = CASE WHEN ? IS NULL THEN archived_at ELSE ? END
       WHERE project_id = ?`,
    )
    .run(
      project.name,
      project.workspacePath,
      JSON.stringify(project.metadata),
      project.lifecycle,
      project.accessibility,
      project.accessibilityCheckedAt,
      JSON.stringify(project.accessibilityEvidence),
      searchText,
      project.updatedAt,
      archivedAt ?? null,
      archivedAt ?? null,
      project.projectId,
    );
  if (info.changes !== 1) throw new Error(`project ${project.projectId} does not exist`);
}

export function getProject(db: Db, projectId: string): Project | undefined {
  const row = db.prepare("SELECT * FROM projects WHERE project_id = ?").get(projectId) as ProjectRow | undefined;
  return row === undefined ? undefined : toProject(row);
}

export type ProjectSearch = {
  terms: readonly string[];
  lifecycle?: ProjectLifecycle;
  limit: number;
  /** Called with the id of a row that could not be read (it is skipped); never given row content. */
  onUnreadableRow?: (projectId: string) => void;
};

/**
 * Newest-updated first. Every term must occur in the stored (folded) name/metadata text.
 * A row that no longer parses is skipped (and reported) instead of failing the whole search.
 */
export function searchProjects(db: Db, { terms, lifecycle, limit, onUnreadableRow }: ProjectSearch): Project[] {
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  for (const term of terms) {
    conditions.push("instr(search_text, ?) > 0");
    params.push(term);
  }
  if (lifecycle !== undefined) {
    conditions.push("lifecycle = ?");
    params.push(lifecycle);
  }
  const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
  const rows = db
    .prepare(`SELECT * FROM projects ${where} ORDER BY updated_at DESC, project_id ASC LIMIT ?`)
    .all(...params, limit) as ProjectRow[];
  const projects: Project[] = [];
  for (const row of rows) {
    try {
      projects.push(toProject(row));
    } catch {
      onUnreadableRow?.(row.project_id);
    }
  }
  return projects;
}

export function listUnarchivedProjectIds(db: Db): string[] {
  const rows = db
    .prepare("SELECT project_id FROM projects WHERE lifecycle <> 'archived' ORDER BY created_at, project_id")
    .all() as { project_id: string }[];
  return rows.map((row) => row.project_id);
}

export function insertGrant(db: Db, grant: WorkspaceGrant, createdAt: string): void {
  db.prepare(
    `INSERT INTO workspace_grants
       (grant_id, project_id, canonical_workspace_root, scope, lifecycle, granted_at, checked_at, evidence_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    grant.grantId,
    grant.projectId,
    grant.canonicalWorkspaceRoot,
    grant.scope,
    grant.lifecycle,
    grant.grantedAt ?? null,
    grant.checkedAt,
    JSON.stringify(grant.evidence),
    createdAt,
  );
}

export function saveGrant(db: Db, grant: WorkspaceGrant): void {
  const info = db
    .prepare(
      `UPDATE workspace_grants SET
         canonical_workspace_root = ?, lifecycle = ?, granted_at = ?, checked_at = ?, evidence_json = ?
       WHERE grant_id = ?`,
    )
    .run(
      grant.canonicalWorkspaceRoot,
      grant.lifecycle,
      grant.grantedAt ?? null,
      grant.checkedAt,
      JSON.stringify(grant.evidence),
      grant.grantId,
    );
  if (info.changes !== 1) throw new Error(`grant ${grant.grantId} does not exist`);
}

/** The live grant (pending or granted) of a project, if any. */
export function getLiveGrant(db: Db, projectId: string): WorkspaceGrant | undefined {
  const row = db
    .prepare("SELECT * FROM workspace_grants WHERE project_id = ? AND lifecycle IN ('pending', 'granted')")
    .get(projectId) as GrantRow | undefined;
  return row === undefined ? undefined : toGrant(row);
}

/** Latest grant of any lifecycle (history view when no live grant exists). */
export function getLatestGrant(db: Db, projectId: string): WorkspaceGrant | undefined {
  const row = db
    .prepare("SELECT * FROM workspace_grants WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(projectId) as GrantRow | undefined;
  return row === undefined ? undefined : toGrant(row);
}

export function countGrants(db: Db, projectId: string): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM workspace_grants WHERE project_id = ?").get(projectId) as {
    n: number;
  };
  return row.n;
}
