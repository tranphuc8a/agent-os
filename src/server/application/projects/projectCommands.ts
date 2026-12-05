import { randomUUID } from "node:crypto";
import {
  archiveProjectInputSchema,
  createProjectInputSchema,
  hasUpdateField,
  PROJECT_ARCHIVE,
  PROJECT_CREATE,
  PROJECT_ERRORS,
  PROJECT_EVENT_SOURCE,
  PROJECT_EVENT_TYPES,
  PROJECT_UPDATE,
  UPDATE_REQUIRES_A_FIELD,
  updateProjectFieldsSchema,
  validateWorkspaceInputSchema,
  workspacePathSchema,
  WORKSPACE_VALIDATE,
  type ArchiveProjectData,
  type CreateProjectData,
  type EvidenceRef,
  type Project,
  type ProjectErrorCode,
  type UpdateProjectData,
  type ValidateWorkspaceData,
  type WorkspaceGrant,
  type WorkspaceInspection,
} from "../../../shared/contracts/index.js";
import { buildSearchText, nextUpdatedAt } from "../../domain/projects/search.js";
import {
  getLatestGrant,
  getLiveGrant,
  getProject,
  insertGrant,
  insertProject,
  saveGrant,
  saveProject,
} from "../../infrastructure/sqlite/projectRepository.js";
import { defineCommand, type Command, type CommandFailure } from "../commands.js";
import type { Tx } from "../unitOfWork.js";
import type { ProjectModuleDeps } from "./ports.js";
import { observeRoot } from "./rootInspection.js";

const ENTITY_TYPE = "project";

function failure(code: ProjectErrorCode, message: string, entityId?: string): CommandFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      source: PROJECT_EVENT_SOURCE,
      retryable: false,
      ...(entityId === undefined ? {} : { entityId }),
    },
  };
}

const notFound = (projectId: string): CommandFailure =>
  failure(PROJECT_ERRORS.PROJECT_NOT_FOUND, "Project not found", projectId);
const archived = (projectId: string): CommandFailure =>
  failure(PROJECT_ERRORS.PROJECT_ARCHIVED, "Project is archived", projectId);

function newGrant(input: {
  projectId: string;
  root: string;
  granted: boolean;
  now: string;
  evidence: EvidenceRef;
}): WorkspaceGrant {
  return {
    projectId: input.projectId,
    grantId: randomUUID(),
    canonicalWorkspaceRoot: input.root,
    scope: "project_workspace",
    lifecycle: input.granted ? "granted" : "pending",
    ...(input.granted ? { grantedAt: input.now } : {}),
    checkedAt: input.now,
    evidence: [input.evidence],
  };
}

/** Builds the payload schemas of the MOD-03 commands for the platform's path rules. */
export function createProjectPayloadSchemas(deps: ProjectModuleDeps) {
  const absolutePath = workspacePathSchema
    .refine((value) => deps.policy.classify(value) === "absolute", {
      message: "workspacePath must be an absolute local path on this platform",
    })
    .refine((value) => !deps.policy.equal(deps.policy.rootOf(value), value), {
      message: "a filesystem root cannot be a workspace",
    });
  return {
    create: createProjectInputSchema.extend({ workspacePath: absolutePath }),
    update: updateProjectFieldsSchema
      .extend({ workspacePath: absolutePath.optional() })
      .refine(hasUpdateField, { message: UPDATE_REQUIRES_A_FIELD }),
  };
}

export function createProjectCommands(deps: ProjectModuleDeps): Command[] {
  const schemas = createProjectPayloadSchemas(deps);

  const create = defineCommand({
    name: PROJECT_CREATE,
    payloadSchema: schemas.create,
    handler: (tx, payload, ctx): { data: CreateProjectData } => {
      const now = ctx.now();
      const projectId = randomUUID();
      const eventId = randomUUID();
      const metadata = payload.metadata ?? {};
      const observed = observeRoot(deps, { projectId, workspacePath: payload.workspacePath, now });
      const { evidence, inspection } = observed.describe(eventId);
      const available = observed.classification.accessibility === "available";

      const project: Project = {
        projectId,
        name: payload.name,
        workspacePath: payload.workspacePath,
        metadata,
        lifecycle: available ? "active" : "draft",
        accessibility: observed.classification.accessibility,
        accessibilityCheckedAt: now,
        accessibilityEvidence: [evidence],
        createdAt: now,
        updatedAt: now,
      };
      const grant = newGrant({
        projectId,
        root: observed.classification.canonicalRoot ?? deps.policy.displayPath(payload.workspacePath),
        granted: available,
        now,
        evidence,
      });
      insertProject(tx.db, { project, searchText: buildSearchText(project.name, metadata) });
      insertGrant(tx.db, grant, now);
      tx.appendEvent({
        eventId,
        entityType: ENTITY_TYPE,
        entityId: projectId,
        eventType: PROJECT_EVENT_TYPES.created,
        occurredAt: now,
        source: PROJECT_EVENT_SOURCE,
        correlationId: ctx.correlationId,
        payload: { name: project.name, lifecycle: project.lifecycle, accessibility: project.accessibility },
      });
      return { data: { project, grant, inspection } };
    },
  });

  const update = defineCommand({
    name: PROJECT_UPDATE,
    payloadSchema: schemas.update,
    handler: (tx, payload, ctx) => {
      const current = getProject(tx.db, payload.projectId);
      if (current === undefined) return notFound(payload.projectId);
      if (current.lifecycle === "archived") return archived(current.projectId);
      if (payload.expectedUpdatedAt !== current.updatedAt) {
        return failure(
          PROJECT_ERRORS.PROJECT_CONFLICT,
          "Project was changed since it was read; reload and retry",
          current.projectId,
        );
      }

      const now = ctx.now();
      const changed: string[] = [];
      let project: Project = { ...current, updatedAt: nextUpdatedAt(current.updatedAt, now) };
      if (payload.name !== undefined) {
        project = { ...project, name: payload.name };
        changed.push("name");
      }
      if (payload.metadata !== undefined) {
        project = { ...project, metadata: payload.metadata };
        changed.push("metadata");
      }

      let grant = getLiveGrant(tx.db, current.projectId);
      let inspection: WorkspaceInspection | undefined;
      let accessibilityEventId: string | undefined;
      if (payload.workspacePath !== undefined) {
        changed.push("workspacePath");
        const observed = observeRoot(deps, {
          projectId: current.projectId,
          workspacePath: payload.workspacePath,
          now,
        });
        const accessibilityChanges = observed.classification.accessibility !== current.accessibility;
        accessibilityEventId = accessibilityChanges ? randomUUID() : undefined;
        const described = observed.describe(accessibilityEventId);
        inspection = described.inspection;
        const available = observed.classification.accessibility === "available";
        const root = observed.classification.canonicalRoot ?? deps.policy.displayPath(payload.workspacePath);

        const keepsGrant =
          grant !== undefined &&
          grant.lifecycle === "granted" &&
          available &&
          payload.workspacePath === current.workspacePath &&
          deps.policy.equal(grant.canonicalWorkspaceRoot, root);
        if (grant !== undefined && keepsGrant) {
          grant = { ...grant, checkedAt: now, evidence: [described.evidence] };
          saveGrant(tx.db, grant);
        } else {
          if (grant !== undefined) saveGrant(tx.db, { ...grant, lifecycle: "revoked", checkedAt: now });
          grant = newGrant({ projectId: current.projectId, root, granted: available, now, evidence: described.evidence });
          insertGrant(tx.db, grant, now);
        }
        project = {
          ...project,
          workspacePath: payload.workspacePath,
          accessibility: observed.classification.accessibility,
          accessibilityCheckedAt: now,
          accessibilityEvidence: [described.evidence],
          lifecycle: available && project.lifecycle === "draft" ? "active" : project.lifecycle,
        };
      }
      saveProject(tx.db, { project, searchText: buildSearchText(project.name, project.metadata) });

      tx.appendEvent({
        entityType: ENTITY_TYPE,
        entityId: project.projectId,
        eventType: PROJECT_EVENT_TYPES.updated,
        occurredAt: now,
        source: PROJECT_EVENT_SOURCE,
        correlationId: ctx.correlationId,
        payload: { changed, lifecycle: project.lifecycle, accessibility: project.accessibility },
      });
      if (accessibilityEventId !== undefined && inspection !== undefined) {
        tx.appendEvent({
          eventId: accessibilityEventId,
          entityType: ENTITY_TYPE,
          entityId: project.projectId,
          eventType: PROJECT_EVENT_TYPES.accessibilityChanged,
          occurredAt: now,
          source: PROJECT_EVENT_SOURCE,
          correlationId: ctx.correlationId,
          payload: {
            previous: current.accessibility,
            current: project.accessibility,
            reason: inspection.reason,
            trigger: "update",
          },
        });
      }
      if (grant === undefined) throw new Error("project has no workspace grant");
      const data: UpdateProjectData = { project, grant, ...(inspection === undefined ? {} : { inspection }) };
      return { data };
    },
  });

  const archive = defineCommand({
    name: PROJECT_ARCHIVE,
    payloadSchema: archiveProjectInputSchema,
    handler: (tx, payload, ctx) => {
      const current = getProject(tx.db, payload.projectId);
      if (current === undefined) return notFound(payload.projectId);
      if (current.lifecycle === "archived") return archived(current.projectId);
      if (payload.expectedUpdatedAt !== undefined && payload.expectedUpdatedAt !== current.updatedAt) {
        return failure(
          PROJECT_ERRORS.PROJECT_CONFLICT,
          "Project was changed since it was read; reload and retry",
          current.projectId,
        );
      }
      const now = ctx.now();
      const project: Project = {
        ...current,
        lifecycle: "archived",
        updatedAt: nextUpdatedAt(current.updatedAt, now),
      };
      saveProject(tx.db, {
        project,
        searchText: buildSearchText(project.name, project.metadata),
        archivedAt: project.updatedAt,
      });
      tx.appendEvent({
        entityType: ENTITY_TYPE,
        entityId: project.projectId,
        eventType: PROJECT_EVENT_TYPES.archived,
        occurredAt: now,
        source: PROJECT_EVENT_SOURCE,
        correlationId: ctx.correlationId,
        payload: { previousLifecycle: current.lifecycle, archivedAt: project.updatedAt },
      });
      const grant = getLiveGrant(tx.db, project.projectId) ?? getLatestGrant(tx.db, project.projectId);
      if (grant === undefined) throw new Error("project has no workspace grant");
      const data: ArchiveProjectData = { project, grant };
      return { data };
    },
  });

  const validate = defineCommand({
    name: WORKSPACE_VALIDATE,
    payloadSchema: validateWorkspaceInputSchema,
    handler: (tx, payload, ctx) => {
      const current = getProject(tx.db, payload.projectId);
      if (current === undefined) return notFound(payload.projectId);
      if (current.lifecycle === "archived") return archived(current.projectId);
      return validateWorkspace(tx, deps, current, ctx.now(), ctx.correlationId);
    },
  });

  return [create, update, archive, validate];
}

function validateWorkspace(
  tx: Tx,
  deps: ProjectModuleDeps,
  current: Project,
  now: string,
  correlationId: string,
): { data: ValidateWorkspaceData; evidence?: EvidenceRef[] } {
  const live = getLiveGrant(tx.db, current.projectId);
  const observed = observeRoot(deps, {
    projectId: current.projectId,
    workspacePath: current.workspacePath,
    ...(live?.lifecycle === "granted" ? { grantedRoot: live.canonicalWorkspaceRoot } : {}),
    now,
  });
  const { classification } = observed;
  const available = classification.accessibility === "available";
  const promotesGrant = available && (live === undefined || live.lifecycle === "pending");
  const promotesLifecycle = available && current.lifecycle === "draft";
  const changed =
    classification.accessibility !== current.accessibility || promotesGrant || promotesLifecycle;

  const eventId = changed ? randomUUID() : undefined;
  const { evidence, inspection } = observed.describe(eventId);

  let grant: WorkspaceGrant;
  if (promotesGrant) {
    const root = classification.canonicalRoot ?? deps.policy.displayPath(current.workspacePath);
    if (live === undefined) {
      grant = newGrant({ projectId: current.projectId, root, granted: true, now, evidence });
      insertGrant(tx.db, grant, now);
    } else {
      grant = {
        ...live,
        canonicalWorkspaceRoot: root,
        lifecycle: "granted",
        grantedAt: now,
        checkedAt: now,
        evidence: [evidence],
      };
      saveGrant(tx.db, grant);
    }
  } else if (live !== undefined) {
    grant = { ...live, checkedAt: now, evidence: [evidence] };
    saveGrant(tx.db, grant);
  } else {
    grant = newGrant({
      projectId: current.projectId,
      root: classification.canonicalRoot ?? deps.policy.displayPath(current.workspacePath),
      granted: false,
      now,
      evidence,
    });
    insertGrant(tx.db, grant, now);
  }

  const project: Project = {
    ...current,
    accessibility: classification.accessibility,
    accessibilityCheckedAt: now,
    accessibilityEvidence: [evidence],
    lifecycle: promotesLifecycle ? "active" : current.lifecycle,
  };
  saveProject(tx.db, { project, searchText: buildSearchText(project.name, project.metadata) });

  if (eventId !== undefined) {
    tx.appendEvent({
      eventId,
      entityType: ENTITY_TYPE,
      entityId: project.projectId,
      eventType: PROJECT_EVENT_TYPES.accessibilityChanged,
      occurredAt: now,
      source: PROJECT_EVENT_SOURCE,
      correlationId,
      payload: {
        previous: current.accessibility,
        current: project.accessibility,
        reason: classification.reason,
        trigger: "validate",
        lifecycle: project.lifecycle,
        grantLifecycle: grant.lifecycle,
      },
    });
    return { data: { project, grant, inspection } };
  }
  // Nothing changed, so no event: the fresh filesystem observation itself is the evidence.
  return { data: { project, grant, inspection }, evidence: [evidence] };
}
