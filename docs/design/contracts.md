# Agent OS Shared Contracts

This document owns shared names. Module documents must refer to these types and must not define competing envelopes. Module-owned DTO fields are defined once in the owning module design.

## Identity and timestamp rules

- Entity IDs are UUID strings.
- Correlation IDs are UUID strings.
- Command IDs are UUID strings; a command ID makes a side-effecting command idempotent for command replay.
- Timestamps exchanged across contracts use UTC ISO-8601 strings.
- `runId`, `nodeId`, `RuntimeId`, and other branded type names may be introduced by module contracts, but their runtime representation remains a string entity ID.

## Domain envelope and evidence

```ts
type DomainEvent<T> = {
  eventId: string;
  entityType: string;
  entityId: string;
  eventType: string;
  occurredAt: string;
  source: string;
  correlationId: string;
  sequence?: number;
  payload: T;
};
```

```ts
type IpcRequest<T> = { commandId: string; correlationId: string; payload: T };

type IpcResult<T> =
  | { ok: true; data: T; evidence: EvidenceRef[] }
  | { ok: false; error: ErrorEnvelope };

type EvidenceRef = {
  source: string;
  occurredAt: string;
  eventId?: string;
  status: "verified" | "pending" | "unknown";
};

type ErrorEnvelope = {
  code: string;
  message: string;
  source: string;
  entityId?: string;
  retryable: boolean;
  correlationId: string;
};
```

`IpcResult<T>` is the result envelope for typed preload/main use cases. Evidence does not establish success unless the status is `verified` and the evidence has the required owner semantics.

## Shared runtime contract

```ts
interface RuntimeAdapter {
  discover(): Promise<RuntimeDescriptor[]>;
  probe(runtimeId: RuntimeId): Promise<RuntimeProbe>;
  getCapabilities(runtimeId: RuntimeId): Promise<CapabilityReport>;
  startSession(input: StartSessionInput): Promise<RuntimeSessionHandle>;
  streamOutput(handle: RuntimeSessionHandle): AsyncIterable<RuntimeOutputEvent>;
  stopSession(input: StopSessionInput): Promise<RuntimeStopResult>;
}
```

Runtime/session request and result fields named above are module-owned data structures: `RuntimeDescriptor`, `RuntimeProbe`, `CapabilityReport`, `StartSessionInput`, `RuntimeSessionHandle`, `RuntimeOutputEvent`, `StopSessionInput`, and `RuntimeStopResult`. MOD-01/MOD-05 define those fields once in their owning module designs.

## Shared scheduler contract

```ts
interface WorkflowScheduler {
  startRun(input: StartRunInput): Promise<Run>;
  pauseRun(runId: RunId): Promise<RunControlOutcome>;
  resumeRun(runId: RunId): Promise<RunControlOutcome>;
  stopRun(runId: RunId): Promise<RunControlOutcome>;
  retryNode(runId: RunId, nodeId: NodeId): Promise<RetryOutcome>;
}
```

Scheduler request/result fields named above are module-owned: `StartRunInput`, `Run`, `RunControlOutcome`, and `RetryOutcome`. MOD-07 defines those fields once. `pauseRun` pauses scheduler dispatch of new nodes. It is distinct from native runtime/session pause or native session `pause/resume` capability. Active sessions remain their own runtime state and must be reported separately.

## State ownership

| Entity | Owner |
|---|---|
| Runtime/CapabilityEvidence | MOD-01 |
| Agent/AgentSnapshot | MOD-02 |
| Project/WorkspaceGrant | MOD-03 |
| Task/Dependency/AcceptanceCriterion | MOD-04 |
| Session | MOD-05 |
| Message/Handoff | MOD-06 |
| WorkflowDefinition/Run/RunSnapshot/Node/Attempt | MOD-07 |
| Event projection/subscription | MOD-08 reads owner events; no alternate business-state owner |
| Approval/AuditRecord | MOD-09 |
| UsageRecord | MOD-12 |
| Artifact | MOD-14 |
| PersistenceState/RecoveryDecision | MOD-16 |
| DomainEvent | emitted by the owner of the affected entity and persisted in append-only journal |

MOD-15 has no business-state ownership. MOD-10/MOD-11 are future extension owners; MOD-13 is a future context-source owner. MOD-16 owns recovery mechanics, not the resulting task/run/session semantics.

## Correlation, idempotency and ordering

- One user intent or workflow step uses a `correlationId` across the command, resulting domain events, evidence and error envelopes.
- `commandId` identifies an idempotency key for a side-effecting command. Replays return the same verified outcome or `IpcResult` evidence for the already committed operation; they do not execute it twice.
- `eventId` is the stable identity for duplicate suppression.
- Event projections deduplicate by `eventId`, apply sequence or owner timestamps only as metadata, and never roll a newer state backward from an older or duplicate event.
- Out-of-order events remain persisted and are reconciled into the latest owner-verified projection.
- Unknown, pending, failed, denied, unavailable and disconnected are separate states. Empty/default/zero values must not represent missing evidence.

## Transaction and publication rules

- Entity state changes and the related append-only event/audit records are committed in the same SQLite transaction.
- `confirmed` or equivalent persistence state is set only after a successful commit.
- UI publication occurs after commit. A crash after commit but before publication is recovered from persisted state/events.
- No terminal output, message text or UI-only state alone is evidence that a task or run completed.
- Task completion requires all mandatory acceptance criteria to be verified by the MOD-04 owner.
- Run completion requires verified required-node/task evidence owned by MOD-07 and MOD-04; missing evidence is not completion.
- Approval persistence and action success are separate; only action evidence makes an approved action successful.
- Native session stopping and scheduler stop outcomes are separate evidence and must not be conflated.

## Cross-module invariants

- Entity dependency graphs are acyclic; prerequisites in error or blocked state prevent dispatch.
- Run snapshots are immutable after a run starts; changing workflow or agent definitions creates a new run snapshot or explicit versioned data, never silent mutation.
- Permission and approval bind to agent, action, target, scope and run where applicable. Unknown permission is deny-or-await approval, never implicit permission.
- Runtime capability unsupported or unknown means the action is unavailable, not best-effort success.
- Retry creates a linked attempt and never deletes prior attempt history.
- PauseRun prevents scheduler dispatch of new nodes. It does not imply that native runtime sessions have paused unless separately verified.
- Stop outcomes include verified runtime/session evidence; UI disconnection alone does not prove process termination.
- State and evidence source must remain observable; usage `reported`, `estimated`, and `unavailable` are never combined into an untyped number.
