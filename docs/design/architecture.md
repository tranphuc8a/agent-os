# Agent OS Shared Architecture

This document establishes the implementation boundaries for the design basis. It supplements, and does not replace, [the approved technical design](../superpowers/specs/2026-12-01-agent-os-technical-design.md), [product requirements](../spec.md), and [module requirements](../modules/README.md).

## Trust and process boundary

Agent OS uses the selected Electron main/preload/renderer design basis:

- **Renderer** uses React and TypeScript. It owns presentation state, route/view composition, and user intent only. It has no Node integration, no direct process or child-process access, no filesystem access, and no SQLite access.
- **Preload** exposes only named, typed methods and event subscriptions through `contextBridge`. It is an allow-list, not a generic IPC pass-through. It must not expose `ipcRenderer`, `send(channel, payload)`, `require`, `fs`, `child_process`, SQLite handles, or secret-bearing configuration.
- **Electron main** is the trust boundary. It validates IPC payloads at runtime, authorizes use cases, owns domain/application services, spawn lifecycle, filesystem operations, runtime adapters, workspace guard, secrets handled by the application, SQLite, migrations, event publication, and recovery.
- **Application/domain/infrastructure layers** remain separable inside main. Application use cases coordinate domain modules and transactions; domain modules enforce entity semantics; infrastructure adapts SQLite, processes, filesystem and runtime CLI behavior.
- The renderer receives only validated, typed response/event payloads. Optimistic UI changes follow UI-007: persist failure or IPC failure must roll back or display an error.

Electron defaults for the implementation plan are `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true` where compatible; a restrictive CSP is required. These are security invariants, not a claim that any implementation currently exists.

## Component map and module ownership

| Ownership area | Module IDs | Main-process responsibility |
|---|---|---|
| Runtime and capability | MOD-01 | Discovery, registration, capability and runtime evidence |
| Agent configuration | MOD-02 | Agent profiles and immutable run snapshots |
| Projects/workspaces | MOD-03 | Project identity, workspace scope and canonical path policy |
| Tasks/acceptance/dependencies | MOD-04 | Task state, DAG dependencies and acceptance evidence |
| Sessions | MOD-05 | Runtime session lifecycle and session-specific state |
| Collaboration | MOD-06 | Messages and structured handoffs |
| Workflow orchestration | MOD-07 | Workflow definitions, runs, nodes, attempts and scheduler |
| Observability | MOD-08 | Timeline and owner-sourced projections/subscriptions |
| Permissions/approval | MOD-09 | Authorization, approval binding, audit and enforcement |
| Skills/tools | MOD-10 | P1 registration and assignment boundary |
| MCP | MOD-11 | P1 registration and permission boundary |
| Usage | MOD-12 | P0 usage provenance; P1 grouping/budgets |
| Memory/context | MOD-13 | P1 source-labeled context boundary |
| Artifacts/files | MOD-14 | Artifact provenance and workspace/file state |
| UI experience | MOD-15 | Preload consumption and renderer composition; no business ownership |
| Reliability/recovery | MOD-16 | Persistence startup/recovery mechanics; never redefines owner state |

Cross-module state is changed only through the owning application use case or an explicitly shared contract. One module must not mutate another module's entity state through hidden side effects.

## Application flow

1. Renderer calls one allow-listed preload method.
2. Preload serializes a typed `IpcRequest<T>` with `commandId` and `correlationId`.
3. Main IPC handler validates payload shape and authorization.
4. Application use case coordinates domain services and one transactional persistence boundary.
5. Main commits state and related append-only events/audit records before publishing UI events.
6. Preload subscription delivers events or an `IpcResult<T>`; MOD-08 owns projections, while entity modules own state semantics.

Startup and shutdown:

- Startup initializes configuration and logging, opens SQLite only in main, runs versioned migrations, validates persisted state, then performs recovery reconciliation.
- MOD-16 does not mark tasks or runs completed from missing evidence. It exposes unknown, disconnected, interrupted or user-action-required states based on owner evidence.
- Recovered runs remain non-running until the owner module and runtime adapter verify reconnectable state. Auto-resume is permitted only for a preidentified step already classified as safe-resume by MOD-16; otherwise the system requires explicit user decision before dispatch.
- Shutdown rejects new IPC commands, stops accepting work, requests runtime shutdown according to adapter evidence and closes SQLite only after queued persistence commits finish.
- Crash recovery is based on committed state/events, not on UI assumptions or terminal text.

## Runtime adapter boundary

Runtime adapters implement the shared `RuntimeAdapter` contract in [contracts.md](contracts.md). Only main accesses the runtime process. Runtime discovery and capabilities may be unknown or unsupported; never convert them to success.

- Claude Code CLI and Gemini CLI are MVP runtime candidates only when installed/configured and accepted by capability checks.
- Runtime-specific start/output/stop behavior is adapter-owned.
- Discovery/registration and capability checks do not imply any P1 capability.
- Process transport is not selected by this document. The plan must decide PTY/interactive input, process-tree stop semantics, and transport details. A shell-string process API is not an approved implementation transport; an adapter-specific no-shell spawn mechanism is the design direction.

## SQLite and persistence ownership

SQLite is opened and used only by Electron main. Migrations are versioned and run before normal run dispatch. State owners and append-only event/audit data commit in one transaction where they belong to the same command outcome. UI publication happens after commit.

The SQLite driver, migration mechanism, event-loop offload approach, data location, backup/export policy, retention policy and credential storage are implementation plan decisions. Encryption/keychain needs and application-secret policy are plan decisions, not inferred here. Requirements exclude reporting an unverified usage or completion as success.

## Security and workspace invariants

- The workspace guard canonicalizes paths and checks scope/symlinks/accessibility before file or process actions.
- In-workspace access may be granted; destructive or out-of-workspace actions require an explicit approval bound to action, target, scope and run.
- Permission is decided before execution. Approval persistence and action success are separate evidence; a saved approval never proves the action succeeded.
- The renderer cannot freely execute shell commands or choose arbitrary files/process capabilities.
- Secrets remain outside renderer payloads and unneeded logs; the application must not expose plaintext credentials in DomainEvent payloads.

## Packaging assumptions

The design targets Ubuntu/Linux and Windows desktop packaging. Linux and Windows build/install paths, signing/notarization policy, executable discovery, process shutdown, and app-data directory conventions must be part of the implementation plan.

macOS may be considered later and is not an MVP packaging target. Packaged runtimes must not assume a terminal is installed or a shell can be reached. Packaging must include data migration/recovery startup and must not bundle a claimed runtime capability.

## Plan decisions explicitly deferred

The following remain plan decisions, not architecture selections:

- SQLite driver, migration library, and database-thread/worker strategy.
- React framework/router/state library and CSS/component library.
- Schema-validation library and IPC transport library/mechanism.
- Runtime CLI invocation details and process transport/PTY/interactive input.
- Process-tree stop policy on Linux and Windows.
- Credential/OS-keychain mechanism and secret storage.
- Output buffer, event retention, pagination, backup/export and update mechanisms.
