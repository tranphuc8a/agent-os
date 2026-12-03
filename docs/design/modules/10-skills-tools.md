# MOD-10 — Skills & Tools Technical Design

## 1. Requirement/source mapping

- **MOD-10; P1.** Source: [module requirements](../../modules/10-skills-tools.md), FR-014, FR-042, FR-053.
- P1 only: registry lifecycle, import/register, enable/disable, assignment, compatibility checks, invocation, timeout and tool failure presentation.
- Not an MVP acceptance boundary. The module is a future extension owner; it must not add a P0 capability, automatically expose a tool, or imply that a registered resource is executable.
- Related source priority remains P1 in [product requirements](../../spec.md) and [module requirements](../../modules/README.md).

## 2. Components/files

Future implementation locations, not currently scaffolded:

- `src/server/domain/tools/skill-tool-registry.ts` — future registry records and validation.
- `src/server/domain/tools/tool-assignment.ts` — future agent/project/workflow assignment references.
- `src/server/application/tools/tool-use-cases.ts` — future import, enable/disable, discovery and assignment commands.
- `src/server/infrastructure/tools/` — future runtime or executable adapters; must not be considered capable until evidence is verified.
- `src/server/http/tool-handlers.ts` — future named, allow-listed same-origin API operations.
- `src/client/features/skills-tools/` — future browser presentation and API/event consumption only.

MOD-10 owns future skill/tool registry and assignment definitions. MOD-02 owns agent identity and agent assignment/snapshot semantics, MOD-07 owns run identity and run policy, MOD-09 owns permission/approval, and MOD-16 owns persistence/recovery mechanics.

## 3. Public interfaces

MOD-10 is future-only. It may define the following module-owned DTO fields, but no implementation may claim them available before this module is implemented:

```ts
type SkillToolId = string;
type SkillToolSecretRef = {
  secretRefId: string;
  purpose: string;
};

type SkillToolRegistration = {
  skillToolId: SkillToolId;
  kind: "skill" | "tool";
  name: string;
  source: string;
  sourceMetadata: Record<string, string>;
  version?: string;
  compatibilityEvidence: EvidenceRef[];
  lifecycle: "draft" | "available" | "enabled" | "disabled"
    | "unsupported" | "unknown" | "error";
  secretRefs: SkillToolSecretRef[];
};

type SkillToolAssignment = {
  assignmentId: string;
  skillToolId: SkillToolId;
  targetType: "agent" | "project" | "workflow";
  targetId: string;
  lifecycle: "granted" | "revoked" | "pending" | "unknown";
  source: string;
  evidence: EvidenceRef[];
  correlationId: string;
};

type ToolInvocation = {
  invocationId: string;
  skillToolId: SkillToolId;
  assignmentId?: string;
  runId?: string;
  taskId?: string;
  sessionId?: string;
  lifecycle: "invoking" | "succeeded" | "failed" | "timeout"
    | "awaiting approval" | "unknown";
  timeoutEvidence?: EvidenceRef[];
  resultEvidence: EvidenceRef[];
  secretRefs: SkillToolSecretRef[];
  correlationId: string;
};
```

These interfaces reuse `ApiRequest<T>`, `ApiResult<T>`, `DomainEvent<T>`, `EvidenceRef`, `ErrorEnvelope`, and canonical entity IDs from [shared contracts](../contracts.md). They do not redefine MOD-07 `Run` fields or any canonical Run/Session/Task/Agent DTO.

Named browser API operations include `skills-tools.register`, `skills-tools.assignment.set`, `skills-tools.invoke`, `skills-tools.get` and `skills-tools.list`. Side-effecting operations use `ApiRequest<T>` and return `ApiResult<T>`; read operations use `ApiResult<T>`. All browser inputs are untrusted and are validated and authorized by `src/server` before dispatch. The browser UI receives opaque secret references and evidence only, never secret values or local integration capabilities.

## 4. State/data/persistence

- Future registry lifecycle: `draft`, `available`, `enabled`, `disabled`, `unsupported`, `unknown`, `error`.
- Future tool invocation lifecycle: `invoking`, `succeeded`, `failed`, `timeout`, `awaiting approval`, `unknown`.
- Registry evidence is owner-sourced and timestamped. Compatibility unknown or unsupported is not promoted to available or executable.
- Assignment changes create future assignment records and do not mutate an existing run snapshot. A run references canonical `RunId` and the relevant immutable assignment snapshot owned by MOD-02/MOD-07; MOD-10 does not add run capability fields.
- Secret values are never stored in `sourceMetadata`, registration DTO fields, assignment DTO fields, invocation payloads, events, UI state or logs. Future secrets use opaque `SkillToolSecretRef` values only.
- Concrete secret storage, OS keychain/encryption policy and secret rotation are deferred and must not be claimed in this design.

## 5. Future behavior sequence

1. A user registers or imports a skill/tool with source and metadata. The record remains `draft` until validation and runtime compatibility evidence exist.
2. The future implementation validates schema, source, and MOD-01 runtime capability evidence. Unsupported or unknown capability is not enabled.
3. The user enables or assigns the resource. MOD-02 owns whether that assignment belongs to agent configuration; project/workflow/agent context is stored by its canonical target ID.
4. Before invocation in a run, MOD-10 verifies the assignment, runtime capability, and MOD-09 permission/approval binding. The invocation references the canonical `runId`, `taskId`, and `sessionId` only when the corresponding owner context exists.
5. Invocation progress, timeout, result or failure is committed with EvidenceRefs and correlation IDs. Successful tool evidence is required to label `succeeded`; it is never inferred from invocation output text.
6. Assignment changes affect later runs or selections only. MOD-16 restores records without rewriting prior invocation or snapshot evidence.

## 6. Error/permission/recovery

- Invalid import/schema: future `TOOL_REGISTRATION_INVALID`, no enablement.
- Unknown/unsupported runtime capability: `TOOL_CAPABILITY_UNKNOWN` or `TOOL_CAPABILITY_UNSUPPORTED`; invocation unavailable.
- Missing permission or approval: `TOOL_PERMISSION_DENIED`, `TOOL_APPROVAL_REQUIRED`, or `TOOL_APPROVAL_PENDING`; no execution.
- Timeout: `TOOL_TIMEOUT`, preserving result evidence and not changing the lifecycle to success.
- Invocation failure: `TOOL_INVOCATION_FAILED` or stable source-specific error; retry creates a new attempt only under MOD-07/MOD-16 policy.
- Recovery must not replay a tool action unless the action is proven safe and replayable; destructive/out-of-workspace tools require approval again when binding or scope changed.
- Any secret reference that cannot be resolved leaves the tool unavailable. It does not expose or substitute a secret value.

## 7. Test cases

| Case | Expected result | Requirements |
|---|---|---|
| P1 module is not implemented | UI exposes no enabled registry or executable tool claim | FR-053 |
| Valid registration is imported | Record keeps source metadata and becomes available only after compatibility evidence | FR-053 |
| Runtime capability is unknown | Tool remains unavailable/unknown; no invocation | FR-014, FR-053 |
| Assignment lacks permission | Invocation blocked or approval request created; no execution | FR-042 |
| Invocation times out | Lifecycle is timeout, evidence preserved, success not inferred | FR-058 |
| Secret configuration is displayed | Only opaque secret reference metadata appears; raw value absent | FR-042, FR-053 |
| Recovery replays a committed invocation record | No duplicate action; replay returns existing evidence or unknown/blocked outcome | FR-056, FR-058 |
| Assignment changes after run start | Historical run snapshot remains unchanged | FR-014 |

## 8. Priority boundary

The entire MOD-10 behavior in this document is P1 and deferred until implemented. No skill/tool registry, assignment, invocation or compatibility claim enters MVP acceptance.

## 9. Dependencies

- MOD-02 for agent identity/configuration/snapshot.
- MOD-07 for canonical `RunId` attribution and retry/run policy.
- MOD-09 for permission and approval enforcement.
- MOD-01 for runtime capability evidence, MOD-05 for session context, MOD-08 for display, and MOD-16 for persistence/recovery.
- [Shared contracts](../contracts.md) own envelopes, evidence, errors, IDs and lifecycle invariants.
