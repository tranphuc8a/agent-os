# Agent OS Technical Design Documentation Plan

> **Trạng thái: LỊCH SỬ.** Plan thời Electron, đã bị thay thế bởi [local webapp design](../specs/2026-12-03-agent-os-webapp-architecture-design.md) và [plan migration](2026-12-03-agent-os-local-webapp-docs.md). Giữ lại chỉ để truy vết.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a linked architecture, shared-contract, and module-design document set detailed enough for coding agents to implement Agent OS consistently from a later technical plan.

**Architecture:** Keep `docs/spec.md` and `docs/modules/*.md` as product requirements. Add one shared architecture document, one contract document, and one technical design per existing module; P0 modules receive implementation-level boundaries, while P1/P2 documents define only future boundaries and remain explicitly out of MVP.

**Tech Stack:** Markdown documentation only for this plan. The design describes Electron + TypeScript/React + SQLite; no application code, dependency, or scaffold is introduced.

**Spec:** [Approved technical design](../specs/2026-12-01-agent-os-technical-design.md), [product specification](../../spec.md), [module requirements index](../../modules/README.md), and `docs/modules/01-runtime-manager.md`–`16-reliability-recovery.md`.

## Global Constraints

- “Local-first, một người dùng trên một máy; Ubuntu/Linux và Windows là nền tảng đầu tiên.”
- “Runtime MVP: Claude Code CLI và Gemini CLI khi đã cài/cấu hình; capability P0 là `start`, `output`, `stop`.”
- “In-workspace access được grant; hành động destructive hoặc ngoài workspace cần approval.”
- “Dependency graph không có cycle; prerequisite lỗi/chưa đạt chặn task phụ thuộc.”
- “Task/run chỉ hoàn tất khi tiêu chí nghiệm thu có evidence đã xác minh.”
- “Chỉ step an toàn đã được xác định mới auto-resume.”
- “Người dùng đặt concurrency/retry và xác nhận từng run; không tự đặt default cố định.”
- “P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.”
- This plan creates design documents only; do not create or modify application source code or install dependencies.
- User-selected basis: shared architecture/contracts plus module designs; Electron + TypeScript/React + SQLite.
- Preserve the approved process boundary: renderer uses an allow-listed typed preload API; only Electron main accesses process, filesystem and SQLite.
- Use the previously selected subagent-driven execution method: a fresh implementer and reviewer gate each task.

## Review Focus

- Runtime missing or a requested capability is `unknown`/`unsupported: keep it unavailable and never report success; pin this in MOD-01/MOD-05 design scenarios (Task 2).
- Workspace paths involving symlinks, inaccessible roots, destructive actions or out-of-scope targets must not bypass permission/approval; pin these cases in MOD-03/MOD-09 scenarios (Task 3).
- Dependency cycles, failed prerequisites, user-configured concurrency and scheduler-level pause with active sessions must preserve their distinct states; pin the cases in MOD-04/MOD-07 scenarios (Tasks 2 and 4).
- Duplicate/out-of-order events and app/runtime interruption must not roll state backward or fabricate recovery; pin these cases in MOD-08/MOD-16 scenarios (Tasks 3 and 4).
- Missing acceptance evidence must never mark a task/run complete; pin the case in MOD-04/MOD-07 and the shared state contract (Tasks 1, 2 and 4).

---

### Task 1: Create the shared architecture and contracts

**Files:**
- Create: `docs/design/README.md`
- Create: `docs/design/architecture.md`
- Create: `docs/design/contracts.md`

**Interfaces:**
- Consumes: approved technical design and product requirements; source IDs FR-001–FR-060, UI-001–UI-008, SC-001–SC-012.
- Produces: the shared component map; ownership boundaries for MOD-01–MOD-16; exact `DomainEvent<T>`, `IpcRequest<T>`, `IpcResult<T>`, `EvidenceRef`, and `ErrorEnvelope` definitions; the `RuntimeAdapter` and `WorkflowScheduler` method signatures; entity/state ownership; persistence and security invariants. Module documents must refer to these names rather than defining competing envelopes.

- [ ] **Step 1: Write `docs/design/architecture.md`**

  Specify the Electron main/preload/renderer trust boundary, application/domain/infrastructure layers, module ownership, startup/shutdown path, runtime adapter boundary, SQLite ownership, and Linux/Windows packaging assumptions. Keep unselected libraries and process transport explicitly marked as plan decisions.

- [ ] **Step 2: Write `docs/design/contracts.md`**

  Define `IpcRequest<T> = { commandId: string; correlationId: string; payload: T }`; `IpcResult<T>` as the discriminated union `{ ok: true; data: T; evidence: EvidenceRef[] } | { ok: false; error: ErrorEnvelope }`; `ErrorEnvelope = { code: string; message: string; source: string; entityId?: string; retryable: boolean; correlationId: string }`; and `EvidenceRef = { source: string; occurredAt: string; eventId?: string; status: "verified" | "pending" | "unknown" }`. Preserve the exact `DomainEvent<T>` fields in the approved design. Define UUID entity IDs, UTC ISO-8601 timestamps, state owners, correlation/idempotency and transaction/commit-before-publish rules. Include these exact shared operations:

  ```ts
  interface RuntimeAdapter {
    discover(): Promise<RuntimeDescriptor[]>;
    probe(runtimeId: RuntimeId): Promise<RuntimeProbe>;
    getCapabilities(runtimeId: RuntimeId): Promise<CapabilityReport>;
    startSession(input: StartSessionInput): Promise<RuntimeSessionHandle>;
    streamOutput(handle: RuntimeSessionHandle): AsyncIterable<RuntimeOutputEvent>;
    stopSession(input: StopSessionInput): Promise<RuntimeStopResult>;
  }

  interface WorkflowScheduler {
    startRun(input: StartRunInput): Promise<Run>;
    pauseRun(runId: RunId): Promise<RunControlOutcome>;
    resumeRun(runId: RunId): Promise<RunControlOutcome>;
    stopRun(runId: RunId): Promise<RunControlOutcome>;
    retryNode(runId: RunId, nodeId: NodeId): Promise<RetryOutcome>;
  }
  ```

  Module-owned request/result fields are defined once in their owning module design and referenced by these shared signatures. Keep scheduler-level run pause distinct from native session pause.

- [ ] **Step 3: Write `docs/design/README.md`**

  Link architecture, contracts and current source requirements. List all 16 future module-design paths as code paths with `planned` status rather than broken Markdown links; state P0/P1/P2 rules, document template and update policy. The module template must include requirement/source mapping, components/files, public interfaces, state/data/persistence, behavior sequence, error/permission/recovery, test cases, priority boundary and dependencies. Task 7 will convert the paths to links after module files exist.

- [ ] **Step 4: Validate the shared foundation**

  Run `git diff --check`; verify links among the three created documents and existing requirement sources resolve; assert each shared contract name is defined exactly once.

- [ ] **Step 5: Commit the shared foundation**

```bash
git add docs/design/README.md docs/design/architecture.md docs/design/contracts.md
git commit -m "docs: define Agent OS design architecture and contracts"
```

### Task 2: Design the local runtime and core entities

**Files:**
- Create: `docs/design/modules/01-runtime-manager.md`
- Create: `docs/design/modules/02-agent-registry.md`
- Create: `docs/design/modules/03-project-management.md`
- Create: `docs/design/modules/04-task-management.md`
- Create: `docs/design/modules/05-session-terminal.md`

**Interfaces:**
- Consumes: Task 1 contracts; MOD-01–MOD-05 requirement documents.
- Produces: runtime-adapter, agent snapshot, workspace, task/dependency/acceptance, and session boundaries used by Tasks 3–6. Module-level DTOs and use-case names must match `contracts.md`.

- [ ] **Step 1: Design MOD-01 and MOD-05 runtime/session boundaries**

  Consume the exact `RuntimeAdapter` signatures in `contracts.md`; define the named runtime/session DTO fields once under MOD-01/MOD-05 ownership. Document session handle lifecycle, runtime evidence, and unavailable actions without verified capability. Include the unsupported-runtime scenario from Review Focus.

- [ ] **Step 2: Design MOD-02 and MOD-03 agent/workspace boundaries**

  Specify agent config versus immutable run snapshot, project/workspace identity, canonical path and symlink checks, accessibility states, and approval handoff for destructive/out-of-scope actions. Include the path/permission scenarios from Review Focus.

- [ ] **Step 3: Design MOD-04 task/dependency boundaries**

  Specify task/acceptance state transitions, evidence references, dependency DAG validation, prerequisite blocking, and retry-attempt linkage. Include cycle, failed-prerequisite, and missing-acceptance-evidence scenarios.

- [ ] **Step 4: Add one sequence per P0 vertical interaction**

  Document runtime discovery → agent configuration → project/task association → session start, with exact component owner and the shared contract messages at each boundary.

- [ ] **Step 5: Validate and commit MOD-01–MOD-05**

  Run `git diff --check`; verify each document traces its FR IDs and uses the Task 1 contract names without redefining shared types.

```bash
git add docs/design/modules/01-runtime-manager.md docs/design/modules/02-agent-registry.md docs/design/modules/03-project-management.md docs/design/modules/04-task-management.md docs/design/modules/05-session-terminal.md
git commit -m "docs: design runtime and core entity modules"
```

### Task 3: Design permissions and reliability boundaries

**Files:**
- Create: `docs/design/modules/09-permissions-approval.md`
- Create: `docs/design/modules/16-reliability-recovery.md`

**Interfaces:**
- Consumes: Task 1 shared contracts and Task 2 workspace, task, session, and runtime boundaries.
- Produces: `PermissionDecision`, `ApprovalRequest`, `AuditRecord`, `PersistenceState`, and `RecoveryDecision` contracts for Tasks 4–6.

- [ ] **Step 1: Design MOD-09 permission and approval flow**

  Define authorization order before execution, approval binding to action/target/scope/run, persistence-before-resume, audit evidence, and the difference between decision success and action success. Include symlink/out-of-scope/destructive scenarios from Review Focus.

- [ ] **Step 2: Design MOD-16 persistence and recovery flow**

  Define migration/recovery startup boundary, transactional writes, event deduplication/replay, last-known state, safe-resume evidence and user-decision states. Include duplicate/out-of-order events and interruption scenarios from Review Focus.

- [ ] **Step 3: Validate and commit MOD-09/MOD-16**

  Run `git diff --check`; verify all approval and recovery outcomes use the shared error/evidence/state vocabulary and never convert unknown into success.

```bash
git add docs/design/modules/09-permissions-approval.md docs/design/modules/16-reliability-recovery.md
git commit -m "docs: design permission and recovery modules"
```

### Task 4: Design collaboration, orchestration, and observability

**Files:**
- Create: `docs/design/modules/06-collaboration-engine.md`
- Create: `docs/design/modules/07-workflow-orchestration.md`
- Create: `docs/design/modules/08-observability.md`

**Interfaces:**
- Consumes: Tasks 1–3 contracts for entity identity, evidence, approval, events, recovery and persistence.
- Produces: message/handoff contract, `WorkflowScheduler` operations, run/node/attempt state transitions, event projections and UI subscription payloads.

- [ ] **Step 1: Design MOD-06 message and handoff contract**

  Specify sender/recipient, context/correlation, transport state, idempotent retry, handoff fields, and the rule that message text cannot complete a task or prove delivery.

- [ ] **Step 2: Design MOD-07 workflow and scheduler**

  Consume the exact `WorkflowScheduler` signatures in `contracts.md`; define `StartRunInput`, `Run`, `RunControlOutcome` and `RetryOutcome` fields once under MOD-07 ownership. Specify workflow/run/snapshot/node/attempt boundaries, DAG dispatch, user-confirmed concurrency/retry, scheduler pause semantics and active-session behavior. Include cycle, failed prerequisite, pause-with-active-session, and missing-evidence scenarios from Review Focus.

- [ ] **Step 3: Design MOD-08 observability projections**

  Specify owner-sourced entity projections, event ordering, deduplication, pagination/backpressure, reconnect states, and renderer subscriptions. Include duplicate/out-of-order event and disconnect scenarios from Review Focus.

- [ ] **Step 4: Validate and commit MOD-06–MOD-08**

  Run `git diff --check`; verify scheduler pause never implies native session pause, and task/run completion always requires owner-module evidence.

```bash
git add docs/design/modules/06-collaboration-engine.md docs/design/modules/07-workflow-orchestration.md docs/design/modules/08-observability.md
git commit -m "docs: design collaboration and orchestration modules"
```

### Task 5: Design artifacts and the renderer experience

**Files:**
- Create: `docs/design/modules/14-artifacts-files.md`
- Create: `docs/design/modules/15-ui-experience.md`

**Interfaces:**
- Consumes: Tasks 1–4 contracts for workspace permissions, artifact provenance, run events, approval and renderer IPC.
- Produces: artifact metadata/query contract and route/view/control mapping consumed by final validation.

- [ ] **Step 1: Design MOD-14 artifact provenance and file-state boundary**

  Specify stable artifact identity, project/task/session/run origin, file availability/conflict state, workspace guard and approval call. Keep version/preview/diff/isolation P1 and outside MVP.

- [ ] **Step 2: Design MOD-15 renderer structure and IPC use**

  Map the existing P0 navigation and UX requirements to React routes/features; document loading/error/unknown/approval/reconnect states, typed preload methods, scheduler pause versus native session controls, keyboard accessibility and non-color state cues.

- [ ] **Step 3: Validate and commit MOD-14/MOD-15**

  Run `git diff --check`; verify UI controls call only the named shared contracts and do not infer state or access main-process capabilities directly.

```bash
git add docs/design/modules/14-artifacts-files.md docs/design/modules/15-ui-experience.md
git commit -m "docs: design artifact and renderer modules"
```

### Task 6: Design optional ecosystem modules and P0 usage capture

**Files:**
- Create: `docs/design/modules/10-skills-tools.md`
- Create: `docs/design/modules/11-mcp-manager.md`
- Create: `docs/design/modules/12-usage-analytics.md`
- Create: `docs/design/modules/13-memory-context.md`

**Interfaces:**
- Consumes: Task 1 shared contracts and Task 2 agent/task/session identities; Task 3 permission/evidence boundary.
- Produces: future extension interfaces for skill/tool assignment, MCP discovery, P1 usage grouping/budgets, and context-source selection; plus the P0 usage provenance design from MOD-12.

- [ ] **Step 1: Design MOD-10/MOD-11 extension boundaries**

  Specify registration/discovery/assignment, capability and permission gates, invocation state, and secret references without storing/exposing secret values. Mark all P1 functionality deferred.

- [ ] **Step 2: Design MOD-12 P0 and MOD-13 P1 provenance boundaries**

  Specify MOD-12 P0 reported/estimated/unavailable usage capture and provenance in implementation detail; keep grouping and budgets P1. Specify MOD-13 source-labeled context selection, budget configuration, conflict/recency and permissions as P1 future boundaries only. Explicitly exclude only the P1 functions from MVP acceptance.

- [ ] **Step 3: Validate and commit MOD-10–MOD-13**

  Run `git diff --check`; verify P1 functions state unavailable/not implemented until implemented, MOD-12 P0 capture is specified, and no document claims an unverified capability, usage value, or memory source.

```bash
git add docs/design/modules/10-skills-tools.md docs/design/modules/11-mcp-manager.md docs/design/modules/12-usage-analytics.md docs/design/modules/13-memory-context.md
git commit -m "docs: design optional ecosystem module boundaries"
```

### Task 7: Complete traceability and validate the design set

**Files:**
- Modify: `docs/design/README.md`
- Modify: `docs/modules/README.md`

**Interfaces:**
- Consumes: all documents from Tasks 1–6.
- Produces: one navigable design index mapping each source FR/UI/SC and module to its technical design; a link from requirements to the design set.

- [ ] **Step 1: Complete the design traceability matrix**

  Map FR-001–FR-060, UI-001–UI-008 and SC-001–SC-012 to the responsible design document(s); mark cross-cutting items and state P0/P1/P2 without changing source priority.

- [ ] **Step 2: Link requirements to designs**

  Add a link from `docs/modules/README.md` to `docs/design/README.md`; ensure every module requirement row links to its matching design file.

- [ ] **Step 3: Run coverage and link checks**

  Use a bounded Python check to assert all expected FR/UI/SC IDs exist in the source and design matrix, all 16 module design files exist, and all relative Markdown links resolve. Run `git diff --check`. Expected: 60 FR, 8 UI, 12 SC, 16 module designs, zero unresolved links, zero diff errors.

- [ ] **Step 4: Self-review the design set against approved constraints**

  Verify all five Review Focus cases have an explicit design state and future test; verify P0/P1/P2, scheduler/native pause, evidence, approval and recovery semantics are consistent across documents. Correct only design-doc inconsistencies; do not alter product requirements.

- [ ] **Step 5: Commit the index and traceability**

```bash
git add docs/design/README.md docs/modules/README.md
git commit -m "docs: link technical designs to module requirements"
```

## Dependency Order

Task 1 has no prerequisite. Task 2 depends on Task 1. Task 3 depends on Tasks 1–2. Task 4 depends on Tasks 1–3. Task 5 depends on Tasks 1–4. Task 6 depends on Tasks 1–3 and may proceed independently of Tasks 4–5 after those contracts exist. Task 7 depends on Tasks 1–6.
