# Agent OS Local Webapp Architecture Design

**Date:** 2026-12-03  
**Status:** Draft — requires user approval before updating the technical design set  
**Supersedes, if approved:** the Electron deployment/process-boundary decisions in [the approved technical design](2026-12-01-agent-os-technical-design.md), [shared architecture](../../design/architecture.md), and related contracts/module designs. Product requirements remain authoritative and unchanged.

## Intent

Rebase Agent OS's technical design from an Electron desktop application to a lightweight, cross-platform local web application. A user starts Agent OS on their own Linux or Windows computer and uses it through a browser. This removes Electron as the UI container while preserving local access to installed agent CLIs, workspace files, and SQLite.

The user-selected direction is **browser UI plus a backend running on the same user machine**. It is not a centrally hosted service and does not provide remote access to the local workspace in this design.

## Goals

- Use a browser UI to support multiple desktop operating systems without shipping an Electron shell.
- Keep the app single-user and local-first: runtime CLIs, workspace access, and application data remain on the user's machine.
- Keep deployment lightweight: deliver the browser assets and local backend together, with a straightforward per-platform start/stop path.
- Preserve explicit module ownership, typed contracts, verified evidence, permissions, and recovery behavior.
- Keep the browser isolated from arbitrary process, filesystem, and database access.
- Leave a clean API boundary so a future hybrid or hosted deployment can be evaluated without making it part of MVP.

## Non-goals and anti-goals

- No hosted/cloud backend, multi-user access, account system, LAN exposure, or remote workspace execution in MVP.
- No Electron runtime, preload bridge, or Electron IPC.
- No direct browser access to local processes, arbitrary filesystem paths, SQLite, or secrets.
- No change to product requirements, requirement priorities, runtime capability claims, or MVP scope.
- No claim that a web UI alone can run CLI agents or access local workspaces; those capabilities remain in the local backend.
- Do not add a generic shell endpoint or expose the local API to the network for convenience.

## Constraints

- Preserve the product's local-first, single-user model and Ubuntu/Linux and Windows baseline.
- Claude Code CLI and Gemini CLI remain local runtime candidates and are usable only when installed/configured and capability-verified.
- The backend, not the browser, owns process lifecycle, runtime adapters, filesystem/workspace checks, authorization, SQLite, persistence, and recovery.
- The browser communicates only through a narrow, validated application API. User actions require the same authorization and evidence checks as before.
- P0/P1/P2 priorities and all source FR/UI/SC requirements remain unchanged.
- Keep TypeScript/React and SQLite as the existing selected technology basis unless a later implementation plan demonstrates a blocking incompatibility. Replace Electron with a local Node.js/TypeScript backend serving the web UI and API.

## Approaches considered

1. **Browser UI with a local backend — selected.** The user starts one local service that serves the bundled UI and API. The service runs on the same computer as the CLI, workspace and SQLite. This removes Electron and preserves the current product model. It still needs a backend distribution/startup story for each supported OS and careful protection of localhost endpoints.
2. **Hosted web control plane with a local worker.** A server hosts UI and coordination while an installed worker accesses local CLI/workspaces. This enables cross-device access, but adds identity, worker pairing, network protocol, remote authorization, deployment operations and a larger security surface. It exceeds the stated local webapp goal and is not MVP.
3. **Fully hosted web application.** Browser and backend run remotely. Deployment is centralized, but CLI execution and workspace access move to the server or require file synchronization. This conflicts with the current local-first requirements and changes the product's trust and data boundaries.

The user chose approach 1. Approaches 2 and 3 are excluded from this design, not implicitly supported deployment modes.

## Proposed architecture

```text
┌────────────────────── User's browser ──────────────────────┐
│ React/TypeScript UI · routes · forms · projections          │
│ No Node APIs · no arbitrary local filesystem/process access  │
└──────────────────────────┬──────────────────────────────────┘
                           │ same-origin JSON API
                           │ server-to-browser event stream
┌──────────────────────────▼──────────────────────────────────┐
│ Local Agent OS backend (Node.js/TypeScript)                 │
│ HTTP/API boundary → application use cases → domain modules  │
│ runtime adapters · permissions · workspace guard · recovery │
│ SQLite repositories · event journal · static UI assets      │
└─────────────┬───────────────────────────┬────────────────────┘
              │ local process/filesystem  │ local transaction
┌─────────────▼────────────┐     ┌────────▼──────────────────┐
│ Installed CLI runtimes   │     │ SQLite on user's machine │
│ Claude Code / Gemini CLI │     │ local application data   │
└──────────────────────────┘     └───────────────────────────┘
```

### Browser boundary

- The browser owns presentation, routes, forms, and transient view state. It submits user intent through named application API operations.
- The browser never receives generic process execution, arbitrary path access, a database handle, or secret-bearing configuration.
- Browser state is a projection of validated backend responses/events. It cannot declare persistence, approval, runtime stop, task completion, or run completion on its own.
- UI failures and interrupted requests remain explicit. An unknown command outcome must be reconciled by command identity/evidence; it must not be blindly retried if the operation may have taken effect.

### Local backend boundary

- A local Node.js/TypeScript service replaces Electron main and preload responsibilities. It owns API request validation, authorization, application/domain services, runtime adapters, filesystem operations, workspace scope checks, SQLite, event publication, and recovery.
- Keep application/domain/infrastructure layers separable from the HTTP server so transport details do not own business state.
- The service serves the bundled browser assets and API from one origin for MVP. The API binds only to loopback interfaces; it does not listen on LAN/public interfaces.
- The backend serves the only supported UI origin and rejects unexpected Host/Origin values. It applies browser request-forgery protections to state-changing operations, does not enable permissive CORS, and does not treat loopback binding alone as authentication. The concrete local-session/token mechanism is an implementation-plan decision subject to security review.
- API paths and operation names are allow-listed. Never provide a generic shell, arbitrary file, or database endpoint.
- Local application secrets, where required, are handled only by the backend and do not enter browser payloads, URLs, events, or logs.

### API and event delivery

- Replace Electron IPC with a same-origin HTTP API using JSON for commands and query responses. Commands carry stable command and correlation identifiers; side-effecting commands preserve idempotency/reconciliation behavior across browser retries.
- Replace preload subscriptions with a server-to-browser event stream for output and owner-sourced state changes. The implementation plan may select SSE or another browser-supported mechanism after confirming event volume, reconnect behavior, and output backpressure needs.
- Reuse `DomainEvent<T>` and `EvidenceRef` semantics. Transport delivery does not itself establish that a state transition succeeded; only committed owner state and its evidence do.
- Replace the Electron-specific `IpcRequest<T>` / `IpcResult<T>` naming with transport-neutral API request/result contracts, or define the HTTP wire envelope separately while preserving the shared result semantics. Exact schemas and status/error mapping belong in the revised shared-contract design.
- Event reconnect/replay must deduplicate by `eventId`, resume or reconcile from persisted owner state, and never roll state backward or fabricate successful completion.

### Runtime, workspace, and persistence

- Runtime adapters execute only in the local backend. The browser cannot start a CLI except through an authorized, validated use case.
- Workspace guards canonicalize paths and enforce project scope, symlink policy, access checks, destructive-action approval, and evidence before backend operations.
- SQLite remains local and backend-owned. State and related append-only event/audit records commit transactionally; UI events publish only after commit.
- The backend stays alive while the user is using the local webapp and stops accepting work before orderly shutdown. Startup/recovery completes before new runs are dispatched.
- The API does not move project files or runtime execution to a server. No local-to-cloud synchronization is introduced.

### Startup and deployment

- A user launches the local Agent OS service using a platform-appropriate launcher or command; the service serves the browser UI and may open the default browser.
- Bundle frontend assets with the backend release so first-run use does not require a separate frontend build/deploy service.
- Support Ubuntu/Linux and Windows first. The exact binary/runtime packaging, installer/updater, service lifecycle, browser discovery, logging location, and OS-specific process-stop behavior are implementation-plan decisions.
- Agent OS still requires separately installed/configured supported CLI runtimes unless a later plan explicitly selects and verifies another distribution model.
- The service must not silently run as a network server or background daemon with broader reachability than the documented local-only mode.

## Shared contracts and module-document impact

The architecture transition requires a coordinated documentation update; changing only `architecture.md` would leave contradictory contracts:

- `docs/design/README.md`: identify the local webapp as the design basis and link the new architecture decision.
- `docs/design/architecture.md`: replace Electron main/preload/renderer, contextBridge, Electron IPC, and desktop packaging assumptions with browser/local-backend boundaries, local API, event stream, startup, and local deployment.
- `docs/design/contracts.md`: retain domain events, evidence, identities, ownership, idempotency, transaction, and cross-module invariants; replace IPC-specific wire contracts with HTTP API request/result and browser event delivery contracts.
- `docs/design/modules/01`–`16`: update only directly affected transport, component/file, flow, UI, and test descriptions so module docs consistently refer to browser/API/backend rather than renderer/preload/main. Preserve each module's state ownership and P0/P1/P2 boundary. Do not duplicate shared API envelopes inside module docs.
- `docs/modules/README.md` and `docs/modules/*.md` remain product requirements and are not rewritten to fit the chosen implementation. Update only links if a design-index path changes.
- Preserve the existing entity state machines, permission rules, completion evidence requirements, concurrency/retry confirmation, safe-only recovery, scheduler/native pause distinction, and reviewed prerequisite/concurrency fixes.

## Security and operational invariants

- Loopback-only binding is necessary but insufficient: validate request origin/host, prevent cross-site state changes, and use an explicit local session/bootstrap mechanism.
- No permissive CORS, arbitrary command execution, arbitrary local path access, or secret exposure to the browser.
- Authorization and workspace/approval checks run on the backend for every protected operation; hiding a UI control is not authorization.
- Browser disconnect is not proof of process stop. Unknown process or request outcomes remain unknown until reconciled with owner/runtime evidence.
- The service does not become remotely reachable through a reverse proxy, LAN binding, port-forward, or tunnel in MVP.
- Add security tests for origin/Host validation, CSRF/session handling, loopback binding, API authorization, and path/approval enforcement to the later implementation plan.

## What remains for the implementation plan

- Choose and test local backend packaging/runtime distribution for Linux and Windows.
- Choose HTTP framework, route/command conventions, JSON schema validation, and exact API envelope/status mapping.
- Select SSE versus another event transport using output volume, backpressure, reconnect, and replay requirements.
- Define the browser bootstrap/session credential flow and threat model for localhost requests.
- Define startup/stop lifecycle, browser launch, logging, upgrade/migration, and crash recovery behavior.
- Verify CLI-specific invocation, terminal/PTY/interactive input, and process-tree stop behavior on both OS targets.
- Select SQLite driver, migration mechanism, and event-loop/worker strategy.
- Map every current Electron/preload/IPC reference in the architecture and module-design documents to the new web boundaries without changing product requirements.

## Approval gate

This design proposes a change to the selected deployment architecture. Do not update the existing technical-design set or start an implementation plan until the user approves this document. After approval, create an implementation plan for the documentation migration and its validation; do not silently alter product requirements or start application implementation.
