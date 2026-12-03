# MOD-13 — Memory & Context Technical Design

## 1. Requirement/source mapping

- **MOD-13; P1.** Source: [module requirements](../../modules/13-memory-context.md), FR-054–FR-055.
- P1 only: scoped memory, source provenance, recency/conflict, context selection, omitted-source reasons and budget/limit configuration.
- Not an MVP acceptance boundary. No memory or context source may be activated or described as available unless this future module is implemented and permission evidence exists.

## 2. Components/files

Future implementation locations:

- `src/server/domain/memory/memory-record.ts` — future memory source/scope lifecycle.
- `src/server/domain/memory/context-selection.ts` — future source candidate and selection records.
- `src/server/application/memory/context-use-cases.ts` — future selection and inspection commands.
- `src/server/infrastructure/memory/` — future storage/retrieval implementation.
- `src/server/http/memory-handlers.ts` — future named, allow-listed same-origin API operations.
- `src/client/features/memory-context/` — future browser presentation and API/event consumption only.

MOD-13 owns future memory/context-source selection records. It does not own task, agent, run or session state. MOD-02 owns agent configuration/snapshots, MOD-04 task scope, MOD-06 handoff content, MOD-07 run identity/control, MOD-09 permission, MOD-16 persistence and MOD-08 presentation.

## 3. Public interfaces

```ts
type MemoryRecordId = string;
type ContextSelectionId = string;
type MemoryScope =
  | "global"
  | "project"
  | "agent"
  | "workflow"
  | "task"
  | "session";

type MemoryRecord = {
  memoryRecordId: MemoryRecordId;
  scope: MemoryScope;
  scopeId?: string;
  source: string;
  originEntityType?: string;
  originEntityId?: string;
  recordedAt: string;
  observedAt?: string;
  lifecycle: "available" | "stale" | "conflicting"
    | "restricted" | "deleted" | "unknown";
  evidence: EvidenceRef[];
  correlationId: string;
};

type ContextSelection = {
  contextSelectionId: ContextSelectionId;
  taskId: string;
  runId?: string;
  sessionId?: string;
  selected: {
    memoryRecordId: MemoryRecordId;
    reason: string;
  }[];
  rejected: {
    memoryRecordId: MemoryRecordId;
    reason: "out_of_scope" | "restricted" | "stale"
      | "conflicting" | "budget" | "missing_permission" | "unknown";
  }[];
  limitEvidence?: EvidenceRef[];
  budgetConfigured: boolean;
  contextLimit?: number;
  selectedAt: string;
  evidence: EvidenceRef[];
  correlationId: string;
};
```

These are future module-owned fields. They reuse shared `ApiRequest<T>`, `ApiResult<T>`, `DomainEvent<T>`, evidence, error and canonical-ID contracts and do not redefine MOD-07 `Run`, MOD-04 `Task`, MOD-05 `Session`, or MOD-02 `AgentSnapshot` DTO fields.

Named browser API operations include `memory.record.get`, `memory.record.list`, `memory.select`, and `context.selection.get`. Selection is a future side-effecting or derived operation using `ApiRequest<T>` where it commits a selection, and reads use `ApiResult<T>`. Browser inputs are untrusted and are validated and permission-checked by `src/server`.

## 4. State/data/persistence

- Memory lifecycle: `available`, `stale`, `conflicting`, `restricted`, `deleted`, `unknown`.
- Every memory record has source, origin/entity context when known, timestamp/recency and scope. A record with no source/origin may remain unknown/unavailable evidence, not a fact.
- Context selection is a P1 derived record. It references canonical task/run/session IDs and records selected/rejected sources, reasons and limit evidence.
- Context selection never mutates the memory record or a run snapshot. A future context snapshot may record what was presented to a run, but changes to memory later do not alter that snapshot.
- Context limit/budget is evidence from explicit configuration. If no budget/limit configuration exists, selection must request configuration or use only confirmed task context; it must not invent a fixed budget.

## 5. Future behavior sequence

1. When a task/run exists and P1 is implemented, MOD-13 lists candidate memory records within the explicit scope and permission evidence.
2. It evaluates source origin, scope, recency and `MOD-09` permission; restricted/revoked records are rejected.
3. It applies only a configured context limit/budget. It records omitted sources and reasons. No omission reason is inferred from hidden implementation detail.
4. It emits a source-labeled context selection containing canonical task/run/session references and selected/rejected provenance.
5. The agent receives the selected context or confirmed task context; it does not receive unrestricted project history or an unverified memory source.
6. Conflicting/stale sources remain separately identified. The system presents conflict/recency; it does not silently choose a winner.
7. If no suitable source exists, the UI reports missing context or the agent receives only verified task context.

## 6. Error/permission/recovery

- Restricted/revoked source: reject and label restricted; never bypass permission.
- Conflicting memory: preserve both, state conflicting and recency; no hidden merge or inferred fact.
- Stale source: label stale/old; use only if the user has explicitly confirmed it or future policy proves eligibility.
- Limit exceeded: omit sources under configured policy or stop selection and report omitted sources; never claim complete context.
- Persistence failure: selection/memory remains unknown/unsaved; no memory source is claimed saved or selected by UI-only state.
- Recovery: never add newly changed memory to an in-flight run. A later run may use updated selection after owner verification and explicit scope/policy evidence.

## 7. Test cases

| Case | Expected result | Requirements |
|---|---|---|
| P1 is not implemented | Memory/context management is absent or unavailable, never MVP | FR-054–FR-055 |
| Scoped memory has source/timestamp | It can be selected only within matching scope and permission | FR-054 |
| Task context limit is configured | Selection honors limit and reports omitted sources/reasons | FR-055 |
| No limit/budget configuration exists | Request configuration or use confirmed task context; no invented limit | FR-055 |
| Source permission is revoked | Reject/source restricted; no selection/bypass | FR-054 |
| Two records conflict | Preserve both with provenance/conflict/recency, no merged fact | FR-054 |
| No suitable source exists | UI reports missing source or returns only verified task context | FR-055 |
| Memory changes during a run | In-flight run snapshot/selection remains unchanged | FR-054–FR-055 |
| Persistence fails | Selection unknown/unsaved, no successful memory claim | FR-056–FR-059 |

## 8. Priority boundary

MOD-13 is P1 only and deferred. Memory scope, context selection, source conflict/recency and context/budget policy are not in MVP acceptance.

## 9. Dependencies

- MOD-02 for agent context, MOD-04 for task scope, MOD-06 for handoff context and MOD-07 for canonical run/session context.
- MOD-09 for source/agent scope permission.
- MOD-08/MOD-15 for source-labeled presentation and MOD-16 for persistence/recovery.
