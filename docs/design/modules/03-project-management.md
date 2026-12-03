# MOD-03 — Project Management Technical Design

## 1. Requirement/source mapping

- Primary: FR-015, FR-016, FR-041; P0.
- Cross-module: FR-005 (session/project/task links), FR-020 (artifact project link), MOD-09 permission and MOD-16 recovery.
- MOD requirements: PR-001–PR-008.
- SC: SC-001, SC-006, SC-010, SC-012.
- Source authority: `docs/spec.md`, `docs/modules/03-project-management.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

- `src/server/domain/projects/` — project/workspace identity and grant state.
- `src/server/application/projects/` — create/edit/archive/search and revalidation use cases.
- `src/server/infrastructure/filesystem/` — local path canonicalization and filesystem evidence only.
- `src/server/http/` — named, allow-listed same-origin API operations for project/workspace commands.
- `src/client/features/projects/` — browser presentation and API/event consumption only.
- `src/shared/contracts/` — shared API envelopes and event contracts; MOD-03 retains ownership of its DTO fields.
- MOD-09 is the approval/enforcement owner; MOD-03 supplies canonical scope and resource target.
- The local backend owns filesystem checks, canonicalization, approval enforcement calls and SQLite operations; the browser cannot access the filesystem or database directly.

## 3. Public interfaces

```ts
type ProjectId = string;
type ProjectLifecycle = "draft" | "active" | "archived";
type WorkspaceAccessibility =
  | "available" | "invalid" | "inaccessible"
  | "outside_granted_scope" | "unknown";

type Project = {
  projectId: ProjectId;
  name: string;
  workspacePath: string;
  metadata: Record<string, unknown>;
  lifecycle: ProjectLifecycle;
  accessibility: WorkspaceAccessibility;
  accessibilityCheckedAt: string;
  accessibilityEvidence: EvidenceRef[];
  createdAt: string;
  updatedAt: string;
};

type WorkspaceGrant = {
  projectId: ProjectId;
  grantId: string;
  canonicalWorkspaceRoot: string;
  scope: "project_workspace";
  lifecycle: "pending" | "granted" | "denied" | "revoked" | "expired";
  grantedAt?: string;
  checkedAt: string;
  evidence: EvidenceRef[];
};

type CanonicalPathCheck = {
  projectId: ProjectId;
  requestedPath: string;
  canonicalPath?: string;
  workspaceRoot: string;
  insideWorkspace: boolean;
  symlink: "none" | "resolved" | "blocked" | "unknown";
  accessibility: WorkspaceAccessibility;
  evidence: EvidenceRef[];
};

type CreateProjectInput = {
  name: string;
  workspacePath: string;
  metadata?: Record<string, unknown>;
};

type WorkspaceActionTarget = {
  projectId: ProjectId;
  requestedPath: string;
  action:
    | "read"
    | "write"
    | "create"
    | "destructive"
    | "outside_workspace";
  runId?: string;
};
```

The product does not prescribe a canonicalization library or symlink policy implementation. The local backend defines an evidence-producing canonicalization operation and never trusts a browser-provided path interpretation as canonical.

## 4. State/data/persistence

Project lifecycle is active ⇄ archived; an active project may have a workspace accessibility separate from its lifecycle. Invalid/inaccessible/out-of-scope workspace states do not silently archive or recreate the project.

The workspace guard applies this order before execution:

1. Resolve/display a canonical requested path from verified filesystem evidence.
2. Resolve symlinks along the path and record whether each boundary resolved inside or outside the canonical workspace root.
3. If canonicalization, accessibility or symlink result is unknown, block or hand off for approval; never infer in scope.
4. If the canonical target is inside scope and action is normal read/write, apply the existing grant.
5. If destructive or outside scope, send a MOD-09 approval request with agent, action, target, canonical/supplied scope and run if applicable.
6. Execute only after approval and independently record action success evidence.

No canonicalization library or OS API is required in this design. Symlinks do not silently expand scope: a symlink to an outside target is `outside_granted_scope`; an unresolvable or permission-ambiguous symlink is `unknown` and blocked/approval-required rather than assumed safe.

## 5. Behavior sequence

Named browser API operations include `project.create`, `project.update`, `project.archive`, `project.search` and `workspace.validate`. The browser submits user intent and the requested workspace path; it does not perform path resolution, filesystem probing, permission checks or approval decisions.
Side-effecting API requests use shared `ApiRequest<T>` envelopes and operations return `ApiResult<T>` responses. The backend publishes committed owner `DomainEvent<T>` records to the browser event stream; event transport remains open as specified in `docs/design/contracts.md`.

1. The local backend validates the named API request and canonicalizes the requested path in its filesystem infrastructure.
2. MOD-03 records project, grant/pending state and verified accessibility evidence in the backend-owned SQLite transaction.
3. On later use, MOD-03 rechecks canonical root, symlinks, existence and read/write evidence.
4. For project/resource association, only canonical workspace scope and existing project state are accepted.
5. Before destructive/out-of-scope action, MOD-03 calls MOD-09 authorization/approval enforcement; the backend does not execute the action before required approval, and MOD-03 does not itself approve.
6. MOD-09 decision and action outcome are separate. MOD-03 and MOD-09 persist their records in owner transactions and emit owner-sourced events before publication.
7. The API returns `ApiResult` only for the committed owner outcome. The browser consumes events by `eventId` and reconciles an unknown outcome through the named API using the original `commandId`; a failed or missing response never implies that a filesystem operation succeeded.

## 6. Error/permission/recovery

Stable outcomes include `PROJECT_WORKSPACE_INVALID`, `PROJECT_WORKSPACE_INACCESSIBLE`, `PROJECT_WORKSPACE_UNKNOWN`, `PROJECT_OUTSIDE_SCOPE`, `PROJECT_SYMLINK_BLOCKED`, `PROJECT_DESTRUCTIVE_APPROVAL_REQUIRED`, `PROJECT_ARCHIVE_REQUIRED` and `PROJECT_PATH_CHANGED`.

A deleted/moved workspace is revalidated as invalid/unknown. The project and historical links remain preserved. New runs are blocked while workspace is invalid/inaccessible/out-of-scope.

Archiving does not delete tasks, sessions, runs or artifact metadata. No replacement path or scope expansion occurs implicitly.

## 7. Test cases

- Existing readable directory: project active/available with canonical root evidence.
- Missing root: project may persist but accessibility invalid and run blocked.
- Inaccessible root: inaccessible evidence and no execution.
- Internal symlink resolves inside root: in-scope check requires verified canonical evidence.
- Internal path symlink resolves outside root: outside-granted-scope, approval required.
- Unknown/unresolvable symlink: block or approval-required; never classify available.
- Destructive in-workspace action: MOD-09 approval checkpoint, no execution before decision.
- Denied approval: no workspace mutation and denial audit/evidence separate from action success.
- Restart: recheck workspace and preserve last-known project state until evidence is reconciled.

## 8. P0/P1/P2 boundary

- P0: project identity, workspace path, access evidence, canonical/symlink guard and in-workspace versus approval-required actions.
- P1/P2: multi-machine synchronization, worktree/sandbox isolation and remote/cloud workspace scope are deferred.

## 9. Dependencies

- MOD-09 owns approval persistence and authorization decisions.
- MOD-04/MOD-05/MOD-07/MOD-14 consume projectId and workspace scope; they do not mutate project/workspace state.
- MOD-16 restores persisted project/grant evidence but cannot grant or reclassify workspace success.
