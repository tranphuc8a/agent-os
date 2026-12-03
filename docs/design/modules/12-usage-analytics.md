# MOD-12 — Usage Analytics Technical Design

## 1. Requirement/source mapping

- **MOD-12: P0 usage capture and P1 grouping/budgets.** Source: [module requirements](../../modules/12-usage-analytics.md), FR-049–FR-052.
- P0: capture runtime/provider usage evidence; provenance; source/unit/confidence; reported/estimated/unavailable classification; run attribution; missing and conflicting records.
- P1: grouping/dimensional views (FR-051) and budgets/alerts (FR-052).
- Related success criterion: SC-009.

## 2. Components/files

- `src/server/domain/usage/usage-record.ts` — P0 usage state and classification.
- `src/server/domain/usage/usage-ingestion.ts` — runtime/provider record validation and reconciliation.
- `src/server/application/usage/usage-use-cases.ts` — ingest/query usage for P0 reporting.
- `src/server/infrastructure/runtime-adapters/usage-adapter.ts` — adapter-specific extraction only; no synthesized official measurement.
- `src/server/infrastructure/sqlite/usage-repository.ts` — transactional usage persistence.
- `src/server/http/usage-handlers.ts` — named, allow-listed same-origin capture/report operations.
- `src/client/features/usage-analytics/` — browser API/event consumption and source-labeled presentation only.

MOD-12 owns `UsageRecord` identity and classification. MOD-01 owns runtime identity/capability evidence, MOD-05 owns session context, MOD-07 owns canonical run context, MOD-04 owns task context, and MOD-16 owns persistence/recovery. MOD-12 must not depend on or redefine MOD-07 `Run` DTO fields.

## 3. Public interfaces

```ts
type UsageRecordId = string;
type UsageKind = "tokens" | "cost" | "duration" | "request" | "unknown";
type UsageUnit = string;
type UsageStatus = "observed" | "reported" | "estimated" | "unavailable";

type UsageSource = {
  source: string;
  sourceRecordId?: string;
  observedAt: string;
};

type UsageEntityLinks = {
  runtimeId?: string;
  sessionId?: string;
  taskId?: string;
  projectId?: string;
  runId?: string;
  agentId?: string;
};

type UsageRecord = {
  usageRecordId: UsageRecordId;
  status: "reported" | "estimated" | "unavailable";
  kind: UsageKind;
  unit?: UsageUnit;
  value?: number;
  source: UsageSource;
  confidence?: "high" | "medium" | "low";
  methodology?: string;
  occurredAt: string;
  receivedAt: string;
  links: UsageEntityLinks;
  evidence: EvidenceRef[];
  reconciliation?: "none" | "duplicate" | "conflict";
  correlationId: string;
};
```

Timestamp semantics:

- `source.observedAt` is the provider/runtime-reported observation time.
- `occurredAt` identifies the usage period or usage event time when the provider supplies or the owner context establishes it; it must not be invented from ingestion.
- `receivedAt` is captured by MOD-12 before the SQLite transaction and is the ingestion time that is persisted atomically with the usage record and owner event.

No `recordedAt` field is added after commit. Persistence `confirmed` is returned only after the transaction commits; it does not mean that a post-commit timestamp was written in that transaction.

```ts
type UsageCaptureResult = {
  record: UsageRecord;
};
```

This module owns only MOD-12 DTO fields. `UsageRecord` is the canonical usage record in [shared contracts](../contracts.md). `ApiRequest<T>`, `ApiResult<T>`, `DomainEvent<T>`, `EvidenceRef`, `ErrorEnvelope`, and canonical IDs remain shared.

Named browser API operations include `usage.capture`, `usage.record.get`, `usage.record.list`, `usage.run.report`, and `usage.reconcile`. Capture is a side-effecting operation using `ApiRequest<T>` and returns `ApiResult<UsageCaptureResult>` only. The shared `ApiResult<T>` success form carries `data: UsageCaptureResult` and verified `EvidenceRef[]`; the shared failure form carries `ErrorEnvelope`. `UsageCaptureResult` is capture-specific data only and has no nested success/error discriminator, evidence, or error field. Read operations use `ApiResult<T>` directly. Browser inputs are untrusted and are validated and authorized by `src/server`. The browser receives classification, provenance and evidence, but no unverified numeric usage claim.

## 4. P0 capture data and state rules

1. A runtime/provider observation is ingested only when source identity and observation time are present.
2. Classification:
   - `reported`: runtime/provider supplied the value and source; preserve the provider's record identity and unit.
   - `estimated`: the implementation derived a value from disclosed evidence. `methodology`, source and confidence must be preserved when known; a missing method does not become official.
   - `unavailable`: no valid evidence/value exists. It has no numeric value or unit assumption. It is not zero.
3. `value` is optional. An unavailable record must not contain a zero/default value.
4. Preserve `kind`, unit, source, source observation time, usage occurrence time when evidenced, ingestion `receivedAt`, confidence/classification and available canonical entity links.
5. A runtime/provider record may link to `runId` by verifying the session's canonical `runId` reference or by using the run-owned capture context. It must not fabricate a run, session, task or project.
6. Missing source/unit/type means unavailable. Missing only an optional method on an otherwise provider-reported value still preserves `reported`; it must not be relabeled estimated.
7. An estimate is never presented as an official or reported measurement. UI/P0 report text must label `estimated` and disclose method/source if available.

## 5. P0 behavior sequence

1. MOD-05/MOD-07 context identifies a session and canonical `runId`/task/project/agent context already owned by their modules.
2. At runtime output/end or session/run capture, MOD-01/MOD-05 adapter evidence asks for usage from the runtime/provider or reports no observation.
3. MOD-12 validates source, timestamp, kind/unit and numeric value. No provider data means an unavailable record for the relevant usage kind only; absence of data is not one global zero total.
4. Before starting the transaction, MOD-12 captures `receivedAt` in UTC. MOD-12 then atomically persists the usage record and owner `DomainEvent<T>` with `receivedAt`, the correlation/run/session context and other evidence. It returns persistence `confirmed` only after the commit succeeds. It does not perform a follow-up timestamp update or claim that a post-commit timestamp was included in the commit.
5. Final run reporting queries usage records attributable to the canonical `runId` and its verified session/task links. It includes only actual report/estimate records and explicitly lists unavailable kinds.
6. If two records share a source and sourceRecordId, one is deduplicated. If records conflict across sources, preserve both records and set reconciliation to `conflict`; no implicit winner is selected.

## 6. Reconciliation and recovery

- `reported + reported` of the same source/record ID: keep one deduplicated record.
- Same source but changed value: preserve source record lineage, later timestamp and reconciliation evidence; do not silently overwrite the earlier record.
- Different sources disagree: keep both records, `reconciliation="conflict"`, and explain which source records provided the values.
- No source/evidence: unavailable, not estimated.
- Estimate without method: estimated with methodology omitted/unknown; never official.
- Source later deleted/inaccessible: stored records remain visible with source provenance; mark source/current availability separately, not usage value unavailable unless evidence itself is no longer verifiable.
- Missing usage at run end: unavailable at the current capture time. It may become reported only by a later verified source record; no default zero is inferred.
- Replay by usageRecordId is idempotent. New observations create new records; a correction creates a later record and never rewrites history.
- P1 grouping and budgets do not alter P0 classification or reconciliation.

## 7. Test cases

| Case | Expected result | Requirements / SC |
|---|---|---|
| Runtime returns provider value, source, unit and timestamp | One `reported` record with provenance and existing canonical links | FR-049, SC-009 |
| Runtime returns no usage | `unavailable`; no numeric value or inferred zero | FR-049–FR-050 |
| Implementation estimates tokens | `estimated`; method/source/confidence preserved when known | FR-050 |
| Estimate has no methodology | Estimated with unknown/missing method, never reported/official | FR-050 |
| Record lacks source or unit | Unavailable, not zero or an estimate | FR-049–FR-050 |
| Two values from one source with same sourceRecordId | Deduplicate by stable source record ID | FR-049 |
| Two sources disagree | Preserve both and reconciliation conflict | FR-050 |
| Run report has no usage evidence | Display unavailable usage, while task/artifact/error sections remain independent | FR-049, SC-012 |
| P1 grouping/budgets are not implemented | No grouping/budget capability is presented in MVP | FR-051–FR-052 |

## 8. Priority boundary

P0 MVP includes recording/classifying usage and P0 run attribution/provenance. P1 grouping by time/provider/runtime/model/agent/session/task/project/run and P1 project/run/agent budgets/alerts are excluded from MVP until implemented. No P1 UI state may imply P0 support or official measurement.

## 9. Dependencies

- MOD-01 runtime/provider source and capability.
- MOD-05 session canonical context.
- MOD-07 canonical `RunId` and run lifecycle; no MOD-07 Run DTO dependency.
- MOD-04/MOD-02/MOD-03 for available task/agent/project context.
- MOD-08/MOD-15 for presentation and MOD-16 for persistence/recovery.
- Shared UsageRecord owner and shared lifecycle are in [contracts](../contracts.md).
