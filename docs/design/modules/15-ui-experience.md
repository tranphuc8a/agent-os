# MOD-15 — UI Experience Technical Design

## 1. Requirement/source mapping

- **MOD-15; P0 browser UI composition and controls.** Source: [UI requirements](../../modules/15-ui-experience.md), FR-034–FR-040, FR-056–FR-060, and UI-001–UI-007.
- UI-008 (theme) is P1 and non-blocking. P1 includes FR-040 search/history and advanced shortcuts.
- Related success criteria: SC-001–SC-012, especially SC-002, SC-003, SC-004, SC-005, SC-009, SC-011 and SC-012.
- Source authority: `docs/spec.md`, `docs/modules/15-ui-experience.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

The target structure is responsibility-based and framework-choice-neutral. The browser owns presentation only; the local backend owns business state, process lifecycle, file access, approval enforcement and recovery:

- `src/client/app/routes.tsx` — P0 route inventory and route guards.
- `src/client/app/shell.tsx` — global navigation, app/realtime status and non-color status cues.
- `src/client/features/overview/` — project/run/approval/interruption summary.
- `src/client/features/projects/` — project/workspace overview and linked resources.
- `src/client/features/tasks/` — task detail, dependencies, acceptance, owner roles and links.
- `src/client/features/agents/` — agent configuration/capability and linked run/session/task states.
- `src/client/features/sessions/` — session lifecycle, output and capability-dependent native controls.
- `src/client/features/runs/` — Run Center/Canvas overview, control confirmation and entity drill-down.
- `src/client/features/timeline/` — owner-sourced timeline and realtime state projections.
- `src/client/features/approvals/` — exact approval/denial decision and consequences.
- `src/client/features/artifacts/` — provenance, availability/conflict and approval handoff.
- `src/client/features/usage/` — P0 usage source/reliability labels.
- `src/client/features/settings/` — runtime/project/grant configuration entry points.
- `src/client/api/` — typed same-origin API and event-stream clients; no backend capabilities.

MOD-15 owns no business state. The browser consumes owner projections through typed API results and a server-to-browser event stream; transport remains undecided (SSE or another browser-supported option). React local state is only presentation or safe, reversible intent until persistence evidence arrives.

## 3. Public interfaces

The browser calls named, allow-listed same-origin JSON API operations and consumes event projections; it has no direct process, filesystem, SQLite, or backend-module access. Representative P0 client methods are shown below; each maps to an allow-listed API operation, and module-owned payload/result fields remain defined by their owners. Side-effecting requests use the shared `ApiRequest<T>` envelope and all responses use `ApiResult<T>`.

```ts
type BrowserApi = {
  runtime: {
    list(): Promise<ApiResult<RuntimeDescriptor[]>>;
    probe(input: RuntimeProbeInput): Promise<ApiResult<RuntimeProbe>>;
  };
  project: {
    list(query: ProjectQuery): Promise<ApiResult<ProjectPage>>;
    get(projectId: string): Promise<ApiResult<Project>>;
  };
  task: {
    list(query: TaskQuery): Promise<ApiResult<TaskPage>>;
    get(taskId: string): Promise<ApiResult<Task>>;
  };
  session: {
    get(sessionId: string): Promise<ApiResult<Session>>;
    start(request: ApiRequest<StartSessionInput>): Promise<ApiResult<Session>>;
    stop(request: ApiRequest<StopSessionInput>): Promise<ApiResult<RuntimeStopResult>>;
  };
  run: {
    get(runId: string): Promise<ApiResult<Run>>;
    start(request: ApiRequest<StartRunInput>): Promise<ApiResult<Run>>;
    pause(request: ApiRequest<{ runId: string }>): Promise<ApiResult<RunControlOutcome>>;
    resume(request: ApiRequest<{ runId: string }>): Promise<ApiResult<RunControlOutcome>>;
    stop(request: ApiRequest<{ runId: string }>): Promise<ApiResult<RunControlOutcome>>;
    retry(request: ApiRequest<{ runId: string; nodeId: string }>): Promise<ApiResult<RetryOutcome>>;
  };
  approval: {
    get(approvalId: string): Promise<ApiResult<ApprovalRequest>>;
    decide(request: ApiRequest<ApprovalDecisionInput>): Promise<ApiResult<ApprovalRequest>>;
  };
  artifact: {
    page(query: ArtifactQuery): Promise<ApiResult<ArtifactPage>>;
    get(artifactId: string): Promise<ApiResult<ArtifactRecord>>;
    recheck(artifactId: string): Promise<ApiResult<ArtifactRecord>>;
    requestAction(request: ApiRequest<ArtifactActionInput>): Promise<ApiResult<ArtifactActionOutcome>>;
  };
  observability: {
    timeline(query: TimelineQuery): Promise<ApiResult<TimelinePage>>;
    subscribeRun(runId: string, listener: (update: ProjectionUpdate) => void): () => void;
  };
  recovery: {
    status(): Promise<ApiResult<RecoveryStatus>>;
    reconcile(request: ApiRequest<RecoveryReconcileInput>): Promise<ApiResult<ReconciliationOutcome>>;
  };
};
```

Each listed method maps to a named API operation; no method exposes a process, filesystem, database, secret, shell, or generic command capability. Every side-effecting call uses `ApiRequest<T>.commandId` and `correlationId`. The backend validates and authorizes; browser payloads remain intent-only.

## 4. Route and view map

P0 routes:

```text
/overview
/projects
/projects/:projectId
/projects/:projectId/tasks
/projects/:projectId/agents
/projects/:projectId/sessions
/projects/:projectId/runs
/tasks/:taskId
/agents/:agentId
/sessions/:sessionId
/runs/:runId
/runs/:runId/timeline
/runs/:runId/approvals/:approvalId
/artifacts/:artifactId
/usage
/settings
/skills-tools
```

- `/overview` summarizes owner-provided project/run/task/approval/recovery state and broken-resource warnings.
- `/projects/:projectId` links task, agent, session, run and artifact collections; scope is never inferred in the browser.
- `/tasks/:taskId` shows MOD-04 status/owner/contributor/reviewer/dependency/acceptance and linked run/session/message/artifact/approval.
- `/agents/:agentId` shows MOD-02 config plus MOD-01 capability evidence and only linked owner state.
- `/sessions/:sessionId` shows the separate MOD-05 lifecycle, runtime, bounded output and capability-dependent controls.
- `/runs/:runId` is the Run Center/Canvas: immutable snapshot, goal, scheduler state, task/node/agent state, timeline, approvals and available controls.
- `/artifacts/:artifactId` shows exact origin/context and availability/conflict state.
- `/usage` labels every value `reported`, `estimated`, or `unavailable`; no untyped aggregate is produced as confirmed.

Routes retain stable entity IDs and backlinks. Broken/missing links remain visible as missing/inaccessible metadata; they do not navigate to an unverifiable path.

## 5. State and control rules

- Run, task, node, agent, session and approval states are displayed separately with source timestamp/evidence.
- Run vocabulary: queued, planning, running, waiting, awaiting approval, blocked, paused, completed, failed, cancelled.
- Session vocabulary is MOD-05-owned. Scheduler pause is not native session pause.
- Loading, empty and unknown are distinct:
  - loading identifies the requested scope/window and retains unknown entity state;
  - empty identifies no records or no verified content and next valid action;
  - unknown identifies missing evidence and never means zero or success.
- Error views identify source, entity, timestamp/correlation and next action. `retryable`, `user_action_required`, and `terminal` come from evidence, not exception text.
- Every success state requires matching owner/persistence evidence. `saved`, `sent`, `received`, `approved`, `paused`, `resumed`, `stopped` and `completed` are not interchangeable.

Control gating:

- Run start requires explicit goal confirmation and the run's concurrency/retry policy values. The UI never supplies hidden defaults.
- Scheduler pause closes the dispatch gate only after `RunControlOutcome.controlState=confirmed` and separately shows active sessions that remain running.
- Native session pause/resume/fork/instruction controls require a verified MOD-01 capability. Unsupported/unknown disables or hides the control with a text reason.
- Stop/retry are enabled only from the corresponding owner state and evidence. Retry history creates a new linked attempt and never rewrites the prior attempt.
- Artifact open/reveal uses local-backend-only scoped filesystem behavior. Delete/overwrite/outside scope creates MOD-09 approval and cannot execute from optimistic UI state.
- Approval view always shows agent/action/target/canonical scope/run, known consequences, lifecycle and audit context. Approve/deny changes only the exact binding.

## 6. Loading, optimistic update and reconciliation behavior

Local optimistic updates are permitted only for presentation changes that can be rolled back safely. Business state, terminal state and persistence confirmation are never optimistic:

- Persistence-acknowledged update: retain and label persisted.
- Persistence failed: rollback, show source/correlation and last-known state.
- Persistence unknown: retain last-known state plus `unknown`, block dependent dispatch/action.
- Approval intent: stay pending until MOD-09 returns a committed decision; never transform it into action success.
- Realtime disconnect: retain the last verified projection and timestamp, display disconnected.
- Syncing: display reconciliation in progress, not connected/synced.
- Out of sync/unknown: display evidence gap and require refresh/reconciliation or user decision.
- Reconnect: deduplicate by event ID, never roll back a newer owner-verified state and mark synced only after reconciliation evidence.

## 7. Keyboard and accessibility

- P0 navigation and controls have text names, visible focus and DOM keyboard activation.
- Status uses text plus shape/icon/pattern/position in addition to optional color.
- Approval, confirmation and validation dialogs expose the affected action/target/scope, consequences and current focus.
- Timeline and canvas nodes expose entity name, type, state and keyboard drill-down; relationships are not discoverable by color alone.
- Status regions have clear text for loading/error/approval/disconnected/unknown/permission-denied/estimated/unavailable.
- P0 core flows do not require advanced shortcuts. P1 shortcuts may supplement labeled controls and must preserve visible alternatives.
- The UI must support a usability viewport and accessible dialog/focus behavior without a framework or pixel layout commitment.

## 8. Behavior sequences

### Start a run

1. User selects project/workflow/goal and reviews the projected plan/snapshot.
2. UI requests explicit confirmation plus concurrency/retry values for this run.
3. It calls `run.start(ApiRequest<StartRunInput>)` only after validation.
4. The local backend persists and returns evidence-backed run state. Missing confirmation/policy returns a validation error and no running state.
5. Run Center subscribes for owner-sourced projection updates and bounded timeline pages.

### Pause and resume

1. UI calls `run.pause` only for an owner-allowable run state.
2. The local backend closes the MOD-07 scheduler dispatch gate and returns pending/confirmed/unknown.
3. The view labels scheduler paused and separately lists active native sessions.
4. Resume reopens only the dispatch gate after confirmed evidence; native session resume is a separate capability-dependent control.

### Approval handoff

1. Artifact/action or runtime action presents exact action/target/scope and consequences.
2. UI calls the approval owner; while pending, execution controls remain blocked.
3. Approve/deny requires exact binding and creates a returned MOD-09 decision plus audit/evidence.
4. The view never labels action success solely approved. It waits for separate action evidence.

### Disconnect and reconnect

1. Projection subscription reports disconnected with last verified timestamp.
2. UI retains owner state and displays syncing on reconnect.
3. Replay deduplicates event IDs and reconciles owner ordering.
4. It labels out_of_sync/unknown if evidence is incomplete. It never changes run/task/session terminal state because transport returned.

## 9. Test cases

| Case | Expected result | Requirements / SC |
|---|---|---|
| First navigation | Overview, Projects, Tasks, Agents, Sessions, Runs, Skills/Tools, Usage and Settings are reachable by keyboard and links | UI-001 |
| Run view | Goal, snapshot, owner state, entities, bounded timeline and available controls are visible | UI-002 |
| Mixed entity states | Run running/task blocked/session waiting/agent state remain distinct | FR-034–FR-039 |
| Terminal text says complete | No completion unless task/run owner evidence verifies it | FR-034–FR-035 |
| Missing approval or permission | Execution blocked; exact target/scope/action and next action shown | FR-041–FR-044 |
| Scheduler pause, sessions active | Dispatch gate paused; active sessions remain explicitly running/unknown | FR-037–FR-038 |
| No native pause capability | Native control unavailable/unknown with text reason | FR-038 |
| Persistence failure | Optimistic UI rolls back or stays unknown; no persisted/saved/completed claim | UI-007, FR-056 |
| Realtime disconnect/reconnect | Last state retained, disconnected/syncing/out-of-sync semantics, no duplicate or terminal inference | FR-060, SC-011 |
| Artifact missing/moved/conflict | Provenance and context remain; no open action for unverifiable state | FR-020, SC-012 |
| Usage unavailable | Label unavailable, no zero/estimated substitution | FR-049–FR-050, SC-009 |
| Keyboard-only approval | All controls, consequences and decisions are operable with visible focus | UI-003–UI-005 |

## 10. Priority boundary

P0: all P0 routes, Run Center/Canvas, drill-down, capability controls, approval handoff, loading/error/unknown/disconnected, optimistic rollback and keyboard/status accessibility.

P1: FR-040 search/filter/history review, advanced shortcuts, theme/light/dark/OS preference. P1 controls may be added later but do not block or expand MVP acceptance.

P2 and exclusions: visual workflow editor/dynamic orchestration P1 only, not P2; detailed permission configuration, usage grouping/budget, artifact version/diff/isolation and memory/MCP/skill UX are not MVP capabilities. Pixel layout and component-library choice remain deferred.

## 11. Dependencies

- MOD-01/MOD-02 supply runtime/capability and agent evidence.
- MOD-03/MOD-04/MOD-05 supply project/task/session owner state and scope.
- MOD-06/MOD-07 supply message/handoff and run/node/attempt controls.
- MOD-08 supplies timeline and realtime projections.
- MOD-09 supplies approval and permission decisions.
- MOD-12 supplies usage classification; MOD-14 supplies artifact lineage and state.
- MOD-16 supplies persistence and reconnect/recovery projections.
- Shared API, event, evidence, error and state invariants live in [contracts](../contracts.md). Source requirements live in `docs/spec.md` and `docs/modules/15-ui-experience.md`.
