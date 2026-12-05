import type {
  CreateProjectData,
  Project,
  ProjectDetail,
  WorkspaceGrant,
  WorkspaceInspection,
} from "../../../src/shared/contracts/index.js";

export const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
export const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const STAMP = "2026-12-05T08:00:00.000Z";

export function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    projectId: PROJECT_ID,
    name: "Cổng thông tin",
    workspacePath: "/work/portal",
    metadata: { team: "web" },
    lifecycle: "active",
    accessibility: "available",
    accessibilityCheckedAt: STAMP,
    accessibilityEvidence: [{ source: "filesystem.inspection", occurredAt: STAMP, eventId: "evt-1", status: "verified" }],
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

export function makeGrant(projectId = PROJECT_ID): WorkspaceGrant {
  return {
    projectId,
    grantId: "33333333-3333-4333-8333-333333333333",
    canonicalWorkspaceRoot: "/work/portal",
    scope: "project_workspace",
    lifecycle: "granted",
    grantedAt: STAMP,
    checkedAt: STAMP,
    evidence: [],
  };
}

export function makeDetail(overrides: Partial<Project> = {}): ProjectDetail {
  const project = makeProject(overrides);
  return { project, grant: makeGrant(project.projectId) };
}

export function makeInspection(
  overrides: Partial<WorkspaceInspection> = {},
  accessibility: WorkspaceInspection["check"]["accessibility"] = "available",
): WorkspaceInspection {
  return {
    code: null,
    reason: "ok",
    check: {
      projectId: PROJECT_ID,
      requestedPath: "/work/portal",
      canonicalPath: "/work/portal",
      workspaceRoot: "/work/portal",
      insideWorkspace: true,
      symlink: "none",
      accessibility,
      evidence: [],
    },
    ...overrides,
  };
}

export function makeCreateData(overrides: Partial<Project> = {}, inspection = makeInspection()): CreateProjectData {
  return { ...makeDetail(overrides), inspection };
}
