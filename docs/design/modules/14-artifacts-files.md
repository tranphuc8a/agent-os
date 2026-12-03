# MOD-14 — Artifacts & Files Technical Design

## 1. Requirement/source mapping

- **MOD-14; P0 for stable artifact linkage and file-state boundary.** Source: [artifact requirements](../../modules/14-artifacts-files.md), FR-020, FR-041–FR-044, FR-036, and FR-056–FR-060.
- P1: version/checksum/preview/diff (FR-021) and agent-change isolation (FR-022); neither is MVP acceptance.
- Related success criterion: SC-012. The final report may cite an artifact only when MOD-14 has task/run lineage.
- Source authority: `docs/spec.md`, `docs/modules/14-artifacts-files.md`, the approved technical design, and `docs/design/contracts.md`.

## 2. Components/files

- `src/server/domain/artifacts/artifact-record.ts` — stable artifact identity, lineage, origin and lifecycle.
- `src/server/domain/artifacts/artifact-provenance.ts` — actor/tool/action evidence construction and immutable provenance records.
- `src/server/domain/artifacts/artifact-state.ts` — availability/conflict projection and transition validation.
- `src/server/application/artifacts/artifact-service.ts` — register/reference/query/open/recheck use cases.
- `src/server/infrastructure/filesystem/artifact-filesystem.ts` — scoped path validation, availability probes and no-overwrite/conflict checks. It consumes canonical scope evidence from MOD-03.
- `src/server/http/artifact-routes.ts` — named, allow-listed API operations; no generic API or shell/file capability reaches the browser.
- `src/client/features/artifacts/` — metadata, provenance, availability/conflict, approval handoff and link views only.

MOD-14 owns artifact lineage and file-state projections. MOD-03 owns workspace/scope and canonical-path evidence. MOD-04/05/07 own task/session/run references and completion semantics. MOD-09 owns approval decisions. MOD-16 owns persistence/recovery mechanics.

## 3. Public interfaces

MOD-14 consumes shared `DomainEvent<T>`, `ApiRequest<T>`, `ApiResult<T>`, `EvidenceRef`, and `ErrorEnvelope`; it does not redefine them.

```ts
type ArtifactId = string;

type ArtifactOrigin = {
  actorId: string;
  actorType: "agent" | "runtime" | "user" | "tool";
  action: string;
  toolId?: string;
  occurredAt: string;
  runId?: string;
  nodeId?: string;
  attemptId?: string;
  sessionId?: string;
  taskId?: string;
  correlationId: string;
  evidence: EvidenceRef[];
};

type ArtifactRecord = {
  artifactId: ArtifactId;
  projectId: string;
  taskId?: string;
  sessionId?: string;
  runId?: string;
  name: string;
  pathHint?: string;
  contentOrigin?: "file" | "captured-output";
  origin: ArtifactOrigin;
  lifecycle: "created" | "available" | "missing" | "conflicted" | "archived";
  availability:
    | "available"
    | "missing"
    | "moved"
    | "inaccessible"
    | "conflict"
    | "unknown";
  externalChange:
    | "none"
    | "changed_concurrently"
    | "unknown";
  approvalState?: "pending" | "approved" | "denied" | "none";
  persistedAt?: string;
  updatedAt: string;
  evidence: EvidenceRef[];
};

type RegisterArtifactInput = {
  projectId: string;
  taskId?: string;
  sessionId?: string;
  runId?: string;
  name: string;
  pathHint?: string;
  contentOrigin: "file" | "captured-output";
  origin: Omit<ArtifactOrigin, "evidence">;
};

type ArtifactQuery = {
  projectId?: string;
  taskId?: string;
  sessionId?: string;
  runId?: string;
  cursor?: string;
  pageSize: number;
};

type ArtifactPage = {
  artifacts: ArtifactRecord[];
  nextCursor?: string;
  completeness: "complete" | "partial" | "out_of_sync" | "unknown";
};

type ArtifactActionInput = {
  artifactId: ArtifactId;
  action: "open" | "reveal" | "recheck" | "delete";
  runId?: string;
  taskId?: string;
  sessionId?: string;
};

type ArtifactActionOutcome = {
  artifactId: ArtifactId;
  action: ArtifactActionInput["action"];
  outcome: "completed" | "pending_approval" | "denied" | "blocked" | "unknown";
  artifact?: ArtifactRecord;
  approvalId?: string;
  evidence: EvidenceRef[];
};
```

The browser uses named, allow-listed same-origin API operations such as `GET /api/artifacts`, `GET /api/artifacts/{artifactId}`, `POST /api/artifacts/{artifactId}/recheck`, and `POST /api/artifacts/{artifactId}/actions`. Side-effecting JSON requests use `ApiRequest<T>` and all results use `ApiResult<T>`. If live artifact projections are needed, the browser consumes owner-sourced events through the shared event-stream contract; no event transport is selected here. The local backend alone performs path validation, file probes and open/reveal actions. The browser receives metadata and evidence only, with no direct filesystem, process, database, or shell capability.

## 4. State/data/persistence

- `artifactId` is stable from first verified registration. It is never reused or changed by file rename.
- `projectId` is required. At least one of `taskId`, `sessionId`, or `runId` must exist when that provenance context exists; if no context exists, the record must say context unavailable rather than invent a link.
- The owner module commits registration metadata and its append-only origin event in the same transaction. `persistedAt` and evidence remain separate from file availability.
- Shared lifecycle is `created → available/missing/conflicted` with `available/missing/conflicted → archived`; terminal `archived` is not reused. Availability and external-change fields are projections, not alternate lifecycle owners.
- Availability has the separate values `available`, `missing`, `moved`, `inaccessible`, `conflict`, and `unknown`. `unknown` is not `missing`.
- `approvalState` is projection data. It must mirror MOD-09 state only; it never proves that an action succeeded.
- P1 checksum, version, preview and diff are not fields or capabilities in the MVP record. Their eventual evidence must be owner-verified and must not be inferred from file metadata.

## 5. Behavior sequence

1. MOD-14 receives a registration/reference request from an agent/tool action after the entity owner records or identifies the producing context.
2. The local backend validates project/workspace, stable context references and origin actor/action. MOD-04/MOD-05/MOD-07 supply only canonical references; MOD-14 does not infer them from filenames or output text.
3. MOD-14 writes the artifact record and origin event; then it rechecks availability through local-backend-only filesystem evidence.
4. MOD-03 validates canonical scope. In-workspace read/open or normal reference may proceed only under the verified grant.
5. MOD-14 returns `ApiResult<ArtifactRecord>` with provenance, availability and conflict evidence through the local API.
6. On later query/recheck, the local backend re-probes the file and reconciles external change. UI shows the current projection and a last-verified timestamp.
7. A destructive action or outside-scope action is handed to MOD-09 with exact artifact/action/target/scope/run binding. While pending, the action outcome is `pending_approval`; no file mutation occurs.
8. MOD-16 restores persisted artifact metadata and provenance on startup, but rechecks availability and scope before claiming `available`.

## 6. Availability, conflict and permission rules

- `created`/metadata persistence does not prove file availability. Availability becomes `available` only from scoped filesystem evidence.
- `missing` means verified absence or move evidence. `moved` keeps old and discovered path evidence separate. `inaccessible` means verified access denial or ambiguity, not missing.
- `unknown` means the availability probe could not establish state. It must not be converted to available, missing or conflict.
- External changes detected after the artifact was registered do not silently overwrite or merge. `changed_concurrently` and `conflict` require visible evidence and a later user/owner decision.
- Metadata may remain readable when content is missing/inaccessible. The UI must not expose a path or opening action for an unknown/out-of-scope/inaccessible target.
- In-workspace non-destructive read/open/create actions remain under the MOD-03 grant. Delete, overwrite and outside-workspace access require approval under MOD-09.
- Permission revocation invalidates future open/action. Cached metadata is preserved, but it is not reclassified as accessible.
- P1 isolation, diff and version behavior must not be displayed as implemented or used to resolve conflict silently.

## 7. Error, recovery and test cases

Stable outcomes include `ARTIFACT_PERSISTENCE_FAILED`, `ARTIFACT_PERSISTENCE_UNKNOWN`, `ARTIFACT_CONTEXT_INVALID`, `ARTIFACT_NOT_FOUND`, `ARTIFACT_MOVED`, `ARTIFACT_INACCESSIBLE`, `ARTIFACT_CONFLICT`, `ARTIFACT_APPROVAL_REQUIRED`, `ARTIFACT_APPROVAL_PENDING`, `ARTIFACT_APPROVAL_DENIED`, and `ARTIFACT_LINK_BROKEN`.

On persistence failure, registration has no `persistedAt` and is not called saved/created by evidence. An unobserved file action remains `unknown`, not succeeded. On recovery:

- Persisted metadata/origin and provenance remain available.
- File availability is re-probed; stale `available` metadata is not silently reused.
- External concurrent change remains conflict/changed-concurrently until evidence and, if required, user decision reconcile it.
- No metadata, timeline or output text alone is file success.

| Case | Expected result | Requirements / SC |
|---|---|---|
| Agent creates a file in a valid project/task/run | Stable artifact ID, project/context lineage and origin evidence are committed | FR-020, SC-012 |
| File is deleted after registration | Record remains with provenance; availability becomes missing and UI offers no open | FR-020 |
| File path moves | Moved state preserves old and discovered evidence; it never silently updates to available | FR-020 |
| External process changes file concurrently | Show changed-concurrently/conflict; do not overwrite | FR-020 |
| Two agent writes conflict | Preserve both origin/conflict evidence and require owner/user reconciliation | FR-020, FR-022 P1 |
| Delete/overwrite or outside-workspace action | MOD-09 pending approval blocks action; approval denial/expiry remains blocked | FR-041–FR-044 |
| Permission revoke or unknown scope | Inaccessible/unknown, no open or mutation | FR-041–FR-042 |
| Persistence commit fails | Record/action remains unsaved/unknown; no success is reported | FR-056 |
| P1 version/preview/diff is not implemented | UI neither offers nor claims capability | FR-021 |
| P1 isolation is not implemented | Conflict remains visible; no isolation success claim | FR-022 |

## 8. Test cases

- Unit test registration requires project and at least valid context when supplied.
- Unit test origin cannot mutate after registration except by an explicit correction event.
- Unit test availability conflicts with stale metadata and requires re-probe evidence.
- Unit test symlink resolving outside workspace produces approval/unknown, never in-workspace success.
- Integration test register/query/recheck uses only named local API operations and preserves provenance.
- Integration test delete or outside action stops at persisted MOD-09 approval.
- Integration test concurrent/external write produces conflict and no silent overwrite.
- End-to-end test final report links artifact to project/task/run and no task/run completion is inferred from file creation.
- Recovery test restart preserves artifact lineage, rechecks file state and never promotes stale availability to success.

## 9. Priority boundary

- P0: stable ID, project/task/session/run lineage, origin evidence, availability/conflict/missing states, workspace guard, approval handoff and recovery recheck.
- P1: checksum/version history, preview, diff and agent change isolation. These are not MVP controls or acceptance states.
- P2: remote/virtual artifacts and multi-user storage policies are excluded.

## 10. Dependencies

- MOD-03 supplies project/workspace canonical scope and grant evidence.
- MOD-04/MOD-05/MOD-07 supply task/session/run lineage and state owners.
- MOD-08 may show artifact lineage in timeline projections.
- MOD-09 owns approval binding and audit; MOD-14 never authorizes file action itself.
- MOD-16 owns transaction/restart rehydration but not artifact availability or provenance.
- Shared identity, evidence, API, event and error definitions live in [contracts](../contracts.md).
