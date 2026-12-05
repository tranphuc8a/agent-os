import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";

/** Named, allow-listed operations of MOD-03 (keys of POST /api/commands/:operation). */
export const PROJECT_CREATE = "project.create";
export const PROJECT_UPDATE = "project.update";
export const PROJECT_ARCHIVE = "project.archive";
export const WORKSPACE_VALIDATE = "workspace.validate";

/** `project.search` is a read: `GET /api/projects?q=&lifecycle=&limit=`; detail: `GET /api/projects/:projectId`. */
export const PROJECTS_PATH = "/api/projects";

export const PROJECT_NAME_MAX_LENGTH = 120;
export const WORKSPACE_PATH_MAX_LENGTH = 4096;
export const PROJECT_METADATA_MAX_BYTES = 16 * 1024;
export const PROJECT_METADATA_MAX_DEPTH = 8;
export const PROJECT_SEARCH_MAX_LENGTH = 200;
export const PROJECT_SEARCH_DEFAULT_LIMIT = 100;
export const PROJECT_SEARCH_MAX_LIMIT = 200;

/** Owner `source` of MOD-03 domain events. */
export const PROJECT_EVENT_SOURCE = "project-management";
/** `source` of the EvidenceRef produced by a real filesystem inspection. */
export const FILESYSTEM_EVIDENCE_SOURCE = "filesystem.inspection";

export const PROJECT_EVENT_TYPES = {
  created: "ProjectCreated",
  updated: "ProjectUpdated",
  archived: "ProjectArchived",
  accessibilityChanged: "WorkspaceAccessibilityChanged",
  grantChanged: "WorkspaceGrantChanged",
} as const;

/** Stable outcome codes (design MOD-03 §6) plus the generic lookup/concurrency codes of the module. */
export const PROJECT_ERRORS = {
  PROJECT_WORKSPACE_INVALID: "PROJECT_WORKSPACE_INVALID",
  PROJECT_WORKSPACE_INACCESSIBLE: "PROJECT_WORKSPACE_INACCESSIBLE",
  PROJECT_WORKSPACE_UNKNOWN: "PROJECT_WORKSPACE_UNKNOWN",
  PROJECT_OUTSIDE_SCOPE: "PROJECT_OUTSIDE_SCOPE",
  PROJECT_SYMLINK_BLOCKED: "PROJECT_SYMLINK_BLOCKED",
  PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED: "PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED",
  PROJECT_ARCHIVE_REQUIRED: "PROJECT_ARCHIVE_REQUIRED",
  PROJECT_PATH_CHANGED: "PROJECT_PATH_CHANGED",
  PROJECT_WORKSPACE_FORBIDDEN: "PROJECT_WORKSPACE_FORBIDDEN",
  PROJECT_NOT_FOUND: "PROJECT_NOT_FOUND",
  PROJECT_CONFLICT: "PROJECT_CONFLICT",
  PROJECT_ARCHIVED: "PROJECT_ARCHIVED",
  PROJECT_WORKSPACE_GRANT_MISSING: "PROJECT_WORKSPACE_GRANT_MISSING",
} as const;

export type ProjectErrorCode = (typeof PROJECT_ERRORS)[keyof typeof PROJECT_ERRORS];

export const projectErrorCodeSchema = z.enum(
  Object.values(PROJECT_ERRORS) as [ProjectErrorCode, ...ProjectErrorCode[]],
);

export const projectLifecycleSchema = z.enum(["draft", "active", "archived"]);
export type ProjectLifecycle = z.infer<typeof projectLifecycleSchema>;

export const workspaceAccessibilitySchema = z.enum([
  "available",
  "invalid",
  "inaccessible",
  "outside_granted_scope",
  "unknown",
]);
export type WorkspaceAccessibility = z.infer<typeof workspaceAccessibilitySchema>;

/** Why a workspace check ended as it did. Not persisted: it travels in command/guard results and events. */
export const workspaceReasonSchema = z.enum([
  "ok",
  "missing",
  "not_directory",
  "permission_denied",
  "symlink_loop",
  "dangling_symlink",
  "unsupported_link_target",
  "io_error",
  "path_changed",
  "filesystem_root",
  "forbidden_location",
]);
export type WorkspaceReason = z.infer<typeof workspaceReasonSchema>;

/** True when `value` has a C0 control character (incl. NUL) or DEL. */
export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const FORBIDDEN_METADATA_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const utf8 = new TextEncoder();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function walkMetadata(value: unknown, depth: number): string | undefined {
  if (depth > PROJECT_METADATA_MAX_DEPTH) return "metadata is nested too deeply";
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? undefined : "metadata numbers must be finite";
  if (Array.isArray(value)) {
    for (const item of value) {
      const problem = walkMetadata(item, depth + 1);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  if (!isPlainObject(value)) return "metadata must contain JSON values only";
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_METADATA_KEYS.has(key)) return "metadata contains a forbidden key";
    const problem = walkMetadata(value[key], depth + 1);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** Returns a human-readable problem, or undefined when `value` is acceptable project metadata. */
export function validateProjectMetadata(value: unknown): string | undefined {
  if (!isPlainObject(value)) return "metadata must be an object";
  const problem = walkMetadata(value, 1);
  if (problem !== undefined) return problem;
  if (utf8.encode(JSON.stringify(value)).length > PROJECT_METADATA_MAX_BYTES) {
    return `metadata exceeds ${PROJECT_METADATA_MAX_BYTES} bytes`;
  }
  return undefined;
}

export type ProjectMetadata = Record<string, unknown>;

export const projectMetadataSchema = z.custom<ProjectMetadata>(
  (value) => validateProjectMetadata(value) === undefined,
  { message: "invalid project metadata" },
);

export const projectNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(PROJECT_NAME_MAX_LENGTH)
  .refine((name) => !hasControlCharacters(name), { message: "name contains control characters" });

/**
 * Platform-independent checks only. The backend additionally requires the path to be absolute on
 * ITS platform (and rejects UNC/device forms on Windows); the browser's reading of a path is never
 * canonical.
 */
export const workspacePathSchema = z
  .string()
  .min(1)
  .max(WORKSPACE_PATH_MAX_LENGTH)
  .refine((value) => !hasControlCharacters(value), { message: "path contains control characters" });

export const projectSchema = z.object({
  projectId: z.uuid(),
  name: z.string(),
  workspacePath: z.string(),
  metadata: projectMetadataSchema,
  lifecycle: projectLifecycleSchema,
  accessibility: workspaceAccessibilitySchema,
  accessibilityCheckedAt: z.iso.datetime(),
  accessibilityEvidence: z.array(evidenceRefSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Project = z.infer<typeof projectSchema>;

export const workspaceGrantLifecycleSchema = z.enum(["pending", "granted", "denied", "revoked", "expired"]);
export type WorkspaceGrantLifecycle = z.infer<typeof workspaceGrantLifecycleSchema>;

export const workspaceGrantSchema = z.object({
  projectId: z.uuid(),
  grantId: z.uuid(),
  canonicalWorkspaceRoot: z.string(),
  scope: z.literal("project_workspace"),
  lifecycle: workspaceGrantLifecycleSchema,
  grantedAt: z.iso.datetime().optional(),
  checkedAt: z.iso.datetime(),
  evidence: z.array(evidenceRefSchema),
});
export type WorkspaceGrant = z.infer<typeof workspaceGrantSchema>;

export const symlinkStateSchema = z.enum(["none", "resolved", "blocked", "unknown"]);
export type SymlinkState = z.infer<typeof symlinkStateSchema>;

export const canonicalPathCheckSchema = z.object({
  projectId: z.uuid(),
  requestedPath: z.string(),
  canonicalPath: z.string().optional(),
  workspaceRoot: z.string(),
  insideWorkspace: z.boolean(),
  symlink: symlinkStateSchema,
  accessibility: workspaceAccessibilitySchema,
  evidence: z.array(evidenceRefSchema),
});
export type CanonicalPathCheck = z.infer<typeof canonicalPathCheckSchema>;

export const createProjectInputSchema = z.strictObject({
  name: projectNameSchema,
  workspacePath: workspacePathSchema,
  metadata: projectMetadataSchema.optional(),
});
export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;

export const updateProjectFieldsSchema = z.strictObject({
  projectId: z.uuid(),
  /** Optimistic concurrency: must equal the stored `updatedAt`, else PROJECT_CONFLICT. */
  expectedUpdatedAt: z.iso.datetime(),
  name: projectNameSchema.optional(),
  workspacePath: workspacePathSchema.optional(),
  metadata: projectMetadataSchema.optional(),
});

export const UPDATE_REQUIRES_A_FIELD = "at least one of name, workspacePath, metadata is required";

export function hasUpdateField(input: {
  name?: string | undefined;
  workspacePath?: string | undefined;
  metadata?: ProjectMetadata | undefined;
}): boolean {
  return input.name !== undefined || input.workspacePath !== undefined || input.metadata !== undefined;
}

export const updateProjectInputSchema = updateProjectFieldsSchema.refine(hasUpdateField, {
  message: UPDATE_REQUIRES_A_FIELD,
});
export type UpdateProjectInput = z.infer<typeof updateProjectInputSchema>;

export const archiveProjectInputSchema = z.strictObject({
  projectId: z.uuid(),
  expectedUpdatedAt: z.iso.datetime().optional(),
});
export type ArchiveProjectInput = z.infer<typeof archiveProjectInputSchema>;

export const validateWorkspaceInputSchema = z.strictObject({ projectId: z.uuid() });
export type ValidateWorkspaceInput = z.infer<typeof validateWorkspaceInputSchema>;

/** Result of one real filesystem inspection of a project's workspace root. */
export const workspaceInspectionSchema = z.object({
  check: canonicalPathCheckSchema,
  code: projectErrorCodeSchema.nullable(),
  reason: workspaceReasonSchema,
});
export type WorkspaceInspection = z.infer<typeof workspaceInspectionSchema>;

export const projectDetailSchema = z.object({ project: projectSchema, grant: workspaceGrantSchema });
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

export const createProjectDataSchema = projectDetailSchema.extend({ inspection: workspaceInspectionSchema });
export type CreateProjectData = z.infer<typeof createProjectDataSchema>;

export const updateProjectDataSchema = projectDetailSchema.extend({
  /** Present only when `workspacePath` was part of the update (the root was re-inspected). */
  inspection: workspaceInspectionSchema.optional(),
});
export type UpdateProjectData = z.infer<typeof updateProjectDataSchema>;

export const archiveProjectDataSchema = projectDetailSchema;
export type ArchiveProjectData = z.infer<typeof archiveProjectDataSchema>;

export const validateWorkspaceDataSchema = createProjectDataSchema;
export type ValidateWorkspaceData = z.infer<typeof validateWorkspaceDataSchema>;

export const projectListSchema = z.object({ projects: z.array(projectSchema) });
export type ProjectList = z.infer<typeof projectListSchema>;

export const searchProjectsQuerySchema = z.strictObject({
  q: z.string().trim().max(PROJECT_SEARCH_MAX_LENGTH).optional(),
  lifecycle: projectLifecycleSchema.optional(),
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(PROJECT_SEARCH_MAX_LIMIT))
    .optional(),
});
export type SearchProjectsQuery = z.infer<typeof searchProjectsQuerySchema>;

export const workspaceActionSchema = z.enum(["read", "write", "create", "destructive", "outside_workspace"]);
export type WorkspaceAction = z.infer<typeof workspaceActionSchema>;

export type WorkspaceActionTarget = {
  projectId: string;
  requestedPath: string;
  action: WorkspaceAction;
  runId?: string;
  /** Not in the design DTO; additive so MOD-09 can bind an approval to the requesting agent. */
  agentId?: string;
};

export const workspaceDecisionSchema = z.enum(["allow", "approval_required", "blocked"]);
export type WorkspaceDecision = z.infer<typeof workspaceDecisionSchema>;

export const workspaceGuardReasonSchema = z.enum([
  "in_scope",
  "approved",
  "approval_pending",
  "approval_not_decided",
  "approval_denied",
  "outside_scope",
  "destructive_action",
  "project_not_found",
  "project_archived",
  "workspace_not_available",
  "grant_not_granted",
  "path_unsupported",
  "path_malformed",
  "action_unsupported",
  "target_forbidden",
  "target_missing",
  "target_inaccessible",
  "target_unknown",
]);
export type WorkspaceGuardReason = z.infer<typeof workspaceGuardReasonSchema>;

export const workspaceGuardResultSchema = z.object({
  decision: workspaceDecisionSchema,
  reason: workspaceGuardReasonSchema,
  code: projectErrorCodeSchema.nullable(),
  check: canonicalPathCheckSchema,
});
export type WorkspaceGuardResult = z.infer<typeof workspaceGuardResultSchema>;
