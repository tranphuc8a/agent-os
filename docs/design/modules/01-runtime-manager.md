# MOD-01 — Runtime Manager Technical Design

## 1. Requirement/source mapping

- Primary: FR-001, FR-002, FR-003; P0.
- Cross-module: FR-012 (MOD-02 compatibility), FR-004/FR-038 (MOD-05 capability), FR-058/FR-060 (MOD-16 recovery).
- SC: SC-001, SC-011.
- MOD requirements: RM-001–RM-008.
- Source authority: `docs/spec.md`, `docs/modules/01-runtime-manager.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

- `src/main/domain/runtime/` — registration, runtime state and capability evidence ownership.
- `src/main/application/runtime/` — discovery, probe, capability and registration use cases.
- `src/main/infrastructure/runtime-adapters/` — adapter implementations and fake adapters.
- `src/main/ipc/` — allow-listed runtime commands.
- The renderer only receives `IpcResult` responses and owner-sourced projections; it never spawns or probes a runtime.

## 3. Public interfaces

MOD-01 owns the runtime DTO fields below. These types are used by the exact `RuntimeAdapter` signature in `docs/design/contracts.md`.

```ts
type RuntimeId = string;
type RuntimeLifecycle =
  | "unregistered" | "registered" | "discovered" | "ready"
  | "unready" | "not_installed" | "authentication_required"
  | "unknown" | "error" | "disabled";
type CapabilityState = "supported" | "unsupported" | "unknown";

type RuntimeDescriptor = {
  runtimeId: RuntimeId;
  name: string;
  executablePath?: string;
  installedVersion?: string;
  lifecycle: RuntimeLifecycle;
  source: "discovered" | "manual";
  checkedAt: string;
  evidence: EvidenceRef[];
};

type RuntimeProbe = {
  runtimeId: RuntimeId;
  lifecycle: RuntimeLifecycle;
  executablePath?: string;
  installedVersion?: string;
  authenticationState: "valid" | "required" | "expired" | "unknown";
  checkedAt: string;
  evidence: EvidenceRef[];
};

type CapabilityReport = {
  runtimeId: RuntimeId;
  checkedAt: string;
  capabilities: {
    start: CapabilityState;
    output: CapabilityState;
    stop: CapabilityState;
  };
  evidence: EvidenceRef[];
};
```

Every evidence source and timestamp is owner-produced. `evidence: []` or an unknown/pending status never means supported. `Lifecycle` is persisted by MOD-01; runtime capability state is independently verified and never inferred from the runtime name or executable detection.

Named use cases:

- `RuntimeDiscoverRequest` / `RuntimeRegisterRequest`: payload contains a discovery request or manual executable path/source metadata.
- `RuntimeProbeRequest`: `{ runtimeId: RuntimeId }`.
- `RuntimeCapabilitiesRequest`: `{ runtimeId: RuntimeId }`.
- Responses use `IpcResult<RuntimeDescriptor[] | RuntimeDescriptor | RuntimeProbe | CapabilityReport>`.

The exact `IpcRequest<T>`, `IpcResult<T>`, `EvidenceRef`, `DomainEvent<T>` and `ErrorEnvelope` forms are consumed from `docs/design/contracts.md`; MOD-01 does not redefine them.

## 4. State/data/persistence

MOD-01 owns runtime identity and `CapabilityEvidence`. Discovery creates or updates a runtime registration; registration edit preserves prior evidence and probe timestamps. State and append-only evidence events are committed in the same SQLite transaction.

Supported baseline:

- `start`, `output`, `stop` are checked independently.
- A capability may be `supported` only with verified evidence for that capability.
- `unknown` means no verified result; `unsupported` means verified non-support. A connection or probe failure does not change a capability to unsupported.

The lifecycle follows the shared map: unregistered → discovered/registered; discovered/registered → ready/unready; ready/unready may change after probe; unknown/unsupported capability cannot yield a ready start action.

## 5. Behavior sequence

1. Preload sends an allow-listed `IpcRequest` to discover or manually register.
2. Main validates the payload and command idempotency, discovers or records the executable, and runs only explicitly implemented checks.
3. MOD-01 commits runtime state/evidence and emits owner-sourced `DomainEvent` records.
4. Main calls probe/capability checks and stores verified/pending/unknown evidence.
5. Preload/main return an `IpcResult` containing descriptors or error evidence. Unknown runtime capability remains unavailable in renderer state.

Sequence for unsupported runtime:

- `discover/register → probe → capability report`
- Probe may return `unknown/error/authentication_required`.
- Main does not call `RuntimeAdapter.startSession`; MOD-05 disables start and presents the missing evidence/next action.

## 6. Error/permission/recovery

Stable outcomes include `RUNTIME_NOT_INSTALLED`, `RUNTIME_PATH_NOT_FOUND`, `RUNTIME_AUTH_REQUIRED`, `RUNTIME_PROBE_FAILED`, `RUNTIME_CAPABILITY_UNKNOWN`, `RUNTIME_ACCESS_DENIED` and `RUNTIME_EVENT_CONFLICT`.

Errors use `ErrorEnvelope` and include correlation ID. A missing executable or permission is not retryable for the same unchanged input unless access or registration changes. Credential handling and OS keychain remain plan decisions.

On reconnect/restart, MOD-01 re-probes before claiming ready. Existing unknown/pending evidence is not silently converted to supported. Claude/Gemini support requires installed/configured runtime plus verified baseline evidence; the product does not bundle or install a runtime.

## 7. Test cases

- Discovery of Claude/Gemini installed and authenticated: descriptor ready and baseline capability verified.
- Gemini not installed: not-installed evidence; no install attempt and no success result.
- Executable present but authentication unknown: capability remains unknown and start unavailable.
- Manual path missing: error/unknown with path context and retry action.
- Probe failure: each failed capability remains unknown, not unsupported.
- Unsupported runtime start requested: no adapter start call; unavailable result with evidence.
- Repeated discovery command ID: same committed outcome/evidence, no duplicate registration.

## 8. P0/P1/P2 boundary

- P0: discovery/manual registration, verified version/path when available, baseline capability, no-install/error behavior and evidence history.
- P1/P2: runtime-specific capabilities and ecosystem additions only after explicit verification. MOD-01 never advertises P1 capability in MVP.

## 9. Dependencies

- Consumes shared contracts and the MOD-09 approval boundary only when changing executable/path scope requires policy; runtime installation remains out of scope.
- Collaborates with MOD-02 for compatibility, MOD-05 for sessions and MOD-16 for recovery.
- Excludes secret storage, PTY/transport implementation, process-tree stopping and runtime package installation; these are plan decisions.
