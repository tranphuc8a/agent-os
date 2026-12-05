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
import { appendGrantChanged, stateOf } from "./grantEvents.js";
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
const grantMissing = (projectId: string): CommandFailure =>
  failure(PROJECT_ERRORS.PROJECT_WORKSPACE_GRANT_MISSING, "The project has no workspace grant to change", projectId);
const forbidden = (): CommandFailure =>
  failure(PROJECT_ERRORS.PROJECT_WORKSPACE_FORBIDDEN, "This location cannot be used as a workspace");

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
    handler: (tx, payload, ctx): { data: CreateProjectData } | CommandFailure => {
      const now = ctx.now();
      const projectId = randomUUID();
      const eventId = randomUUID();
      const metadata = payload.metadata ?? {};
      const observed = observeRoot(deps, { projectId, workspacePath: payload.workspacePath, now });
      if (observed.classification.reason === "forbidden_location") return forbidden();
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
      appendGrantChanged(tx, { now, correlationId: ctx.correlationId }, {
        projectId,
        grantId: grant.grantId,
        kind: "created",
        trigger: "create",
        from: null,
        to: stateOf(grant),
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
      if (grant === undefined && payload.workspacePath === undefined) return grantMissing(current.projectId);
      let inspection: WorkspaceInspection | undefined;
      let accessibilityEventId: string | undefined;
      const grantEvents: (() => void)[] = [];
      const auditGrant = (change: Parameters<typeof appendGrantChanged>[2]): void => {
        grantEvents.push(() => {
          appendGrantChanged(tx, { now, correlationId: ctx.correlationId }, change);
        });
      };
      if (payload.workspacePath !== undefined) {
        changed.push("workspacePath");
        // A grant is only ever (re)issued for a path the user really changed. Re-submitting the same
        // path is a re-check against the existing grant: a retargeted symlink must not widen the scope.
        const pathChanged = grant === undefined || payload.workspacePath !== current.workspacePath;
        const observed = observeRoot(deps, {
          projectId: current.projectId,
          workspacePath: payload.workspacePath,
          ...(pathChanged || grant === undefined ? {} : { grantedRoot: grant.canonicalWorkspaceRoot }),
          now,
        });
        if (pathChanged && observed.classification.reason === "forbidden_location") return forbidden();
        const accessibilityChanges = observed.classification.accessibility !== current.accessibility;
        accessibilityEventId = accessibilityChanges ? randomUUID() : undefined;
        const described = observed.describe(accessibilityEventId);
        inspection = described.inspection;
        const available = observed.classification.accessibility === "available";

        if (pathChanged) {
          const root = observed.classification.canonicalRoot ?? deps.policy.displayPath(payload.workspacePath);
          const previous = grant;
          if (previous !== undefined) {
            saveGrant(tx.db, { ...previous, lifecycle: "revoked", checkedAt: now });
            auditGrant({
              projectId: current.projectId,
              grantId: previous.grantId,
              kind: "revoked",
              trigger: "update",
              from: stateOf(previous),
              to: { lifecycle: "revoked", root: previous.canonicalWorkspaceRoot },
            });
          }
          grant = newGrant({ projectId: current.projectId, root, granted: available, now, evidence: described.evidence });
          insertGrant(tx.db, grant, now);
          auditGrant({
            projectId: current.projectId,
            grantId: grant.grantId,
            kind: "created",
            trigger: "update",
            from: previous === undefined ? null : { lifecycle: "revoked", root: previous.canonicalWorkspaceRoot },
            to: stateOf(grant),
          });
        } else if (grant !== undefined && available) {
          const before = grant;
          grant =
            before.lifecycle === "pending"
              ? { ...before, lifecycle: "granted", grantedAt: now, checkedAt: now, evidence: [described.evidence] }
              : { ...before, checkedAt: now, evidence: [described.evidence] };
          saveGrant(tx.db, grant);
          if (before.lifecycle === "pending") {
            auditGrant({
              projectId: current.projectId,
              grantId: grant.grantId,
              kind: "promoted",
              trigger: "update",
              from: stateOf(before),
              to: stateOf(grant),
            });
          }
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
      for (const append of grantEvents) append();
      if (grant === undefined) throw new Error("project has no workspace grant after an update");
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
      if (getLatestGrant(tx.db, current.projectId) === undefined) return grantMissing(current.projectId);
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
      const live = getLiveGrant(tx.db, project.projectId);
      let grant: WorkspaceGrant | undefined = live ?? getLatestGrant(tx.db, project.projectId);
      if (live !== undefined) {
        grant = { ...live, lifecycle: "revoked", checkedAt: now };
        saveGrant(tx.db, grant);
        appendGrantChanged(tx, { now, correlationId: ctx.correlationId }, {
          projectId: project.projectId,
          grantId: live.grantId,
          kind: "revoked",
          trigger: "archive",
          from: stateOf(live),
          to: { lifecycle: "revoked", root: live.canonicalWorkspaceRoot },
        });
      }
      if (grant === undefined) throw new Error("project has no workspace grant after archiving");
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
  // A pending grant is promoted only when the root still resolves to exactly the spelling recorded
  // when the project was created; anything else needs the user to confirm via project.update.
  const expectedRoot = live?.canonicalWorkspaceRoot ?? deps.policy.displayPath(current.workspacePath);
  const observed = observeRoot(deps, {
    projectId: current.projectId,
    workspacePath: current.workspacePath,
    grantedRoot: expectedRoot,
    now,
  });
  const { classification } = observed;
  const available = classification.accessibility === "available";
  const promotesGrant = available && live?.lifecycle === "pending";
  const createsGrant = live === undefined;
  const promotesLifecycle = available && current.lifecycle === "draft";
  const changed =
    classification.accessibility !== current.accessibility || promotesGrant || createsGrant || promotesLifecycle;

  const eventId = changed ? randomUUID() : undefined;
  const { evidence, inspection } = observed.describe(eventId);
  const audit = (change: Parameters<typeof appendGrantChanged>[2]): void => {
    appendGrantChanged(tx, { now, correlationId }, change);
  };

  let grant: WorkspaceGrant;
  if (live === undefined) {
    grant = newGrant({
      projectId: current.projectId,
      root: classification.canonicalRoot !== undefined && available ? classification.canonicalRoot : expectedRoot,
      granted: available,
      now,
      evidence,
    });
    insertGrant(tx.db, grant, now);
  } else if (promotesGrant) {
    grant = {
      ...live,
      canonicalWorkspaceRoot: classification.canonicalRoot ?? live.canonicalWorkspaceRoot,
      lifecycle: "granted",
      grantedAt: now,
      checkedAt: now,
      evidence: [evidence],
    };
    saveGrant(tx.db, grant);
  } else {
    grant = { ...live, checkedAt: now, evidence: [evidence] };
    saveGrant(tx.db, grant);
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
    if (live === undefined) {
      audit({
        projectId: project.projectId,
        grantId: grant.grantId,
        kind: "created",
        trigger: "validate",
        from: null,
        to: stateOf(grant),
      });
    } else if (promotesGrant) {
      audit({
        projectId: project.projectId,
        grantId: grant.grantId,
        kind: "promoted",
        trigger: "validate",
        from: stateOf(live),
        to: stateOf(grant),
      });
    }
    return { data: { project, grant, inspection } };
  }
  // Nothing changed, so no event: the fresh filesystem observation itself is the evidence.
  return { data: { project, grant, inspection }, evidence: [evidence] };
}
