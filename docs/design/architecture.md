# Agent OS Shared Architecture

This document establishes the shared implementation boundaries for the approved [local webapp architecture](../superpowers/specs/2026-12-03-agent-os-webapp-architecture-design.md). Product requirements remain in [the product specification](../spec.md) and [module requirements](../modules/README.md); the previous deployment/process boundary is historical.

## Trust and process boundary

Agent OS is a single-user, local-first web application. A browser UI communicates with a Node.js/TypeScript backend running on the same machine. The service is loopback-only, not a hosted, LAN, or remote-workspace service.

- **Browser UI** uses React and TypeScript for presentation, routes, forms, and transient view state. It submits named user-intent operations through the application API. It has no direct process, arbitrary filesystem, SQLite, or secret access.
- **Local backend** is the trust boundary. It validates API payloads at runtime, authorizes use cases, and owns domain/application services, process lifecycle, filesystem operations, runtime adapters, workspace guard, SQLite, migrations, event publication, and recovery.
- **Application/domain/infrastructure layers** remain separable inside the backend. Application use cases coordinate domain modules and transactions; domain modules enforce entity semantics; infrastructure adapts SQLite, processes, filesystem, HTTP, and runtime CLI behavior.
- The backend serves the bundled browser UI and API on one origin and binds only to loopback interfaces. It rejects unexpected Host/Origin values, protects state-changing requests against cross-site request forgery, and does not enable permissive CORS. Loopback binding alone is not authentication; the concrete local-session/bootstrap mechanism remains a plan decision.
- API paths and operation names are allow-listed. There is no generic command, arbitrary-path, or database endpoint. The browser receives only validated response/event payloads, and secrets remain backend-owned.
- Browser projections are not authoritative state. Optimistic UI changes follow UI-007: persistence or request failure must roll back or display an error.

## Component map and module ownership

| Ownership area | Module IDs | Local-backend responsibility |
|---|---|---|
| Runtime and capability | MOD-01 | Discovery, registration, capability and runtime evidence |
| Agent configuration | MOD-02 | Agent profiles and immutable run snapshots |
| Projects/workspaces | MOD-03 | Project identity, workspace scope and canonical path policy |
| Tasks/acceptance/dependencies | MOD-04 | Task state, DAG dependencies and acceptance evidence |
| Sessions | MOD-05 | Runtime session lifecycle and session-specific state |
| Collaboration | MOD-06 | Messages and structured handoffs |
| Workflow orchestration | MOD-07 | Workflow definitions, runs, nodes, attempts and scheduler |
| Observability | MOD-08 | Timeline and owner-sourced projections/event delivery |
| Permissions/approval | MOD-09 | Authorization, approval binding, audit and enforcement |
| Skills/tools | MOD-10 | P1 registration and assignment boundary |
| MCP | MOD-11 | P1 registration and permission boundary |
| Usage | MOD-12 | P0 usage provenance; P1 grouping/budgets |
| Memory/context | MOD-13 | P1 source-labeled context boundary |
| Artifacts/files | MOD-14 | Artifact provenance and workspace/file state |
| UI experience | MOD-15 | Browser routes, forms, API/event-stream consumption; no business ownership |
| Reliability/recovery | MOD-16 | Persistence startup/recovery mechanics; never redefines owner state |

Cross-module state is changed only through the owning application use case or an explicitly shared contract. One module must not mutate another module's entity state through hidden side effects.

## Browser API and event flow

1. The browser sends a named, same-origin HTTP API operation as JSON, with stable `commandId` and `correlationId` where applicable.
2. The backend validates request shape, Host/Origin, session/CSRF protections, authorization, workspace scope, and required approval before dispatch.
3. An application use case coordinates domain services and one transactional persistence boundary.
4. The backend commits state and related append-only events/audit records before publishing UI events.
5. The browser consumes validated responses and a server-to-browser event stream. MOD-08 owns projections, while entity modules own state semantics.

Commands with side effects preserve idempotency/reconciliation behavior across browser retries. An unknown outcome is not blindly retried when the operation may have taken effect. Event delivery does not itself prove a transition succeeded: only committed owner state and its evidence do. Reconnect/replay deduplicates by `eventId` and reconciles from persisted owner state without rolling it backward or fabricating completion.

The exact HTTP envelope, status/error mapping, and event transport (SSE or another browser-supported option) remain implementation-plan decisions. The transport must support the required reconnect, replay/deduplication, and output backpressure behavior.

## Startup, recovery, and shutdown

- Startup initializes configuration and logging, opens SQLite in the backend, runs versioned migrations, validates persisted state, then performs recovery reconciliation before accepting new run dispatch.
- MOD-16 does not mark tasks or runs completed from missing evidence. It exposes unknown, disconnected, interrupted, or user-action-required states based on owner evidence.
- Recovered runs remain non-running until the owner module and runtime adapter verify reconnectable state. Auto-resume is permitted only for a preidentified step already classified as safe-resume by MOD-16; otherwise the system requires explicit user decision before dispatch.
- Shutdown rejects new API commands, stops accepting work, requests runtime shutdown according to adapter evidence, and closes SQLite only after queued persistence commits finish.
- Browser disconnect is not proof of process stop. Crash recovery is based on committed state/events, not on UI assumptions or terminal text.
- A user starts the local service using a platform-appropriate launcher or command. The service may open the default browser; it must not silently run as a network server or broader-reachability daemon.

## Runtime adapter boundary

Runtime adapters implement the shared `RuntimeAdapter` contract in [contracts.md](contracts.md). Only the local backend accesses runtime processes. Runtime discovery and capabilities may be unknown or unsupported; never convert them to success.

- Claude Code CLI and Gemini CLI are MVP runtime candidates only when installed/configured and accepted by capability checks.
- Runtime-specific start/output/stop behavior is adapter-owned.
- Discovery/registration and capability checks do not imply any P1 capability.
- Process transport is not selected by this document. The plan must decide PTY/interactive input, process-tree stop semantics, and transport details. A shell-string process API is not an approved implementation transport; an adapter-specific no-shell spawn mechanism is the design direction.

## SQLite and persistence ownership

SQLite is opened and used only by the local backend. Migrations are versioned and run before normal run dispatch. State owners and append-only event/audit data commit in one transaction where they belong to the same command outcome. Browser event publication happens after commit.

The SQLite driver, migration mechanism, event-loop offload approach, data location, backup/export policy, retention policy, and credential storage are implementation-plan decisions. Encryption/keychain needs and application-secret policy are plan decisions, not inferred here. Requirements exclude reporting an unverified usage or completion as success.

## Security and workspace invariants

- The workspace guard canonicalizes paths and checks scope/symlinks/accessibility before file or process actions.
- In-workspace access may be granted; destructive or out-of-workspace actions require an explicit approval bound to action, target, scope, and run.
- Permission is decided before execution. Approval persistence and action success are separate evidence; a saved approval never proves the action succeeded.
- The browser cannot freely execute commands or choose arbitrary files/process capabilities. No generic command, path, or database API is exposed.
- Secrets remain outside browser payloads, URLs, events, and unneeded logs; the application must not expose plaintext credentials in `DomainEvent` payloads.
- The service binds to loopback only, validates Host/Origin, protects state-changing requests, and does not enable permissive CORS. It is not exposed through LAN binding, reverse proxy, port-forward, or tunnel in MVP.

## Local deployment and targets

The service bundles the browser assets and backend release and serves both from one origin on the user's machine. The architecture targets Ubuntu/Linux and Windows first; it does not introduce a hosted service, LAN access, or remote workspace execution.

Linux and Windows launcher/command, runtime packaging, install/update path, executable discovery, process shutdown, logging location, and app-data directory conventions must be part of the implementation plan. macOS may be considered later and is not an MVP target. Packaged runtimes must not assume a terminal is installed or a shell can be reached, and must not bundle a claimed runtime capability. Agent OS requires separately installed/configured supported CLI runtimes unless a later plan explicitly selects and verifies another distribution model.

## Future directory convention

Use the approved webapp design's future directory convention consistently:

```text
src/
  client/
    app/
    routes/
    features/
    components/
  server/
    bootstrap/
    http/
    application/
    domain/
      runtime/ agents/ projects/ tasks/ sessions/
      collaboration/ orchestration/ observability/ permissions/
      tools/ mcp/ usage/ memory/ artifacts/ reliability/
    infrastructure/
      sqlite/ runtime-adapters/ filesystem/ logging/
  shared/
    contracts/
    schemas/
    errors/
tests/
  unit/
  integration/
  e2e/
```

This is a future code organization convention, not a claim that application code currently exists. It does not require a separate package/deployable process for each module.

## Plan decisions explicitly deferred

The following remain plan decisions, not architecture selections:

- SQLite driver, migration library, and database-thread/worker strategy.
- React framework/router/state library and CSS/component library.
- Schema-validation library, HTTP framework/route conventions, JSON schema validation, and exact API envelope/status mapping.
- SSE versus another browser-supported event transport, based on output volume, backpressure, reconnect, and replay requirements.
- Local-session/bootstrap credential flow and threat model for localhost requests.
- Runtime CLI invocation details and process transport/PTY/interactive input.
- Process-tree stop policy on Linux and Windows.
- Credential/OS-keychain mechanism and secret storage.
- Output buffer, event retention, pagination, backup/export, logging, and update mechanisms.
- Startup/stop lifecycle, browser launch, and crash recovery behavior.
