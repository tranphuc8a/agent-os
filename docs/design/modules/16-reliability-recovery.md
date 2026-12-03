# MOD-16 — Reliability & Recovery Technical Design

## 1. Requirement/source mapping

- Primary: FR-056, FR-057, FR-058, FR-059, FR-060; P0.
- Cross-module: FR-006/FR-037 (intervention/retry), FR-043/FR-046 (approval persistence/audit), FR-041 (workspace scope), FR-005/FR-034–FR-035 (task/run/session evidence).
- Success criteria: SC-006, SC-011, SC-012.
- MOD requirements: RR-001–RR-009.
- Source authority: `docs/spec.md`, `docs/modules/16-reliability-recovery.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

- `src/server/bootstrap/` — migration, startup and shutdown ordering.
- `src/server/infrastructure/sqlite/` — transaction, migrations and persistence acknowledgment.
- `src/server/application/recovery/` — startup reconciliation and recovery decision use cases.
- `src/server/domain/reliability/` — persistence, connection and recovery projections.
- `src/server/http/` — allow-listed recovery status and reconciliation API operations.
- MOD-16 does not own runtime/session/task/run/approval business state. It records persistence and recovery evidence and asks owner modules to reconcile their state.

## 3. Public interfaces

```ts
type PersistenceState = {
  entityType: string;
  entityId: string;
  state: "pending" | "confirmed" | "failed" | "unknown";
  checkedAt: string;
  evidence: EvidenceRef[];
  correlationId: string;
  error?: ErrorEnvelope;
};

type RecoveryDecision = {
  recoveryId: string;
  entityType: "run" | "node" | "session" | "task" | "approval" | "artifact" | "runtime";
  entityId: string;
  runId?: string;
  nodeId?: string;
  sessionId?: string;
  stepId?: string;
  decision: "safe_to_resume" | "requires_user_decision" | "blocked" | "unknown";
  reason: string;
  evidenceEventIds: string[];
  evidence: EvidenceRef[];
  checkedAt: string;
  correlationId: string;
};

type RecoveryStatus = {
  connection: "connected" | "disconnected" | "syncing" | "out_of_sync" | "unknown";
  persistence: PersistenceState[];
  decisions: RecoveryDecision[];
  lastReconciledAt?: string;
  evidence: EvidenceRef[];
};

type RecoveryReconcileInput = {
  affectedEntities: {
    entityType: string;
    entityId: string;
  }[];
  correlationId: string;
};

type ReconciliationOutcome = {
  status: "reconciled" | "pending" | "failed";
  persistence: PersistenceState[];
  decisions: RecoveryDecision[];
  evidence: EvidenceRef[];
};
```

The exact shared `ApiRequest`, `ApiResult`, `DomainEvent`, `EvidenceRef` and `ErrorEnvelope` forms come from `docs/design/contracts.md`. MOD-16 does not add shared envelope definitions or redefine owner lifecycle states.

The browser reads recovery status and submits reconciliation intent through named local API operations, then consumes owner-sourced event projections. The event transport remains undecided (SSE or another browser-supported option); reconnect, replay/deduplication and reconciliation follow the shared contract. Recovery decisions and process/runtime checks remain local-backend responsibilities.

`PersistenceState.state="confirmed"` is a persistence acknowledgement only. It never means approval success, action success, runtime liveness or task/run completion.

## 4. Startup, migration and shutdown boundary

Startup runs in this order:

1. Reject normal work and prevent new dispatch.
2. Open SQLite in the local backend and run versioned migrations.
3. Validate migration and persisted owner-state/event constraints.
4. Load the last owner-verified state and append-only event journal.
5. Reconcile duplicate/out-of-order events and build recovery projections.
6. Ask each affected owner module to validate its own state/evidence.
7. Publish recovery status and only then permit owners or user actions to dispatch new work.

Migration failure is `RECOVERY_MIGRATION_FAILED` or `RECOVERY_PERSISTENCE_UNKNOWN`; normal dispatch stays blocked until migration/evidence is reconciled. MOD-16 never guesses a migrated entity state or marks an owner terminal.

Shutdown:

1. Reject new API commands.
2. Stop accepting scheduler dispatch.
3. Wait for queued persistence commits already in progress or mark persistence `unknown` with context.
4. Request runtime/session stop through the owner adapter evidence and preserve that separate outcome.
5. Close SQLite only after final committed writes; a crash remains recoverable from committed state/events.

## 5. Transactional persistence and publication

An owner entity state change and all related append-only event/audit records owned by that same transaction are committed together in SQLite. MOD-16 may own storage acknowledgement rows, but it does not own the business transition.

Rules:

- `confirmed` is set only after successful commit and storage acknowledgement.
- UI publication occurs after commit.
- A crash after commit but before publication is reconciled from persisted state/events.
- Storage write failure is `PERSISTENCE_FAILED`; an unobservable result is `PERSISTENCE_UNKNOWN`.
- No UI optimistic state may be represented as persisted confirmed state. UI-007 rollback or error display is required.
- Approval decision persistence and action success use independent evidence; MOD-16 never treats a confirmed approval as action success.
- Task completion requires MOD-04 acceptance evidence; run completion requires MOD-07 and required MOD-04 evidence; session completion/lifecycle remains MOD-05-owned.

Command replay uses `ApiRequest.commandId` as an idempotency key. A replay returns the committed result/evidence or a persistence-appropriate unknown result; it does not execute a side effect twice.

## 6. Event deduplication and reconciliation

Events use the shared `DomainEvent<T>` fields. Event identity is `eventId`; it is append-only and owner-sourced.

- The event projection deduplicates exact `eventId` values.
- Sequence or owner timestamp is metadata, never a reason to silently roll back a newer verified state.
- Out-of-order events remain persisted and are reconciled into the latest owner-verified projection.
- Duplicate events perform no second side effect or audit record.
- If latest-owner/evidence ordering cannot be established, the projected state is `out_of_sync` or `unknown` and reconciliation waits for owner evidence or user decision.
- Corrections/retractions create later events; they do not rewrite/delete the original event.
- Event payload text is not state evidence. Only the owner with required lifecycle/evidence may change its entity state.

Runtime and realtime connection are independent:

- `disconnected` means the realtime UI/projection connection is lost, not that a session/runtime stopped.
- `connected` means transport delivery, not synchronization completion.
- `syncing` means reconciliation is in progress.
- `out_of_sync` or `unknown` remains until owner state/evidence is reconciled.

These values are recovery projections, not MOD-05 session lifecycle states. MOD-16 must never project `disconnected` or `unknown` into MOD-05 lifecycle.

## 7. Safe-resume policy

A step may receive `safe_to_resume` only if evidence in the persisted owner state and MOD-16 reconciliation identifies all of the following:

1. The step is preidentified in persisted run/recovery policy as safe; this design does not infer safety from absence of errors or terminal text.
2. The step is idempotent or has verified evidence that no side effect is incomplete/duplicate.
3. Required runtime/session capability evidence is verified.
4. Required task/acceptance prerequisites, run policy and MOD-09 approval binding remain valid.
5. The exact action has not changed target/scope/run and no grant has been revoked.

By default, interruption does not preidentify safety. A step with possible side effect, incomplete external action, pending approval, revoked/changed scope or ambiguous event ordering is `requires_user_decision` or `blocked`. MOD-16 does not auto-retry destructive actions or actions with approval pending/unknown.

Auto-resume may dispatch only the preidentified step. It must not expand to dependent steps or retry beyond the run's confirmed policy. Any retry creates a new linked attempt in MOD-07 and retains prior attempt history. If evidence is insufficient, MOD-16 creates `RecoveryDecision` with `unknown` or `requires_user_decision` and asks the user instead of claiming completion.

## 8. Interruption and error classification

MOD-16 distinguishes app restart, runtime death and realtime disconnect:

- **App restart:** validate migrations and read committed owner state; unknown process progress remains interrupted/user-action-required until owner/evidence reconciles.
- **Runtime death:** report runtime error plus last owner-verified runtime/session evidence; do not infer app, session or process stop from app lifecycle.
- **Realtime disconnect:** preserve last-known owner state and timestamp, expose `disconnected` and reconcile events after reconnect.

Error class is evidence-backed:

- `retryable`: owner/runtime/storage evidence identifies a bounded retry-safe condition.
- `user_action_required`: permissions, scope, approval, configuration or unknown progress require a user decision.
- `terminal`: the owner module has verified evidence that the run/attempt cannot continue.

The concrete timeout and retry mechanics are not specified here. Retry limits and concurrency are explicit per-run inputs confirmed by the user before dispatch. MOD-16 has no fixed default and never expands or reuses an unrelated application's limit.

## 9. Behavior sequences

### Startup recovery

1. Run migrations and persistence validation.
2. Load last-known state and events.
3. Deduplicate event IDs and reconcile owner state.
4. Re-probe runtime/capability state through MOD-01 and runtime/session evidence through MOD-05 before ready claims.
5. Revalidate task acceptance and run evidence through MOD-04/MOD-07.
6. Revalidate approval and scope only through MOD-09/MOD-03.
7. Produce persistence states and recovery decisions for affected entities.
8. For `safe_to_resume`, dispatch only the identified step with confirmed run policy. For all other decisions, leave the owner state owner-defined and require user action.

### Realtime reconnect

1. Mark projection `disconnected`; retain last owner-verified state and timestamp.
2. Reconnect and mark `syncing`, not completed or connected-and-reconciled.
3. Dedupe/reconcile events and publish only after persisted reconciliation where required.
4. Mark `out_of_sync`/`unknown` if owner/evidence cannot establish current state.
5. Never mutate task/run/session completion because a connection returned.

### Storage acknowledgement failure

1. Return `PERSISTENCE_FAILED` or `PERSISTENCE_UNKNOWN` with context and correlation.
2. Keep UI optimistic state out of persisted state.
3. Block approval/action/run dispatch that depends on the unconfirmed result.
4. Preserve last-known owner state and present a recovery/next-action path; do not convert unknown into success.

### Duplicate or late event

1. Exact event ID duplicate is ignored for state/action effects.
2. A late event is reconciled against owner evidence and current sequence/metadata.
3. If it is newer, apply through the owner without mutating or deleting the prior event.
4. If ordering is unverifiable, mark out of sync/unknown and do not roll back newer state.

## 10. Error and recovery outcomes

Stable outcomes include `RECOVERY_MIGRATION_FAILED`, `RECOVERY_PERSISTENCE_UNKNOWN`, `RECOVERY_STATE_UNVERIFIED`, `RECOVERY_SAFE_RESUME`, `RECOVERY_USER_ACTION_REQUIRED`, `RECOVERY_BLOCKED`, `PERSISTENCE_PENDING`, `PERSISTENCE_CONFIRMED`, `PERSISTENCE_FAILED`, `PERSISTENCE_UNKNOWN`, `REALTIME_DISCONNECTED`, `REALTIME_SYNCING`, `REALTIME_OUT_OF_SYNC`, `EVENT_DUPLICATE`, `EVENT_OUT_OF_ORDER`, `RUN_INTERRUPTED_UNKNOWN`, `RUNTIME_DEAD`, `OUTPUT_PAGE_AVAILABLE` and `OUTPUT_TRUNCATED_VIEW`.

Storage, runtime, tool and connection errors use `ErrorEnvelope` with source, entity/context and correlation ID. A source-specific error is not converted into generic success or retryable without evidence.

## 11. Test cases

- Migration and startup: committed configuration/task/run/approval/events load; migration failure blocks dispatch.
- Crash after commit before publication: state/event replay yields the same owner state and no duplicate publication/action.
- Crash after approval write but before action: approval persists as decision only; action remains not-started until independent evidence and safe resume/revalidation.
- Storage write fails: UI rolls back/error; persistence is failed/unknown and no success.
- Realtime disconnect during running run: run remains last-known owner state with `disconnected`; no completion.
- Reconnect duplicate event: no duplicate action/audit/history; eventId deduplicated.
- Out-of-order event: newer state remains newer; late event reconciles or marks out of sync if unverifiable.
- Restart run with no owner evidence: run/node unknown/requires user decision; never completed.
- Step with verified idempotency/capability/prerequisites/approval: `safe_to_resume` and only that step dispatches.
- Step with possible side effect or missing evidence: requires user decision.
- Destructive action or pending approval: never auto-resume.
- Retry: only confirmed per-run limit permits a linked new attempt; prior attempt remains.
- Large history/output: one bounded page loads and UI announces remaining content.
- Missing acceptance criterion: restart/reconnect/retry never completes task/run.
- App restart versus runtime death versus realtime disconnect: three distinct recovery projections/evidence.

## 12. P0/P1/P2 boundary

- P0: migration/startup, transactional persistence acknowledgement, event deduplication/reconciliation, last-known state, output/history bounds, safe-resume classification, interruption distinctions and user decision boundaries.
- P1: advanced recovery search, distributed sync and richer replay tooling are deferred. P1 source grouping does not redefine recovery.
- P2: multi-device/cloud synchronization and remote recovery are excluded.

## 13. Dependencies

- MOD-01 supplies runtime/capability evidence; MOD-05 supplies session lifecycle/stop evidence.
- MOD-04 supplies task/acceptance evidence; MOD-07 supplies run/node/attempt and confirmed retry/concurrency policy.
- MOD-09 supplies approval/audit evidence and scope binding; MOD-03 supplies workspace/scope evidence; MOD-14 supplies artifact/source evidence.
- MOD-08 consumes owner-sourced projections and events; MOD-15 presents recovery status.
- MOD-16 persists/reconciles but never mutates owner terminal state or creates approval/action success.
