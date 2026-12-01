# MOD-08 — Observability Technical Design

## 1. Requirement/source mapping

- **MOD-08; P0 for timeline, realtime state and context navigation.** Source: [module requirements](../../modules/08-observability.md), FR-034–FR-036, FR-039, FR-060.
- P1: search/filter/review stored history (FR-040); it is not an MVP acceptance condition.
- Related success criteria: SC-002, SC-003, SC-004, SC-011.

## 2. Components/files

- `src/main/domain/observability/event-projector.ts` — builds read projections from owner events without mutating business state.
- `src/main/domain/observability/timeline-query.ts` — bounded, paginated timeline queries.
- `src/main/domain/observability/subscription-service.ts` — allow-listed event subscriptions, cursors and backpressure.
- `src/main/ipc/observability-handlers.ts` — validated renderer queries and subscriptions through preload.
- Renderer features under `src/renderer/features/run-timeline/` consume projections and show source, timestamp, partial-load, and connection state.

## 3. Public interfaces

MOD-08 owns projection/query shapes, not source entity state. It consumes the shared `DomainEvent<T>`, `EvidenceRef`, `IpcRequest<T>`, `IpcResult<T>`, and `ErrorEnvelope` from [contracts](../contracts.md).

| Contract | Fields / behavior |
|---|---|
| `TimelineQuery` | Required project/run context or an explicit entity filter, optional cursor/time range, and bounded page-size input validated against an implementation-plan limit. |
| `TimelinePage` | Ordered `TimelineEntry[]`, `nextCursor?`, `hasMore`, and `completeness` (`complete`, `partial`, `out_of_sync`, `unknown`) with source evidence. |
| `TimelineEntry` | Stable entry/event ID, owner entity reference, event type, source, occurred/received timestamps, correlation ID, sequence when supplied, redacted display payload and evidence links. |
| `EntityStateProjection` | Entity type/ID, owner-provided state, owner timestamp/sequence, source event ID, evidence, and a separate synchronization indicator (`synced`, `disconnected`, `out_of_sync`, `unknown`). This projection never becomes a second state owner. |
| `ProjectionUpdate` | Stable event ID/cursor, entity reference, owner state delta, source/time/sequence, correlation ID, and synchronization status for a typed subscription. |

The preload exposes named methods such as `getTimeline(query)` and `subscribeRun(runId, listener)` / unsubscribe handles; it does not expose a generic channel or raw `ipcRenderer`. Concrete schema library, batch sizes, and page limits remain implementation-plan decisions.

## 4. State/data/persistence

- MOD-08 stores or derives projections from persisted owner events; MOD-04/05/07/09/14 remain authoritative for task, session, run, approval, and artifact state.
- Each projection records `entityType`, `entityId`, stable `eventId`, source, timestamp, correlation, and sequence when the owner supplies one.
- Deduplicate by `eventId`. Within one entity, use owner sequence/state evidence to avoid applying an older transition after a newer one. Across entities, timestamp is presentation order only and does not imply causality.
- If an event has no reliable ordering evidence, preserve it in history and mark the projection `out_of_sync` or `unknown`; do not manufacture a current state.
- Timeline and output queries are paginated/bounded. `hasMore` and completeness labels disclose omitted data; output is not silently treated as a complete history.
- Subscriptions use a stable cursor/identity so reconnect can replay persisted events without duplicating timeline rows.

## 5. Behavior sequence

1. Owner modules commit state and event records together, then publish the shared `DomainEvent<T>` after commit.
2. MOD-08 validates event shape and source owner, deduplicates by `eventId`, and updates only the corresponding projection.
3. A renderer requests a `TimelinePage` through the named preload API; main applies authorization, pagination and redaction before returning `IpcResult<TimelinePage>`.
4. The renderer subscribes by run/entity ID; preload returns typed updates and an unsubscribe handle, not a generic IPC channel.
5. On disconnect, retain the last owner-verified projection and set synchronization status separately. Do not rewrite the underlying owner state to `completed`, `failed`, or `cancelled`.
6. On reconnect, request a cursor-based replay/reconciliation from MOD-16, deduplicate, apply owner ordering evidence, then mark synchronized only when reconciliation is confirmed.

## 6. Error/permission/recovery

- Missing owner evidence yields `unknown`; the projection layer does not infer a state from terminal output, message content, missing errors, or UI state.
- Duplicate events are ignored by stable identity. Out-of-order events are persisted/visible where appropriate but cannot roll back a newer verified owner state.
- If a cursor is expired, a page is truncated, or ordering cannot be reconciled, return partial/out-of-sync status and an actionable refresh/recovery path.
- Subscription loss is `disconnected`; a reconnect attempt is `syncing`/`out_of_sync`; `synced` requires reconciliation evidence. Disconnected is not a business lifecycle state.
- Enforce project/workspace authorization before exposing sensitive event payloads, artifact links, or approval details. Redact secrets and preserve `ErrorEnvelope` source/correlation information.
- Backpressure may batch/coalesce only owner-safe projection updates; it must not drop approval, error, terminal, or completion evidence without explicit partial-history signaling.
- MOD-16 owns replay/persistence recovery decisions. MOD-08 never resumes work or changes an entity's state.

## 7. Test cases

| Case | Expected result | Requirements / SC |
|---|---|---|
| Owner publishes a valid state event | Projection identifies owner, source, entity, timestamp, event ID and evidence | FR-034–FR-036 |
| Terminal output/message says “completed” without owner evidence | No projected business completion | FR-034–FR-035, SC-002 |
| Duplicate `eventId` is replayed | No duplicate timeline item or state side effect | FR-036, FR-060, SC-011 |
| Older event arrives after a newer owner sequence | Keep newer projection; retain ordering warning/history as appropriate | FR-034, FR-060 |
| Connection drops while run is active | Preserve last verified owner state and separately show disconnected/time | FR-060, SC-011 |
| Reconnect replays events | Deduplicate and mark synced only after reconciliation evidence | FR-060, SC-011 |
| Timeline exceeds current page or payload is truncated | Return cursor, `hasMore`, and partial/completeness status | FR-036, FR-057 |
| Renderer unsubscribes or loses its window | Remove listener; no privileged or unbounded stream remains | UI-002, FR-060 |

## 8. Priority boundary

P0 is event-sourced state presentation, run timeline, context navigation, realtime updates, reconnect/replay, and explicit partial/unknown state. Search/filter/history review for FR-040 remains P1 and must not be claimed as MVP behavior.

## 9. Dependencies

- Consumes events and state from MOD-04–MOD-07, MOD-09, MOD-14, and MOD-16.
- Publishes read-only projections for MOD-15; it does not own entity lifecycles or perform orchestration.
- Shared events, identifiers, evidence, IPC/error envelopes and state invariants are in [contracts](../contracts.md); source scope is in the [MOD-08 requirement](../../modules/08-observability.md).
