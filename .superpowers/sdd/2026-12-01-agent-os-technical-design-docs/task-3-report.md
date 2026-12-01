# Task 3 Report — Permission and Reliability Boundaries

## Implementation

Created the MOD-09 and MOD-16 P0 technical design documents:

- `docs/design/modules/09-permissions-approval.md`
- `docs/design/modules/16-reliability-recovery.md`

MOD-09 defines authorization-before-execution, exact approval binding to agent/action/target/canonical scope/run, in-workspace versus destructive-or-out-of-scope behavior, append-only audit semantics, per-run concurrency/retry policy gating, and the separation of approval decision persistence from action success.

MOD-16 defines versioned migration/startup/recovery sequencing, transactional persistence acknowledgement, event deduplication and reconciliation, persisted last-known state, distinct app/runtime/realtime interruption projections, bounded retry/replay behavior, and safe-resume versus user-decision outcomes. It does not mutate the business lifecycles owned by MOD-01/MOD-03/MOD-04/MOD-05/MOD-07/MOD-09.

## Changed files

- Added `docs/design/modules/09-permissions-approval.md`
- Added `docs/design/modules/16-reliability-recovery.md`
- Added this report.

## Validation commands and exact outputs

```text
$ git diff --check
# no output; exit status 0
```

```text
$ python3 - <<'PY'
from pathlib import Path
root=Path('.')
files=[
 root/'docs/design/modules/09-permissions-approval.md',
 root/'docs/design/modules/16-reliability-recovery.md',
]
for f in files:
    text=f.read_text()
    print(f'{f}: {len(text.splitlines())} lines')
print('module_files: PASS')
PY
docs/design/modules/09-permissions-approval.md: 252 lines
docs/design/modules/16-reliability-recovery.md: 289 lines
module_files: PASS
```

```text
$ python3 - <<'PY'
from pathlib import Path
import re
root=Path('.')
shared=(root/'docs/design/contracts.md').read_text()
module_text='\n'.join(p.read_text() for p in (
 root/'docs/design/modules/09-permissions-approval.md',
 root/'docs/design/modules/16-reliability-recovery.md',
))
names={
 'DomainEvent':r'type\s+DomainEvent<T>\s*=',
 'IpcRequest':r'type\s+IpcRequest<T>\s*=',
 'IpcResult':r'type\s+IpcResult<T>\s*=',
 'EvidenceRef':r'type\s+EvidenceRef\s*=',
 'ErrorEnvelope':r'type\s+ErrorEnvelope\s*=',
 'RuntimeAdapter':r'interface\s+RuntimeAdapter\s*\{',
 'WorkflowScheduler':r'interface\s+WorkflowScheduler\s*\{',
}
failed=[]
for name,pattern in names.items():
    sc=len(re.findall(pattern, shared))
    mc=len(re.findall(pattern, module_text))
    print(f'{name}: shared={sc} module={mc}')
    if sc != 1 or mc != 0:
        failed.append(name)
print('contract_name_ownership: PASS' if not failed else f'FAIL: {failed}')
PY
DomainEvent: shared=1 module=0
IpcRequest: shared=1 module=0
IpcResult: shared=1 module=0
EvidenceRef: shared=1 module=0
ErrorEnvelope: shared=1 module=0
RuntimeAdapter: shared=1 module=0
WorkflowScheduler: shared=1 module=0
contract_name_ownership: PASS
```

```text
$ python3 - <<'PY'
from pathlib import Path
mod09=Path('docs/design/modules/09-permissions-approval.md').read_text()
mod16=Path('docs/design/modules/16-reliability-recovery.md').read_text()
checks={
'in_workspace_grant': 'in-workspace' in mod09.lower(),
'destructive_boundary': 'destructive action inside workspace or any action targeting outside scope' in mod09,
'approval_action_separate': 'ApprovalDecisionPersistence' not in mod09 and 'saved approval' in mod09.lower(),
'run_policy_confirmed': 'RUN_POLICY_NOT_CONFIRMED' in mod09 and 'concurrency and retry' in mod09.lower(),
'mod16_not_owner_lifecycle': 'MOD-16 does not own runtime/session/task/run/approval business state.' in mod16,
'unknown_not_success': 'unknown` into success' in mod16 or 'unknown into success' in mod16,
'safe_resume_requires': 'safe_to_resume` only if evidence' in mod16,
'dedupe_event_id': 'eventId' in mod16 and 'deduplicates exact `eventId`' in mod16,
'p0_boundaries': '- P0:' in mod09 and '- P0:' in mod16,
'disconnect_not_session_lifecycle': 'not MOD-05 session lifecycle states' in mod16,
}
print('\n'.join(f'{k}: {"PASS" if v else "FAIL"}' for k,v in checks.items()))
if not all(checks.values()):
    raise SystemExit(1)
PY
in_workspace_grant: PASS
destructive_boundary: PASS
approval_action_separate: PASS
run_policy_confirmed: PASS
mod16_not_owner_lifecycle: PASS
unknown_not_success: PASS
safe_resume_requires: PASS
dedupe_event_id: PASS
p0_boundaries: PASS
disconnect_not_session_lifecycle: PASS
```

## Self-review

- MOD-09 authorization precedes execution and is bound exactly to agent, action, target, canonical scope and applicable run/action context.
- MOD-03 remains the workspace/symlink evidence owner; MOD-09 does not independently infer canonical scope.
- Destructive in-workspace actions and outside-workspace actions require approval; unverified symlinks/scope remain unknown/blocking.
- Approval persistence, audit persistence and action success are separate states/evidence sources.
- Approval replay and unknown persistence cannot become success, and approval binding changes require reauthorization.
- MOD-16 recovery does not redefine MOD-01/MOD-03/MOD-04/MOD-05/MOD-07 lifecycles.
- Startup migrations and reconciliation precede dispatch; duplicate and out-of-order events do not mutate newer verified state.
- Safe resume is evidence-gated and excludes destructive or approval-pending/unknown actions.
- Per-run concurrency/retry values remain user-confirmed inputs; neither module invents timeout or retry defaults.
- P0/P1/P2 boundaries keep detailed permissions and other future ecosystem behavior out of MVP.

## Concerns

- The implementation plan must later select concrete SQLite/migration tooling, transaction/worker strategy and output pagination limits.
- Concrete approval expiry policy, if introduced, must come from explicit user/configured policy rather than module defaults.
- Real runtime and filesystem behavior remains to be verified in integration/adaptor tests; no implementation or dependency was introduced.
- Existing untracked plan output was left untouched because it is unrelated to this task.
