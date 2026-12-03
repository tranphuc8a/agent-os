# Agent OS Local Webapp Documentation Migration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate Agent OS's technical architecture/contracts and all 16 module design documents from Electron to the user-approved local webapp architecture without changing product requirements.

**Architecture:** A React/TypeScript browser UI talks to a local Node.js/TypeScript backend on the same machine. The backend owns runtime CLI processes, workspace/filesystem access, authorization, SQLite and recovery; it serves the bundled UI/API on loopback only. The API uses JSON request/result contracts and a browser-compatible event stream while preserving domain events, evidence, idempotency and owner semantics.

**Tech Stack:** Markdown documentation only. The design basis remains React + TypeScript, a local Node.js/TypeScript backend, and SQLite; no application code, dependencies, or scaffolding are added.

**Spec:** [Approved local webapp architecture design](../specs/2026-12-03-agent-os-webapp-architecture-design.md), [product specification](../../spec.md), [module requirement index](../../modules/README.md), [current shared contracts](../../design/contracts.md), and [current technical design index](../../design/README.md).

## Global Constraints

- “Local-first, một người dùng trên một máy; Ubuntu/Linux và Windows là nền tảng đầu tiên.”
- “Runtime MVP: Claude Code CLI và Gemini CLI khi đã cài/cấu hình; capability P0 là `start`, `output`, `stop`.”
- “In-workspace access được grant; hành động destructive hoặc ngoài workspace cần approval.”
- “Dependency graph không có cycle; prerequisite lỗi/chưa đạt chặn task phụ thuộc.”
- “Task/run chỉ hoàn tất khi tiêu chí nghiệm thu có evidence đã xác minh.”
- “Chỉ step an toàn đã được xác định mới auto-resume.”
- “Người dùng đặt concurrency/retry và xác nhận từng run; không tự đặt default cố định.”
- “P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.”
- “No hosted/cloud backend, multi-user access, account system, LAN exposure, or remote workspace execution in MVP.”
- “The service binds only to loopback interfaces; it does not listen on LAN/public interfaces.”
- “Replace Electron with a local Node.js/TypeScript backend serving the web UI and API.”
- The plan migrates documentation only; do not modify product requirements, implement application code, install dependencies, or add scaffolding.
- Keep HTTP API operations allow-listed; browser requests cannot directly access processes, arbitrary paths, SQLite, or secrets.
- Preserve request idempotency/reconciliation, evidence-gated completion, transaction-before-publication, approval binding, scheduler/native pause distinction, and recovery ownership.

## Review Focus

- A malicious or cross-origin web page must not invoke local state-changing operations; verify loopback binding alone is not treated as sufficient and Host/Origin plus CSRF/session protections remain explicit in architecture and security/module docs (Tasks 1, 4, 6).
- A browser/API timeout after a side effect must not dispatch the command twice or report a fabricated failure/success; pin idempotency and reconciliation semantics in the shared API contract and orchestration docs (Tasks 2, 4).
- An event-stream disconnect, duplicate, or out-of-order delivery must not roll back owner state or fabricate completion; pin event identity/replay/reconciliation behavior in shared contracts and observability/recovery docs (Tasks 2, 4, 6).
- Closing the browser must not imply a runtime process stopped; preserve backend/process lifecycle and separate verified stop evidence from UI disconnect in runtime/session/recovery docs (Tasks 3, 6).
- A local API must reject non-loopback exposure and must not enable arbitrary command/path access even if a future reverse proxy or tunnel is introduced; pin the boundary in architecture, permissions, and module docs (Tasks 1, 3, 4, 6).

---

## File Structure

- `docs/design/README.md` — reading order, architecture basis, priorities and source links.
- `docs/design/architecture.md` — browser/local-backend trust boundary, local API/event flow, startup, persistence, runtime and deployment.
- `docs/design/contracts.md` — shared API request/result, domain event, evidence, identity, state ownership and cross-module invariants.
- `docs/superpowers/specs/2026-12-01-agent-os-technical-design.md` — mark the previous Electron-specific deployment decision as superseded and link to the approved local webapp design; retain it as historical design rationale, not a competing implementation authority.
- `docs/design/modules/01-runtime-manager.md`–`05-session-terminal.md` — local runtime, agent, project/workspace, task and session interactions.
- `docs/design/modules/06-collaboration-engine.md`–`09-permissions-approval.md` — messaging, scheduler, observability and security flows.
- `docs/design/modules/10-skills-tools.md`–`13-memory-context.md` — future extension boundaries and usage/context interactions.
- `docs/design/modules/14-artifacts-files.md`–`16-reliability-recovery.md` — local artifact/filesystem boundary, browser UI and recovery/reconnect semantics.
- `docs/modules/README.md` and `docs/modules/*.md` remain product requirements. Do not change their FR/MOD text or priorities.

## Task 1: Replace the Shared Electron Architecture

**Files:**
- Modify: `docs/design/README.md`
- Modify: `docs/design/architecture.md`
- Modify: `docs/superpowers/specs/2026-12-01-agent-os-technical-design.md`

**Interfaces:**
- Consumes: the approved local webapp design and existing module ownership/invariants.
- Produces: the canonical browser/local-backend component map and deploy boundary used by Tasks 2–6.

- [ ] Update the design index to identify the local webapp architecture, link the approved design, and label the previous technical design as historical for deployment decisions while preserving all source-priority and traceability tables.
- [ ] Add a dated supersession notice to the prior technical design document, linking this webapp design and clarifying that its Electron deployment/process-boundary sections are historical; preserve product-requirement authority and do not rewrite unrelated rationale.
- [ ] Rewrite `architecture.md` around browser UI → loopback local backend → local CLI/filesystem/SQLite. Replace Electron main/preload/renderer and IPC flow with browser/API/event-stream flow.
- [ ] State that the backend serves bundled UI/API on one origin, binds loopback only, validates Host/Origin, protects state-changing requests, disables permissive CORS, and exposes no generic command/path/database endpoint.
- [ ] Preserve runtime capability checks, workspace/approval rules, evidence and persistence boundaries, module ownership, startup/recovery, shutdown, Linux/Windows targets and deferred implementation decisions.
- [ ] Use the design document's future directory convention consistently: `src/client`, `src/server`, and `src/shared`; do not leave Electron `src/preload` or renderer-only ownership.
- [ ] Run a focused Python assertion for the local backend, loopback-only boundary, browser API/event stream, supersession notice, and removal of Electron-specific active-architecture terms; run `git diff --check`.
- [ ] Commit as `docs: replace Electron architecture with local webapp`.

## Task 2: Replace IPC Wire Contracts with Browser API Contracts

**Files:**
- Modify: `docs/design/contracts.md`

**Interfaces:**
- Consumes: Task 1's browser/local-backend architecture.
- Produces: shared `ApiRequest<T>` / `ApiResult<T>` semantics for all module designs.

- [ ] Replace `IpcRequest<T>` with `ApiRequest<T> = { commandId: string; correlationId: string; payload: T }`.
- [ ] Replace `IpcResult<T>` with the equivalent discriminated `ApiResult<T>`: success `{ ok: true; data: T; evidence: EvidenceRef[] }` or failure `{ ok: false; error: ErrorEnvelope }`.
- [ ] Keep `ErrorEnvelope`, `EvidenceRef`, `DomainEvent<T>`, `RuntimeAdapter`, and `WorkflowScheduler` shared names/fields and their existing owner/module boundaries; do not duplicate or change module-owned DTOs.
- [ ] Define JSON request/result use, command idempotency and unknown-outcome reconciliation. Define event-stream semantics with stable `eventId`, reconnect/replay/reconciliation and no transport-delivery-as-success; do not select SSE versus another transport because the approved design leaves that to a later application implementation plan.
- [ ] Preserve transaction-before-publication, owner state, evidence, permission, retry, pause and recovery invariants.
- [ ] Run a focused Python assertion that the new API names and unchanged shared contracts exist, `IpcRequest`/`IpcResult` are absent, and the five Review Focus contract cases are explicit; run `git diff --check`.
- [ ] Commit as `docs: define shared local web API contracts`.

## Task 3: Migrate Core Local Runtime and Entity Designs (MOD-01–MOD-05)

**Files:**
- Modify: `docs/design/modules/01-runtime-manager.md`
- Modify: `docs/design/modules/02-agent-registry.md`
- Modify: `docs/design/modules/03-project-management.md`
- Modify: `docs/design/modules/04-task-management.md`
- Modify: `docs/design/modules/05-session-terminal.md`

**Interfaces:**
- Consumes: Task 1's local backend ownership and Task 2's shared API/event contracts.
- Produces: module flows using browser API calls and local backend adapters, with existing entity ownership unchanged.

- [ ] Replace Electron main/preload/renderer/IPC references and `src/main`/`src/preload`/`src/renderer` locations with `src/server`/`src/client`/`src/shared` ownership as appropriate.
- [ ] Keep CLI discovery, capability checks, process lifecycle, workspace path canonicalization, approvals and SQLite operations in the local backend; browser actions go through named API operations.
- [ ] Specify API response/event handling without making browser disconnect equivalent to runtime stop, and preserve explicit command outcome reconciliation.
- [ ] Preserve all current module DTO ownership, state transitions, acceptance cases, P0/P1 boundaries, unknown/unsupported capability behavior, and the final-reviewed rules that failed prerequisites keep dependents blocked and per-run concurrency is not agent configuration.
- [ ] Run focused assertions that all five module docs exist, contain no Electron-specific bridge/IPC terms, use local backend/browser terminology, and retain required runtime, path-scope, prerequisite-blocking and session-stop semantics; run `git diff --check`.
- [ ] Commit as `docs: migrate core module designs to local webapp`.

## Task 4: Migrate Collaboration, Orchestration and Security Designs (MOD-06–MOD-09)

**Files:**
- Modify: `docs/design/modules/06-collaboration-engine.md`
- Modify: `docs/design/modules/07-workflow-orchestration.md`
- Modify: `docs/design/modules/08-observability.md`
- Modify: `docs/design/modules/09-permissions-approval.md`

**Interfaces:**
- Consumes: Task 1's local service boundary and Task 2's API, event and error contracts.
- Produces: browser-facing collaboration/orchestration operations with server-side authorization and reliable event projection.

- [ ] Replace Electron-specific request, subscription and file-path references with named local API operations, browser event delivery and `src/server`/`src/client` ownership.
- [ ] Keep policy evaluation, approvals, audit, concurrency/retry enforcement, run state, DAG evaluation and event projection in backend owner modules; the browser is never the authorization boundary.
- [ ] Preserve explicit per-run user confirmation, unknown-command reconciliation, event deduplication/replay, scheduler pause distinct from native session pause, and failed-prerequisite blocked states.
- [ ] Specify Host/Origin/CSRF/session protection at the relevant API trust boundary without designing a new auth product or relaxing loopback-only scope.
- [ ] Run focused assertions for the five Review Focus cases owned by these modules: cross-origin writes, duplicate side effects after timeout, out-of-order event reconciliation, approval enforcement and scheduler/native pause distinction; run `git diff --check`.
- [ ] Commit as `docs: migrate orchestration and security designs to webapp`.

## Task 5: Migrate Extension, Usage and Context Designs (MOD-10–MOD-13)

**Files:**
- Modify: `docs/design/modules/10-skills-tools.md`
- Modify: `docs/design/modules/11-mcp-manager.md`
- Modify: `docs/design/modules/12-usage-analytics.md`
- Modify: `docs/design/modules/13-memory-context.md`

**Interfaces:**
- Consumes: Task 2's shared API/event/error contracts and existing P1/P0 module ownership.
- Produces: module boundaries that remain backend-owned and do not imply browser-side access to local secrets or tools.

- [ ] Replace Electron-specific API/IPC and process/file references with local backend/browser API terminology; keep module-specific fields in their existing owner docs.
- [ ] Keep secret values out of browser payloads, URLs, events and logs; keep future P1 skill/tool/MCP/memory capabilities outside MVP.
- [ ] Preserve MOD-12 P0 usage capture, provenance, source-observed/occurred/received timestamps and persistence-confirmed-after-commit semantics; preserve `reported`/`estimated`/`unavailable` labels and missing-is-not-zero behavior.
- [ ] Run focused assertions for no Electron-specific terms in these four files, no secret-bearing example fields, future P1 boundaries, and MOD-12 timestamp/classification semantics; run `git diff --check`.
- [ ] Commit as `docs: migrate extension module designs to local webapp`.

## Task 6: Migrate Artifact, UI and Recovery Designs; Validate the Set (MOD-14–MOD-16)

**Files:**
- Modify: `docs/design/modules/14-artifacts-files.md`
- Modify: `docs/design/modules/15-ui-experience.md`
- Modify: `docs/design/modules/16-reliability-recovery.md`
- Validate: `docs/design/README.md`, `docs/design/architecture.md`, `docs/design/contracts.md`, all 16 module design docs, and links from `docs/modules/README.md`

**Interfaces:**
- Consumes: Tasks 1–5's shared architecture and contracts.
- Produces: fully migrated technical design set with requirements traceability and no stale Electron transport assumptions.

- [ ] Replace Electron renderer/preload descriptions with browser UI/API/event-stream behavior; keep file access, artifact provenance, approval and recovery in the local backend.
- [ ] Preserve browser disconnect versus backend/runtime lifecycle, SSE-or-equivalent reconnect semantics without choosing transport, replay/deduplication, safe-only auto-resume, evidence-gated completion and P0/P1 boundaries.
- [ ] Run a bounded Python validation over `docs/design/**/*.md` asserting exactly 16 module docs, all FR-001–FR-060/UI-001–UI-008/SC-001–SC-012 IDs remain in their matrix and retain source priorities, all relative Markdown links resolve, and no obsolete Electron architecture assumptions remain in active design content. Allow the explicitly historical Electron supersession note in `docs/design/README.md`; reject all other Electron-only terms (`contextBridge`, `ipcMain`, `ipcRenderer`, `IpcRequest`, `IpcResult`, `preload`) and stale process-boundary references.
- [ ] Run focused assertions for the five Review Focus cases across their named owner docs; verify product requirement files `docs/spec.md` and `docs/modules/*.md` have no changes; run `git diff --check`.
- [ ] Commit as `docs: complete local webapp design migration`.

## Dependency Order

Task 1 precedes Tasks 2–6 because it establishes the deployment and trust boundary. Task 2 precedes Tasks 3–6 because module docs consume its shared API/event contracts. Tasks 3–5 are independent documentation groups after Task 2; Task 6 integrates MOD-14–MOD-16 and validates the whole design set.

## Self-Review

- **Spec coverage:** The six tasks update the design index, shared architecture, shared wire contracts and all 16 module designs; product requirement sources remain untouched.
- **Step scan:** Each task changes a coherent document boundary and has focused measurable assertions, a diff check and a commit.
- **Type consistency:** `ApiRequest<T>` and `ApiResult<T>` are defined once in shared contracts; module docs consume them. `DomainEvent<T>`, `EvidenceRef`, `ErrorEnvelope`, `RuntimeAdapter`, and `WorkflowScheduler` remain shared owners.
- **Review Focus:** Cross-origin requests, duplicate side effects, event replay/order, browser disconnect versus process stop, and accidental network exposure each have explicit design owners and validation checks.
- **Proportion:** This is documentation migration only; it does not specify application implementation or alter the product's functional contract.
