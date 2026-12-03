# MOD-04 — Task Management Technical Design

## 1. Requirement/source mapping

- Primary: FR-017, FR-018, FR-019, FR-025; P0.
- Cross-module: FR-005 (task/session link), FR-020 (artifact context), MOD-07 orchestration and MOD-16 recovery.
- MOD requirements: TK-001–TK-008.
- SC: SC-006, SC-007, SC-012.
- Source authority: `docs/spec.md`, `docs/modules/04-task-management.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

- `src/server/domain/tasks/` — task, dependency and acceptance state machines plus DAG validation.
- `src/server/application/tasks/` — create/edit/list/status/evidence use cases.
- `src/server/http/` — named, allow-listed same-origin API operations for task commands.
- `src/client/features/tasks/` — browser presentation and API/event consumption only.
- `src/shared/contracts/` — shared API envelopes and event contracts; MOD-04 retains ownership of its DTO fields.
- MOD-04 emits task state/evidence events and exposes owner-sourced projections to MOD-07/MOD-08. The local backend owns authorization and SQLite operations; the browser cannot write task state directly.

## 3. Public interfaces

```ts
type TaskId = string;
type TaskLifecycle =
  | "pending" | "blocked" | "running" | "waiting"
  | "failed" | "completed" | "cancelled";

type Task = {
  taskId: TaskId;
  projectId: string;
  title: string;
  description?: string;
  priority: "low" | "medium" | "high";
  lifecycle: TaskLifecycle;
  ownerAgentId?: string;
  contributorAgentIds: string[];
  reviewerAgentIds: string[];
  sessionIds: string[];
  runIds: string[];
  createdAt: string;
  updatedAt: string;
};

type DependencyId = string;
type Dependency = {
  dependencyId: DependencyId;
  predecessorTaskId: TaskId;
  successorTaskId: TaskId;
  lifecycle: "unsatisfied" | "satisfied" | "failed" | "blocked";
  evidence: EvidenceRef[];
  createdAt: string;
  updatedAt: string;
};

type AcceptanceCriterionId = string;
type AcceptanceCriterion = {
  acceptanceCriterionId: AcceptanceCriterionId;
  taskId: TaskId;
  description: string;
  required: boolean;
  lifecycle: "pending" | "verified" | "failed" | "unavailable";
  evidence: EvidenceRef[];
  verifiedAt?: string;
};

type CreateTaskInput = {
  projectId: string;
  title: string;
  description?: string;
  priority: "low" | "medium" | "high";
  ownerAgentId?: string;
  contributorAgentIds?: string[];
  reviewerAgentIds?: string[];
  acceptanceCriteria?: Omit<AcceptanceCriterion,
    "acceptanceCriterionId" | "taskId" | "lifecycle" | "evidence" | "verifiedAt">[];
};

type AddDependencyInput = {
  predecessorTaskId: TaskId;
  successorTaskId: TaskId;
};

type AcceptanceEvidenceInput = {
  taskId: TaskId;
  acceptanceCriterionId: AcceptanceCriterionId;
  evidence: EvidenceRef[];
};
```

`attemptId` is a canonical MOD-07 identity reference and is never redefined by MOD-04. MOD-04 may reference a linked attempt/run/session ID in state/evidence payloads but does not own their DTO fields or lifecycle.

Named browser API operations include `task.create`, `task.update`, `task.list`, `task.setStatus`, `task.addDependency` and `task.addAcceptanceEvidence`. Side-effecting requests use `ApiRequest<T>` and return the shared `ApiResult<T>` envelope; read operations also return `ApiResult<T>`. The backend publishes committed owner `DomainEvent<T>` records to the browser event stream; event transport remains open as specified in `docs/design/contracts.md`. Module DTO fields remain owned here, and shared envelopes/events are consumed from `docs/design/contracts.md`.

## 4. State/data/persistence

Task transitions follow `docs/design/contracts.md`. Terminal task states do not transition backward. Retry belongs to MOD-07 and creates a linked attempt rather than mutating terminal task history.

Dependency evaluation:

- `unsatisfied` while the predecessor is not completed or required evidence is missing.
- `satisfied` only with verified predecessor completion/dependency evidence.
- `failed` if the prerequisite task itself failed; this does not set the dependent task to `failed`.
- `blocked` if predecessor/cycle policy prevents a valid dispatch.

Any failed, unsatisfied, or blocked prerequisite keeps the dependent task `blocked` and ineligible for dispatch until all prerequisites are satisfied. A task is `failed` only when its own execution definitively failed.

Acceptance:

- A criterion is only `verified` with EvidenceRef status `verified` and required owner semantics.
- Pending/unavailable/failed evidence does not complete a task.
- A task may complete only when all required criteria are `verified`; optional criteria do not replace required evidence.

## 5. Behavior sequence

1. The local backend validates task/project/agent IDs and writes task and initial criteria.
2. Dependency add/edit use is acyclic-checked with complete project task graph.
3. A new edge that creates any cycle is rejected and names all nodes in the cycle; no partial cycle is persisted.
4. MOD-07 asks MOD-04 for prerequisite state before dispatch.
5. Failed/unsatisfied/blocked prerequisites keep the dependent `blocked` until all prerequisites are satisfied; only definitive failure of the dependent task's own execution sets it to `failed`.
6. Task completion is a MOD-04 use case that verifies all required criteria and commits task completion plus DomainEvents.
7. The backend returns success only after the owner transaction commits, then publishes owner events. If the browser receives no definitive result, it reconciles current owner state through the named API with the original `commandId` for a replayed side effect; it never treats delivery or an event alone as task success.

## 6. Error/permission/recovery

Stable outcomes include `TASK_DEPENDENCY_CYCLE`, `TASK_PREREQUISITE_FAILED`, `TASK_PREREQUISITE_UNSATISFIED`, `TASK_ACCEPTANCE_MISSING`, `TASK_ACCEPTANCE_UNAVAILABLE`, `TASK_TERMINAL_IMMUTABLE`, `TASK_OWNER_INVALID` and `TASK_PROJECT_INVALID`.

If a predecessor fails, the dependent remains/enters blocked and shows task/criterion/reason evidence. If evidence is missing after restart, task becomes blocked/user-action-required rather than completed.

Dependency changes after a task starts do not silently mutate the active run. They apply to routing/re-evaluation explicitly or are shown as requiring confirmation. Retry creates or receives a MOD-07 attempt link and never mutates prior task attempt history.

## 7. Test cases

- Required criterion missing: completion rejected with criterion IDs.
- One criterion verified and one pending: task remains running/waiting/blocked as owner evidence permits, never completed.
- Predecessor failed: successor remains blocked until the prerequisite is satisfied, with the failed prerequisite and failure reference visible.
- Predecessor pending/unmet: successor remains blocked until the prerequisite is satisfied, with prerequisite state visible.
- Cycle A→B→A: rejected atomically and cycle nodes identified.
- Owner/contributors/reviewers: each role is persisted and exposed separately.
- Restart with unconfirmed running task: unknown/missing evidence state, never completed.
- Retry: linked new attempt, prior attempt retained, no terminal-state rollback.

## 8. P0/P1/P2 boundary

- P0: task, priority, roles, dependencies, DAG, acceptance evidence and completion blocking.
- P1/P2: advanced board collaboration/dynamic orchestration remain future; MOD-04 defines only the task/dependency boundary consumed by later orchestration.

## 9. Dependencies

- Consumes projectId from MOD-03, agent IDs from MOD-02 and attempt/run IDs as canonical references from MOD-07.
- MOD-07 is the scheduler/run owner and dispatch gate, not an acceptance evidence owner.
- MOD-16 may reconcile interrupted task evidence but cannot mark a criterion or task verified.
