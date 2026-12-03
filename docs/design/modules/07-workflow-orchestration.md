# MOD-07 — Workflow & Orchestration Technical Design

## 1. Requirement/source mapping

- **MOD-07; P0 for basic orchestration.** Source: [module requirements](../../modules/07-workflow-orchestration.md), FR-023–FR-025, FR-030–FR-031, FR-034–FR-038, FR-045.
- P1: visual workflow editor (FR-032) and dynamic creation of tasks/agents during a run (FR-033); neither is an MVP acceptance requirement.
- Related success criteria: SC-001, SC-002, SC-005, SC-007.

## 2. Components/files

- `src/server/domain/orchestration/workflow-service.ts` — workflow definition/version and immutable run snapshot.
- `src/server/domain/orchestration/workflow-scheduler.ts` — dependency evaluation, dispatch gate, concurrency and retry enforcement.
- `src/server/domain/orchestration/run-repository.ts` — run/node/attempt state and event transactions.
- `src/server/http/orchestration-handlers.ts` — named, allow-listed same-origin API operations; uses the exact shared scheduler interface.
- `src/client/features/workflow-orchestration/` — browser presentation and API/event consumption only.
- Runtime execution is delegated to MOD-05 adapters; permission checks to MOD-09; persistence/recovery mechanics to MOD-16.

## 3. Public interfaces

MOD-07 owns the following request/result fields. It consumes the exact `WorkflowScheduler` signatures in [shared contracts](../contracts.md); it does not redefine the interface, shared event, API, evidence, or error envelopes.

| Contract | Fields / behavior |
|---|---|
| `StartRunInput` | `workflowId`, `projectId`, `goal`, selected `agentIds`/task scope, `concurrencyLimit`, `retryPolicy`, `confirmedAt`, and the definition version to snapshot. The input is invalid without the user's confirmation and explicit per-run policy values required by the workflow. |
| `Run` | `runId`, `workflowId`, `projectId`, `snapshotId`, `goal`, `status`, `concurrencyLimit`, `retryPolicy`, `confirmedAt`, creation/start/update timestamps, and owner evidence references. |
| `RunControlOutcome` | `runId`, operation (`pause`/`resume`/`stop`), control state (`pending`, `confirmed`, `unknown`, `rejected`), scheduler dispatch-gate state, timestamp, and evidence. It does not assert native session pause/stop. |
| `RetryOutcome` | `runId`, `nodeId`, previous attempt ID, new attempt ID when created, decision (`created`, `blocked`, `unknown`), reason, and evidence. A retry never rewrites the previous attempt. |
| `WorkflowDefinition` | Stable ID, version, goal/task references, ordered/parallel node definitions, dependency edges and agent role references. Editing creates a new version. |
| `RunSnapshot` | Immutable definition/version, agent configuration snapshots, dependency graph, runtime capability evidence and user-confirmed concurrency/retry policy captured at run start. |
| `RunNode` / `NodeAttempt` | Node identity/task and dependency references, owner state, attempt identity, timestamps and evidence; retry creates another linked attempt. |

The shared method signatures remain:

```ts
startRun(input: StartRunInput): Promise<Run>
pauseRun(runId: RunId): Promise<RunControlOutcome>
resumeRun(runId: RunId): Promise<RunControlOutcome>
stopRun(runId: RunId): Promise<RunControlOutcome>
retryNode(runId: RunId, nodeId: NodeId): Promise<RetryOutcome>
```

Named browser API operations include `workflow.get`, `workflow.list`, `workflow.run.start`, `workflow.run.get`, `workflow.run.pause`, `workflow.run.resume`, `workflow.run.stop` and `workflow.run.retryNode`. Side-effecting operations use `ApiRequest<T>` and `ApiResult<T>`; read operations use `ApiResult<T>`. The browser event stream publishes owner `DomainEvent<T>` records; transport selection remains undecidable in this design. The scheduler owns run/node/attempt state; session state remains MOD-05-owned.

All orchestration inputs are untrusted browser input. The loopback-only local backend validates JSON shape, Host/Origin, local-session/CSRF protections, user confirmation, workspace scope, run policy, permissions and approvals before dispatch. Unexpected Host or Origin values and cross-origin state-changing requests are rejected before any scheduler or runtime side effect.

## 4. State/data/persistence

- Workflow definition, run, run snapshot, node and attempt have distinct IDs and lifecycles as specified in [shared contracts](../contracts.md). A started run never observes silent edits to its snapshot.
- `Run` states include `queued`, `planning`, `running`, `waiting`, `awaiting approval`, `blocked`, `paused`, `completed`, `failed`, and `cancelled`. A transition is committed with its owner event; terminal states do not move backward.
- Node state is separate from task, agent and session state. A node is dispatchable only after all required predecessor nodes/tasks are verified satisfied and the authorization gate permits execution.
- `StartRunInput` must contain explicit user-confirmed concurrency and retry policy. No global, agent-level, or implementation default silently starts or expands execution.
- A run snapshot stores the policy and configuration used for that run. Policy changes apply only to a later confirmed run unless the current run is explicitly stopped and recreated.
- Completion requires verified evidence for every required node and MOD-04 acceptance criterion. Terminal text, a message, absence of errors, or a successful reconnect is insufficient.
- Side-effecting run controls and retries use `ApiRequest<T>.commandId`; a replay after timeout or delivery uncertainty returns the same committed outcome and never executes the side effect twice.

## 5. Behavior sequence

1. The user selects a workflow/project and submits an explicit run confirmation with concurrency and retry policy.
2. MOD-07 validates the graph is acyclic; prerequisites, workspace identity, runtime capability and permission/approval requirements are known before dispatch.
3. The owner transaction persists the immutable `RunSnapshot`, initial `Run`, and corresponding `DomainEvent`; `startRun` returns only after persistence evidence.
4. The scheduler evaluates ready nodes, checks the confirmed concurrency limit and dispatches eligible work through MOD-05. Each node/attempt transition is recorded with source evidence.
5. An approval-required action enters a MOD-09 checkpoint; pending/unknown approval blocks that node and dependent nodes.
6. `pauseRun` closes the scheduler dispatch gate. It does not invoke native session pause; active nodes and sessions retain their own state and remain visible.
7. `resumeRun` reopens the dispatch gate after confirmation/evidence and reevaluates dependencies. It does not imply active sessions resumed.
8. `stopRun` asks the scheduler to stop future dispatch and delegates active session stops to MOD-05. Run cancellation is not confirmed until the applicable outcome/evidence is available.
9. `retryNode` checks the user's confirmed retry policy, creates a linked attempt, and preserves the prior failure. Completion is recorded only by MOD-04/MOD-07 owners after verifying evidence.

## 6. Error/permission/recovery

- A dependency cycle is rejected before a run starts. Failed, blocked, or unmet prerequisites prevent dependent dispatch and surface the blocking task/node.
- Missing user confirmation, concurrency limit, or retry policy leaves the run unstarted and prompts for input; no fixed default is selected.
- Unknown runtime capability leaves the corresponding action unavailable. Native pause/resume is distinct from scheduler pause/resume and requires capability evidence.
- Approval is bound to the action/target/scope/run by MOD-09. Pending, denied, expired, or unpersisted approval never authorizes dispatch.
- A scheduler pause is confirmed only when the dispatch gate is evidenced closed. Active sessions may remain running; UI projection must say so.
- Stop/retry results remain pending/unknown if executor state is not verified. Do not equate application disconnection with stopped execution.
- MOD-16 may auto-resume only a preidentified safe step with supporting evidence. Other interrupted work requires explicit user choice; retries respect the per-run policy.
- Run edits create a new definition/version or run. They never mutate the started snapshot.

## 7. Test cases

| Case | Expected result | Requirements / SC |
|---|---|---|
| Acyclic graph with sequential and parallel tasks | Ready nodes dispatch only after prerequisites; concurrency never exceeds user-confirmed limit | FR-023–FR-025, FR-045, SC-007 |
| Graph contains a cycle | Reject before dispatch and identify the cycle | FR-025 |
| Required prerequisite fails or remains unmet | Dependent node/task stays blocked with cause | FR-025 |
| Run start lacks user confirmation or policy values | Do not create a running run; request the missing confirmation/configuration | FR-023–FR-025, FR-045 |
| Run pauses with active native sessions and no native pause capability | Dispatch gate closes; active sessions retain actual state | FR-037–FR-038, SC-005 |
| Scheduler pause/resume dispatch-gate evidence is unknown | Control remains pending/unknown; do not claim paused/resumed | FR-037 |
| Retry is confirmed within the user's policy | Create linked new attempt; preserve previous attempt and failure | FR-037, FR-045 |
| Acceptance evidence is missing at final node | Do not mark the run or task completed | FR-017, FR-025, SC-012 |
| Reconnect repeats or reorders events | Deduplicate; do not roll back a newer owner-verified state | FR-034–FR-036, FR-060 |

## 8. Priority boundary

P0 includes basic orchestration, user-confirmed runs, sequential/parallel execution with user-selected limits, pause/resume/stop/retry outcomes, dependency gates and evidence-backed completion. Visual editing and dynamic orchestration remain P1 and are excluded from MVP acceptance.

## 9. Dependencies

- Consumes MOD-04 task/dependency/acceptance state, MOD-05 session/runtime operations, MOD-06 message/handoff, MOD-09 permission/approval, and MOD-16 persistence/recovery.
- Publishes owner-sourced run/node/attempt events for MOD-08.
- Shared state, identifiers, event/error/evidence names and invariants live in [contracts](../contracts.md); source priority and product acceptance remain in the [MOD-07 requirement](../../modules/07-workflow-orchestration.md).
