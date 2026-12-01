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

## State ownership and entity references

| Entity family | Owner | References and lifecycle boundary |
|---|---|---|
| Runtime / CapabilityEvidence | MOD-01 | Identity: runtimeId. Discovery/evidence records reference a runtime; lifecycle is unregistered → registered/discovered, ready/unready and capability unknown/verified/unsupported, with evidence timestamped by MOD-01. |
| Agent / AgentSnapshot | MOD-02 | Identity: agentId; optional runtimeId and project/workspace scope. Active configuration may change, but each run snapshot is immutable and references the agent identity plus runtime/capability evidence used. Lifecycle: draft/active/disabled/deleted; deletion preserves historical snapshots. |
| Project / WorkspaceGrant | MOD-03 | Identity: projectId; workspace grant references projectId and resource scope. Lifecycle is active/archived; workspace access, symlinks and approval scope are verified before use. |
| Task / Dependency / AcceptanceCriterion | MOD-04 | Identity: taskId, dependencyId, acceptanceCriterionId. Task references projectId, owner and optional session/run IDs; dependencies reference predecessor/successor task IDs; completion is blocked until required acceptance evidence is verified. Lifecycle boundaries: pending/blocked/running/waiting/failed/completed/cancelled. |
| Session | MOD-05 | Identity: sessionId; references agentId and optional projectId/taskId/runId. Lifecycle: creating/running/waiting/stopped/failed/archived, with runtime capability and stop evidence separate. |
| Message / Handoff | MOD-06 | Identity: messageId/handoffId; references sender, recipient, taskId/runId/sessionId and correlationId. Lifecycle distinguishes unsent/pending/sent/received/failed and never uses message text as task or delivery evidence. |
| WorkflowDefinition / Run / RunSnapshot / Node / Attempt | MOD-07 | DefinitionId, runId, snapshotId, nodeId and attemptId are identities. Run references project/workflow/snapshot/agent snapshots; nodes reference run/task/attempt; attempts reference prior attempt and node. Terminal run state is immutable; retry creates a linked attempt. |
| Event projection/subscription | MOD-08 | Event projections reference entityType/entityId, eventId and sequence/timestamp; they are derived, owner-sourced views and create no alternate business state. |
| Approval / AuditRecord | MOD-09 | Approval references agentId, action, target, scope and runId/action request; audit record references actor, approval/audit action, entityId and occurredAt. Lifecycle is pending/approved/denied/expired/cancelled; approval persistence is distinct from action success. |
| UsageRecord | MOD-12 | Identity: usageRecordId; references runtime/session/task/project/run/agent as available. Lifecycle is source-observed and classified reported/estimated/unavailable; an unavailable record is not converted to a zero or estimate. |
| Artifact | MOD-14 | Identity: artifactId; references projectId and at least taskId, sessionId or runId when that context exists. Lifecycle is created/available/missing/conflicted/archived, with source lineage and optional checksum/version evidence. |
| PersistenceState / RecoveryDecision | MOD-16 | Recovery state references the affected entityId, run/session/task scope and evidence event IDs. Lifecycle is persisted/unknown/disconnected/interrupted/user-action-required/reconciled; it may not redefine owner terminal state. |
| DomainEvent | Owner module | Event references entityType/entityId, correlationId and optional sequence; it is append-only and emitted by the affected entity's owner, never as a substitute for entity state evidence. |

MOD-15 has no business-state ownership. MOD-10/MOD-11 are future extension owners; MOD-13 is a future context-source owner. MOD-16 owns recovery mechanics, not the resulting task/run/session semantics.

## Shared lifecycle state and transition map

The owning module owns the detailed DTO fields and state evidence. The transitions below are shared boundaries; terminal states do not transition back, and terminal state may be reached only through the owner with required evidence.

| Entity family | States | Allowed transitions |
|---|---|---|
| Runtime / CapabilityEvidence | Runtime: unregistered → registered/discovered → ready/unready; capability: unknown, verified, unsupported. | unregistered → registered/discovered; registered/discovered → ready or unready; ready/unready may change after probe. unknown → verified or unsupported only after evidence; unsupported/unknown cannot transition directly to ready success. |
| Agent / AgentSnapshot | Configuration: draft, active, disabled, deleted. Snapshot: immutable `created`/`captured`. | draft → active or deleted; active ⇄ disabled; active/disabled → deleted only without deleting run history; configuration edit creates an updated configuration, not a mutation of existing snapshots; snapshot created → immutable (no state mutation). |
| Project / WorkspaceGrant | Project: active, archived. Grant: pending, granted, denied, revoked, expired. | active ⇄ archived by explicit project action; active project may be archived only with owner policy; grant pending → granted/denied/expired; granted → revoked/expired; denied/revoked/expired do not become granted without a new grant decision. |
| Task / Dependency / AcceptanceCriterion | Task: pending, blocked, waiting, running, failed, completed, cancelled. Dependency: unsatisfied, satisfied, failed, blocked. Criterion: pending, verified, failed, unavailable. | pending → blocked/running/waiting/cancelled; blocked → pending/waiting/cancelled when prerequisite state changes; running → waiting/failed/completed/cancelled; waiting → running/blocked/failed/cancelled; pending/blocking dependencies prevent running/completion. Unsatisfied → satisfied/failed/blocked; satisfied/failed/blocked do not silently reverse. Pending criterion → verified/failed/unavailable; only all required criteria `verified` permits task completed. Terminal task states do not transition back; retry creates a new attempt where applicable. |
| WorkflowDefinition / Run / RunSnapshot / Node / Attempt | Definition: draft, active, archived. Run: queued, planning, running, waiting, awaiting approval, blocked, paused, completed, failed, cancelled. RunSnapshot: created/immutable. Node: pending, queued, running, awaiting approval, waiting, blocked, paused, completed, failed, cancelled. Attempt: pending, running, completed, failed, cancelled. | Definition draft → active/archived; active → archived; archived cannot become active without a new definition/version. Run queued → planning/running/cancelled/failed; planning → queued/running/awaiting approval/blocked/cancelled/failed; running → waiting/awaiting approval/blocked/paused/completed/failed/cancelled; waiting/paused/blocked/awaiting approval → running/cancelled/failed/completed only with the required evidence and run control; completed/failed/cancelled are terminal. Snapshot created → immutable on run start. Node pending → queued/cancelled/blocked; queued → running/cancelled/blocked; running → awaiting approval/waiting/blocked/completed/failed/cancelled/paused; awaiting approval/waiting/blocked/paused → queued/running/cancelled/failed as permitted by evidence/approval; completed/failed/cancelled are terminal. Attempt pending → running/cancelled/failed; running → completed/failed/cancelled; retry creates a new linked attempt rather than mutating the prior attempt. |
| Session | creating, running, waiting, stopped, failed, cancelled, archived. | creating → running/waiting/failed/cancelled/stopped; running ⇄ waiting only from an owner/runtime evidence transition; running/waiting → stopped/failed/cancelled; stopped/failed/cancelled → archived; archived is terminal for that session. Runtime capability is checked for native-specific transitions, and session state never implies agent/task/run state. |
| Message / Handoff | Message: unsent, pending, sent, received, failed, cancelled. Handoff: pending, delivered, failed, superseded. | Message unsent → pending/sent/failed/cancelled; pending → sent/received/failed/cancelled; sent → received/failed; failed may create a new attempt/message; received/failed/cancelled are terminal for that transport attempt. Handoff pending → delivered/failed/superseded; failed/pending may create a new handoff, not mutate delivered; delivered/superseded are terminal. |
| Approval / AuditRecord | Approval: pending, approved, denied, expired, cancelled. AuditRecord: recorded only (append-only). | pending → approved/denied/expired/cancelled; approved/denied/expired/cancelled are terminal; approval action success is a separate post-approval transition and never mutates the approval decision. AuditRecord is created once as recorded and is never updated/deleted. |
| Artifact | created, available, missing, conflicted, archived. | created → available/missing/conflicted; available ⇄ missing/conflicted only with verified provenance/file evidence; available/missing/conflicted → archived; archived is terminal for that artifact record. |
| UsageRecord | observed, reported, estimated, unavailable. | observed usage may be classified reported/estimated/unavailable at recording; reported/estimated/unavailable are terminal classifications for that record unless a later record supersedes it. No implicit zero or success classification is allowed. |
| DomainEvent | recorded (append-only). | New event → recorded only after the owner transaction commits; recorded events are never updated/deleted. Corrections, retractions or later observations create new events and do not rewrite the prior event. |

## Correlation, idempotency and ordering

- One user intent or workflow step uses a `correlationId` across the command, resulting domain events, evidence and error envelopes.
- `commandId` identifies an idempotency key for a side-effecting command. Replays return the same verified outcome or `IpcResult` evidence for the already committed operation; they do not execute it twice.
- `eventId` is the stable identity for duplicate suppression.
- Event projections deduplicate by `eventId`, apply sequence or owner timestamps only as metadata, and never roll a newer state backward from an older or duplicate event.
- Out-of-order events remain persisted and are reconciled into the latest owner-verified projection.
- Unknown, pending, failed, denied, unavailable and disconnected are separate states. Empty/default/zero values must not represent missing evidence.
- A user-confirmed run policy is required before dispatch. It records the selected concurrency limit and retry policy for that run; no hidden default may start or expand execution.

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
- Before starting each run, the user confirms the run and its policy, including the concurrency limit and retry policy for that run. The application must not select a concurrency or retry default silently.
- Concurrency and retry limits are explicit per-run inputs, and retry behavior requires the user's confirmed policy for the run. Scheduler limits are never derived from unrelated application defaults.
- Permission and approval bind to agent, action, target, scope and run where applicable. Unknown permission is deny-or-await approval, never implicit permission.
- Runtime capability unsupported or unknown means the action is unavailable, not best-effort success.
- Retry creates a linked attempt and never deletes prior attempt history.
- PauseRun prevents scheduler dispatch of new nodes. It does not imply that native runtime sessions have paused unless separately verified.
- Stop outcomes include verified runtime/session evidence; UI disconnection alone does not prove process termination.
- State and evidence source must remain observable; usage `reported`, `estimated`, and `unavailable` are never combined into an untyped number.
