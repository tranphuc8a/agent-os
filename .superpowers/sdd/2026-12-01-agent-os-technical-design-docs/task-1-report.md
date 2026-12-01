# Task 1 Report — Shared Architecture and Contracts

## Implementation

Created the shared technical foundation in:

- `docs/design/README.md`
- `docs/design/architecture.md`
- `docs/design/contracts.md`

The documentation defines the Electron main/preload/renderer trust boundary, module ownership for MOD-01–MOD-16, startup/shutdown and recovery boundaries, SQLite ownership, Linux/Windows packaging assumptions, deferred plan decisions, and the module-document template.

`contracts.md` owns exactly the shared `DomainEvent<T>`, `IpcRequest<T>`, `IpcResult<T>`, `EvidenceRef`, `ErrorEnvelope`, `RuntimeAdapter`, and `WorkflowScheduler` names. It includes the exact requested IPC and evidence shapes, exact runtime/scheduler method signatures, UUID/UTC rules, correlation/idempotency, state ownership, and transaction/commit-before-publish invariants.

## Tests and outputs

- `git diff --check` passed.
- Relative Markdown links among the three documents and existing source documents resolve; no broken links were found.
- Contract-name validation found one definition for each of `DomainEvent`, `IpcRequest`, `IpcResult`, `EvidenceRef`, `ErrorEnvelope`, `RuntimeAdapter`, and `WorkflowScheduler` in the shared documents.
- Verified source requirements remain linked to `docs/spec.md`, `docs/modules/README.md`, and the approved technical design.
- Inspected the resulting diff and confirmed no application source or dependency changes were made.

## Changed files

- Added `docs/design/README.md`
- Added `docs/design/architecture.md`
- Added `docs/design/contracts.md`

## Self-review

Reviewed the three documents for:

- Renderer prohibition on process, filesystem, and SQLite access.
- Allow-listed typed preload API and no generic IPC exposure.
- Electron main ownership of process, filesystem, SQLite, validation, authorization, and persistence.
- Explicitly deferred SQLite, React, schema-validation, process transport, PTY, process-tree stop, credential, and output/retention decisions.
- Exact shared contract names and method signatures.
- Distinct scheduler pause/run control versus native session pause/control.
- UUID and UTC timestamp rules, evidence-only completion, duplicate event handling, commit-before-publish, and append-only audit/event persistence.
- P0/P1/P2 rules and the required module-document template.

The documents correctly distinguish the design basis from existing implementation. No existing source requirement priority or meaning was changed.

## Concerns

- Linux/Windows process transport, process-tree stop, PTY behavior, SQLite driver/migration mechanism, and credential storage remain intentionally unresolved plan decisions.
- SQLite data location, backup/export, retention, and output limits remain intentionally unresolved.
- Future module designs must preserve the shared name ownership established here and must define module-owned DTO fields only in their own documents.

## Fix Round 1

### Implementation

Amended `docs/design/contracts.md` and `docs/design/architecture.md` to address the fix-round findings:

- Added a concise shared entity map covering required identities, reference fields and lifecycle boundaries for every approved entity family. Detailed module-owned DTO fields remain in future/owning module documents.
- Added explicit per-run user confirmation and explicit user-selected concurrency and retry policy invariants.
- Added explicit safe-resume gating: only a preidentified step classified by MOD-16 as safe-resume may auto-resume; otherwise explicit user decision is required.

### Validation commands and exact outputs

```text
$ git diff --check
# no output; exit status 0
```

```text
$ python3 - <<'PY'
from pathlib import Path
import re
root=Path('/mnt/Study/repositories/agent-os')
files=[root/'docs/design/contracts.md',root/'docs/design/architecture.md']
missing=[]
for f in files:
    text=f.read_text()
    for target in re.findall(r'\[[^\]]*\]\(([^)#]+(?:#[^)]+)?)\)', text):
        clean=target.split('#',1)[0]
        if clean:
            p=(f.parent/clean).resolve()
            if not p.exists(): missing.append((str(f.relative_to(root)),target))
print('live_relative_markdown_links: PASS' if not missing else f'FAIL: {missing}')
PY
live_relative_markdown_links: PASS
```

```text
$ python3 - <<'PY'
from pathlib import Path
import re
root=Path('/mnt/Study/repositories/agent-os')
files=[root/'docs/design/README.md',root/'docs/design/architecture.md',root/'docs/design/contracts.md']
names=['DomainEvent','IpcRequest','IpcResult','EvidenceRef','ErrorEnvelope','RuntimeAdapter','WorkflowScheduler']
patterns={'DomainEvent':r'type\s+DomainEvent<T>\s*=','IpcRequest':r'type\s+IpcRequest<T>\s*=','IpcResult':r'type\s+IpcResult<T>\s*=','EvidenceRef':r'type\s+EvidenceRef\s*=','ErrorEnvelope':r'type\s+ErrorEnvelope\s*=','RuntimeAdapter':r'interface\s+RuntimeAdapter\s*\{','WorkflowScheduler':r'interface\s+WorkflowScheduler\s*\{'}
failed=[]
for name in names:
    count=sum(len(re.findall(patterns[name],f.read_text())) for f in files)
    print(f'{name}: {count}')
    if count!=1: failed.append(name)
print('contract_name_uniqueness: PASS' if not failed else f'FAIL: {failed}')
PY
DomainEvent: 1
IpcRequest: 1
IpcResult: 1
EvidenceRef: 1
ErrorEnvelope: 1
RuntimeAdapter: 1
WorkflowScheduler: 1
contract_name_uniqueness: PASS
```

### Commit and self-review

Changed files:

- `docs/design/contracts.md`
- `docs/design/architecture.md`

Self-review confirmed:

- The entity map adds references and lifecycle boundaries without duplicating module-owned DTO fields.
- The concurrency/retry policy is tied to each run and explicit user confirmation.
- Scheduler pause and native session pause remain distinct.
- Recovered work does not auto-dispatch unless MOD-16 preidentifies and verifies a safe-resume step.
- Existing shared names remain uniquely owned.

## Fix Round 2

### Implementation

Added a compact shared lifecycle state and transition map to `docs/design/contracts.md` for every approved entity family named in technical design §7.3:

- Runtime/CapabilityEvidence
- Agent/AgentSnapshot
- Project/WorkspaceGrant
- Task/Dependency/AcceptanceCriterion
- WorkflowDefinition/Run/RunSnapshot/Node/Attempt
- Session
- Message/Handoff
- Approval/AuditRecord
- Artifact
- UsageRecord
- DomainEvent

The map explicitly lists states and permitted transitions. It preserves immutable agent/run snapshots, terminal-state rules, evidence-only completion, approval versus action success, append-only audit/event behavior, and scheduler/native-session separation. Module-owned DTO fields remain outside this shared map.

### Validation commands and exact outputs

```text
$ git diff --check
# no output; exit status 0
```

```text
$ python3 - <<'PY'
from pathlib import Path
import re
root=Path('/mnt/Study/repositories/agent-os')
files=[root/'docs/design/README.md',root/'docs/design/architecture.md',root/'docs/design/contracts.md']
missing=[]
for f in files:
    text=f.read_text()
    for target in re.findall(r'\[[^\]]*\]\(([^)#]+(?:#[^)]+)?)\)', text):
        clean=target.split('#',1)[0]
        if clean:
            p=(f.parent/clean).resolve()
            if not p.exists(): missing.append((str(f.relative_to(root)),target))
print('live_relative_markdown_links: PASS' if not missing else f'FAIL: {missing}')
PY
live_relative_markdown_links: PASS
```

```text
$ python3 - <<'PY'
from pathlib import Path
import re
root=Path('/mnt/Study/repositories/agent-os')
files=[root/'docs/design/README.md',root/'docs/design/architecture.md',root/'docs/design/contracts.md']
names=['DomainEvent','IpcRequest','IpcResult','EvidenceRef','ErrorEnvelope','RuntimeAdapter','WorkflowScheduler']
patterns={'DomainEvent':r'type\s+DomainEvent<T>\s*=','IpcRequest':r'type\s+IpcRequest<T>\s*=','IpcResult':r'type\s+IpcResult<T>\s*=','EvidenceRef':r'type\s+EvidenceRef\s*=','ErrorEnvelope':r'type\s+ErrorEnvelope\s*=','RuntimeAdapter':r'interface\s+RuntimeAdapter\s*\{','WorkflowScheduler':r'interface\s+WorkflowScheduler\s*\{'}
failed=[]
for name in names:
    count=sum(len(re.findall(patterns[name],f.read_text())) for f in files)
    print(f'{name}: {count}')
    if count != 1: failed.append(name)
print('contract_name_uniqueness: PASS' if not failed else f'FAIL: {failed}')
PY
DomainEvent: 1
IpcRequest: 1
IpcResult: 1
EvidenceRef: 1
ErrorEnvelope: 1
RuntimeAdapter: 1
WorkflowScheduler: 1
contract_name_uniqueness: PASS
```

### Commit and self-review

Changed file:

- `docs/design/contracts.md`

Self-review confirmed:

- Every entity family in the approved §7.3 list has an explicit state list and allowed transitions.
- Workflow run, node and attempt transitions are specified separately, and retry creates a linked attempt.
- Terminal task/run/node/attempt/session/approval/artifact/event states do not transition backward.
- The lifecycle map remains concise and does not invent detailed module DTO fields.
