# MOD-02 — Agent Registry Technical Design

## 1. Requirement/source mapping

- Primary: FR-009, FR-010, FR-011, FR-012; P0.
- P1 future: FR-013, FR-014 (templates, skills/tools).
- MOD requirements: AG-001–AG-009.
- SC: SC-001, SC-006.
- Source authority: `docs/spec.md`, `docs/modules/02-agent-registry.md`, approved technical design and `docs/design/contracts.md`.

## 2. Components/files

- `src/server/domain/agents/` — active configuration, immutable snapshot and lifecycle validation.
- `src/server/application/agents/` — create/edit/copy/enable/disable/delete use cases.
- `src/server/http/` — named, allow-listed same-origin API operations for agent commands.
- `src/client/features/agents/` — browser presentation and API/event consumption only.
- `src/shared/contracts/` — shared API envelopes and event contracts; MOD-02 retains ownership of its DTO fields.
- MOD-02 consumes runtime capability evidence through backend-owned MOD-01 use cases; it does not read runtime processes directly. SQLite persistence is local-backend-owned.

## 3. Public interfaces

```ts
type AgentId = string;
type AgentLifecycle = "draft" | "active" | "disabled" | "deleted";

type AgentConfig = {
  agentId: AgentId;
  name: string;
  roleDescription: string;
  instructions: string;
  runtimeId: string;
  model?: string;
  defaultProjectId?: string;
  limits?: {
    outputFormat?: string;
  };
  lifecycle: AgentLifecycle;
  createdAt: string;
  updatedAt: string;
};

type AgentSnapshot = {
  snapshotId: string;
  agentId: AgentId;
  createdAt: string;
  lifecycle: "created" | "immutable";
  name: string;
  roleDescription: string;
  instructions: string;
  runtimeId: string;
  model?: string;
  defaultProjectId?: string;
  limits?: {
    outputFormat?: string;
  };
  runtimeEvidence: EvidenceRef[];
};

type AgentCompatibilityRequest = {
  agentId: AgentId;
  runtimeId: string;
  requiredCapabilities: {
    start?: boolean;
    output?: boolean;
    stop?: boolean;
  };
};

type AgentCompatibilityResult = {
  compatible: "compatible" | "incompatible" | "unknown";
  runtimeId: string;
  evidence: EvidenceRef[];
};

type CreateAgentInput = Omit<AgentConfig, "agentId" | "createdAt" | "updatedAt">;
type UpdateAgentInput = {
  agentId: AgentId;
  expectedUpdatedAt: string;
  changes: Partial<Omit<AgentConfig, "agentId" | "createdAt" | "updatedAt">>;
};
```

Run concurrency is owned by MOD-07 and must be explicitly user-confirmed per run; it is not agent configuration.

`AgentSnapshot` is the only run/session copy of agent configuration. `RuntimeId`, projectId and the run reference remain canonical IDs. MOD-02 does not define MOD-07 `Run`, `RunControlOutcome`, `RetryOutcome` or `StartRunInput`.

Named browser API operations include `agent.create`, `agent.update`, `agent.copy`, `agent.enable`, `agent.disable`, `agent.delete` and `agent.compatibility`. Side-effecting requests use `ApiRequest<T>` and use cases return `ApiResult<AgentConfig>` or `ApiResult<AgentCompatibilityResult>`. They emit owner-sourced `DomainEvent<AgentConfig | AgentSnapshot>` records through the backend event publisher. The shared envelope and event fields come from `docs/design/contracts.md`; MOD-02 does not redefine them.

The browser treats `ok: true` as success only after owner state and its evidence have committed. For an unknown outcome it reconciles through the named API using the original `commandId`; event delivery is not proof of persistence. Event transport remains open as specified in `docs/design/contracts.md`.

## 4. State/data/persistence

Configuration lifecycle is draft → active/deleted; active ⇄ disabled; active/disabled → deleted only when history is preserved. A snapshot is created and immediately immutable. Editing creates a new configuration row/value and leaves snapshots unchanged. The local backend owns SQLite transactions for configuration, snapshot and related owner events.

Deletion/copy semantics:

- Copy creates a new `agentId`, independent config and no copied run/session/snapshot history.
- Deletion used by an active session or task/run requires confirmation and leaves historical snapshot rows accessible.
- The deleted state is logical deletion unless policy explicitly permits separate artifact purge.

## 5. Behavior sequence

1. The browser submits a named same-origin `agent.create` or `agent.update` API request.
2. The local backend validates the request and required name, role/instructions where execution is enabled and runtime ID.
3. MOD-02 calls the backend-owned MOD-01 capability use case and resolves compatibility.
4. For supported configuration, the local backend saves active/draft configuration.
5. For unknown or unsupported capability, the local backend rejects or warns as specified; it never alters runtime/model/skill configuration.
6. On run/session start, MOD-02 captures a snapshot plus the runtime/capability evidence that authorized start. Snapshot capture and run/session start records commit together when that module's owner supplies the transaction.
7. The backend returns `ApiResult` only after the owner transaction commits and publishes owner events to the browser. The browser deduplicates events by `eventId`; transport or browser disconnect does not imply a configuration or runtime transition.

## 6. Error/permission/recovery

Stable outcomes include `AGENT_NAME_REQUIRED`, `AGENT_RUNTIME_REQUIRED`, `AGENT_CAPABILITY_UNSUPPORTED`, `AGENT_CAPABILITY_UNKNOWN`, `AGENT_IN_USE_CONFIRMATION_REQUIRED` and `AGENT_DISABLED`.

Disabled or deleted agents cannot start a new run/session. Existing snapshots remain readable and do not imply the snapshot is still active. Runtime removal or capability change makes new-run compatibility unknown/unsupported; old run snapshots stay unchanged.

Agent use in a workspace remains subject to MOD-09; MOD-02 never grants permissions or infers that a model/tool exists. Destructive deletion is a separate approval/use case when required by retained-run policy.

## 7. Test cases

- Create active agent with verified required capabilities: config active and snapshot ready on start.
- Unsupported capability: save rejected or warned exactly from verified evidence; no silent runtime change.
- Unknown capability: no success and no implicit compatibility.
- Edit agent after run: old snapshot unchanged, new config gets a new or later snapshot.
- Disabled agent: new run blocked; existing history remains visible.
- Delete agent referenced by active session/task/run: confirmation required and no history removed.
- Copy agent: new ID, independent config, no run history copied.

## 8. P0/P1/P2 boundary

- P0: CRUD, enable/disable, compatibility, immutable run snapshot and in-use deletion confirmation.
- P1: role templates and skill/tool assignment are deferred; no template or P1 capability is required for MVP.

## 9. Dependencies

- Requires runtime/capability evidence from MOD-01.
- Agent IDs are consumed by MOD-05 sessions and MOD-07 run snapshots.
- Permission and workspace enforcement comes from MOD-09; MOD-02 owns neither approval nor session/run state.
