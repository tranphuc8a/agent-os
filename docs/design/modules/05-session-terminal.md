# MOD-05 — Session & Terminal Technical Design

## 1. Requirement/source mapping

- Primary: FR-004, FR-005, FR-006, FR-007, FR-038, FR-039; P0.
- P1: FR-008 runtime fork/pause/resume only after capability verification.
- MOD requirements: SS-001–SS-009.
- SC: SC-002, SC-003, SC-005, SC-011.
- Source authority: `docs/spec.md`, `docs/modules/05-session-terminal.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

- `src/server/domain/sessions/` — session identity and lifecycle evidence.
- `src/server/application/sessions/` — create, continue, stop, rename and archive use cases.
- `src/server/infrastructure/runtime-adapters/` — local runtime process/output/stop implementation.
- `src/server/http/` — named, allow-listed same-origin API operations for session commands and queries.
- `src/client/features/session-terminal/` — browser presentation and event-stream consumption only.
- `src/shared/contracts/` — shared API envelopes and event contracts; MOD-05 retains ownership of its DTO fields.
- The local backend owns runtime process lifecycle, output collection, workspace/permission checks and SQLite operations. The browser cannot spawn processes, read arbitrary files or access the database.

## 3. Public interfaces

MOD-05 owns these module fields used by the exact shared `RuntimeAdapter` signature:

```ts
type SessionId = string;
type RuntimeSessionHandle = {
  sessionId: SessionId;
  runtimeId: string;
  nativeHandleId: string;
  createdAt: string;
  evidence: EvidenceRef[];
};

type StartSessionInput = {
  sessionId: SessionId;
  runtimeId: string;
  agentId?: string;
  projectId?: string;
  taskId?: string;
  runId?: string;
  correlationId: string;
};

type RuntimeOutputEvent = {
  sessionId: SessionId;
  eventId: string;
  occurredAt: string;
  outputType: "stdout" | "stderr" | "state" | "error";
  sequence?: number;
  payload: {
    text?: string;
    state?: "creating" | "running" | "waiting" | "stopped"
      | "failed" | "cancelled" | "archived";
    errorCode?: string;
  };
};

type StopSessionInput = {
  handle: RuntimeSessionHandle;
  reason: "user_stop" | "run_stop" | "runtime_error" | "shutdown";
  correlationId: string;
};

type RuntimeStopResult = {
  handle: RuntimeSessionHandle;
  lifecycle: "stopped" | "failed" | "unknown";
  stoppedAt?: string;
  evidence: EvidenceRef[];
};

type Session = {
  sessionId: SessionId;
  lifecycle: "creating" | "running" | "waiting" | "stopped"
    | "failed" | "cancelled" | "archived";
  runtimeId: string;
  agentId?: string;
  projectId?: string;
  taskId?: string;
  runId?: string;
  createdAt: string;
  updatedAt: string;
  lastActivityAt?: string;
  outputCursor?: string;
  evidence: EvidenceRef[];
};

type RenameSessionInput = { sessionId: SessionId; name: string };
type CreateSessionInput = Omit<StartSessionInput, "sessionId" | "correlationId">;
```

The adapter contract uses `RuntimeId`, `RuntimeDescriptor`, `RuntimeProbe`, `CapabilityReport`, `StartSessionInput`, `RuntimeSessionHandle`, `RuntimeOutputEvent`, `StopSessionInput` and `RuntimeStopResult` exactly. `RunId` remains a canonical reference only; MOD-05 never defines MOD-07 Run fields.

Named browser API operations include `session.start`, `session.get`, `session.continue`, `session.stop`, `session.rename` and `session.archive`. Side-effecting operations use `ApiRequest<T>`; reads use the same `ApiResult<T>` response envelope. Session output/state events are published from the backend using `DomainEvent<T>`; the shared envelopes/event fields are defined in `docs/design/contracts.md`, not redefined here. The browser treats only committed owner state and verified evidence in an `ApiResult` as command success.

## 4. State/data/persistence

Shared session transitions: creating → running/waiting/failed/cancelled/stopped; running ⇄ waiting only through runtime/owner evidence; running/waiting → stopped/failed/cancelled; stopped/failed/cancelled → archived. `archived` is terminal.

Session state is independent of agent/task/run state. Native runtime stop evidence is separate from scheduler stop outcome. Realtime text or an output string containing a word such as “completed” is never task/run/session completion evidence.

MOD-16 owns connection/recovery projections. A lost realtime connection or unverified runtime/session evidence is projected as `disconnected` or `unknown`; these are recovery-status values, not additional MOD-05 lifecycle states. The UI may combine a recovery projection with the last owner-verified MOD-05 session lifecycle value, but it must not write `disconnected` or `unknown` into that lifecycle.

Output is paginated/cursor bounded. Persistence and UI state use owner eventId/sequence; duplicate output and events are deduplicated.

## 5. Behavior sequence

P0 vertical sequence:

1. MOD-01 discovers/probes runtime and returns verified capability through the local backend.
2. MOD-02 validates agent config and captures an immutable snapshot only when a run/session owner explicitly starts it.
3. MOD-03 validates project/workspace and scope; MOD-04 validates project/task/required dependencies.
4. The browser sends a named same-origin `session.start` API request with `ApiRequest<StartSessionInput>` and stable command/correlation IDs.
5. The local backend checks agent runtime compatibility, baseline `start`, project scope, task association and run confirmation if session belongs to a run.
6. MOD-05 writes/commits `creating`, calls the local `RuntimeAdapter.startSession`, and publishes only after commit.
7. Runtime handle and verified output evidence update `running/waiting/failed`; state output is separate from task/run state.
8. A named `session.stop` API request calls `RuntimeAdapter.stopSession`; the session transitions only by returned stop evidence, not browser disconnect or process text.
9. The backend returns `ApiResult` only after the owner outcome is committed, then publishes owner events. The browser consumes events with `eventId` deduplication and uses `session.get`/owner reconciliation after reconnect or an unknown command outcome.

Browser components receive only allow-listed API results and server-to-browser events and render session state, output, linkages and unavailable actions. Event transport remains open for the implementation plan (SSE or another browser-supported option).

## 6. Error/permission/recovery

Stable outcomes include `SESSION_START_CAPABILITY_UNKNOWN`, `SESSION_START_CAPABILITY_UNSUPPORTED`, `SESSION_RUNTIME_NOT_READY`, `SESSION_START_FAILED`, `SESSION_STOP_FAILED`, `SESSION_STOP_UNKNOWN`, `SESSION_RESUME_UNAVAILABLE`, `SESSION_ARCHIVE_FAILED`, `SESSION_LINK_INVALID`.

`stop` is available only for verified capability. `continue/resume` is P0 only when verified; P1 fork/pause/resume is displayed disabled/unknown until capability evidence exists. Scheduler pause in MOD-07 never implies session pause.

On browser or event-stream disconnect, MOD-16 publishes a disconnected/unknown connection/recovery projection while MOD-05 retains the last owner-verified session lifecycle and evidence. A disconnected browser is not a stop request and does not stop or prove termination of a runtime process. Reconnection reconciles the projection and owner state through the API; it never creates duplicate state events or changes task/run completion and does not add a disconnected or unknown state to MOD-05 session lifecycle.

If a side-effecting session command times out or its response is lost, the browser does not infer failure or success. It reconciles authoritative session state through the named API; replay of the same side effect uses the original `commandId`, so the backend returns the same committed outcome without executing the operation twice. `stop` is shown as successful only with committed stop outcome and runtime/session evidence.

Destructive or out-of-workspace continuation/commands are blocked by MOD-09 approval. MOD-05 has no shell execution interface or default process fallback.

## 7. Test cases

- Unsupported runtime: session start returns unavailable, no fake handle and no session running.
- Unknown start capability: MOD-05 retains owner-verified session lifecycle; MOD-16 exposes an unknown recovery projection if needed, and start remains disabled.
- Verified start/output/stop: session transitions with evidence.
- Verified stop but unknown resume: stop works; resume disabled/limit stated.
- Realtime disconnected: MOD-16 projects disconnected/unknown; the MOD-05 session lifecycle and task/run states remain separate and owner-verified.
- Reconnect with duplicate event: eventId deduplicated and no state rollback.
- Terminal text “completed” without verified runtime state: session output only; task/run not complete.
- Active session stop: native session stop evidence separate from scheduler stop.

## 8. P0/P1/P2 boundary

- P0: create/view/continue where verified/stop/rename/archive; baseline start/output/stop; project/task/agent/run links.
- P1: fork and native pause/resume runtime controls, shown only after capability verification.
- P2: any extra runtime-specific control is out of MVP.

## 9. Dependencies

- MOD-01 capability/runtime evidence.
- MOD-02 agent snapshot.
- MOD-03 workspace scope.
- MOD-04 task links and completion evidence.
- MOD-07 canonical run ID/run controls are separate.
- MOD-09 approval; MOD-08/15 projection and UI; MOD-16 recovery.
