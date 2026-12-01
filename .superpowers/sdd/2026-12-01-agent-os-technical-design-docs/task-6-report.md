# Task 6 — MOD-10–MOD-13 Report

## Changed files

- Added `docs/design/modules/10-skills-tools.md`
- Added `docs/design/modules/11-mcp-manager.md`
- Added `docs/design/modules/12-usage-analytics.md`
- Added `docs/design/modules/13-memory-context.md`

No application code or dependencies were changed.

## Validation commands and outputs

```text
$ git diff --stat
<No tracked diff; the four module documents were newly untracked>

$ git diff --check
<Passed before staging; no tracked changes were present>

$ rg -n "TODO|TBD|FIXME|NEEDS CLARIFICATION|prompt" docs/design/modules/{10-skills-tools,11-mcp-manager,12-usage-analytics,13-memory-context}.md
<No matches>

$ rg -n "MOD-10|MOD-11|MOD-12|MOD-13|FR-049|FR-050|FR-051|FR-052|FR-053|FR-054|FR-055|reported|estimated|unavailable" docs/design/modules/{10-skills-tools,11-mcp-manager,12-usage-analytics,13-memory-context}.md | wc -l
72
```

Before commit, staged validation is repeated:

```text
$ git add docs/design/modules/10-skills-tools.md docs/design/modules/11-mcp-manager.md docs/design/modules/12-usage-analytics.md docs/design/modules/13-memory-context.md
$ git diff --cached --check
<Pass>

$ git diff --cached --stat
docs/design/modules/10-skills-tools.md   | 123 lines
docs/design/modules/11-mcp-manager.md   | 119 lines
docs/design/modules/12-usage-analytics.md | 132 lines
docs/design/modules/13-memory-context.md | 126 lines
```

Additional review checks require no P1 function to be presented as MVP behavior and no plaintext secret fields or usage zero/unavailable conflation.

## Self-review

- MOD-10 and MOD-11 are explicitly P1/future-only. Their registration, assignment, invocation and MCP discovery interfaces remain unavailable until implemented.
- Secret values are excluded from design fields, events, UI/log payload examples and registration metadata; only opaque secret references are specified.
- MOD-12 implementation detail distinguishes `reported`, `estimated`, and `unavailable`. Missing data is unavailable, estimates disclose methodology/confidence when known and are not official, and conflicting records remain separate.
- MOD-12 P1 grouping and budgets are deferred. P0 usage captures source, unit/type, timestamp, confidence/classification and canonical entity links.
- MOD-13 is P1-only. It defines source-labeled selection, recency/conflict, permission, omitted-source reasons and budget-configuration boundaries without claiming a memory source or automatic memory capability.
- Cross-module attribution uses canonical `RunId` references only in MOD-12 and MOD-13. MOD-10 and MOD-11 also reference canonical run/task/session IDs without redefining MOD-07 `Run` DTO fields.
- Shared envelopes, evidence, errors, identity and lifecycle terminology are referenced from `docs/design/contracts.md`.
- No content claims verified tool, MCP, usage or memory capability where evidence is absent.

## Concerns

- Concrete secret storage policy remains intentionally deferred as required; implementation must later choose a verified keychain/encryption policy rather than adding a plaintext design field.
- Runtime/provider estimate methodology and cost units are intentionally not invented. The implementation can only derive estimates when evidence supports a disclosed method.
- Future MCP transport, discovery caching, memory retrieval and context-budget algorithms are intentionally left to later implementation plans.

## Fix round 1 validation

The Important timestamp finding was fixed in `docs/design/modules/12-usage-analytics.md` only. The design now distinguishes provider/runtime `source.observedAt`, evidenced usage `occurredAt`, and pre-transaction ingestion `receivedAt`. `receivedAt` is persisted atomically with the usage record and owner event; persistence `confirmed` is emitted only after commit.

Commands and outputs:

```text
$ git diff --check
<Pass: no whitespace errors>

$ python3 - <<'PY'
from pathlib import Path
p = Path("docs/design/modules/12-usage-analytics.md")
s = p.read_text()
assert "receivedAt" in s
assert "source.observedAt" in s
assert "occurredAt" in s
assert "captured by MOD-12 before the SQLite transaction" in s
assert "atomically persists" in s
assert "confirmed" in s and "only after the commit succeeds" in s
assert "recordedAt" in s and "set only after commit" not in s
print("PASS: timestamp meanings and transaction acknowledgement are consistent")
PY
PASS: timestamp meanings and transaction acknowledgement are consistent

$ rg -n "recordedAt|receivedAt|observedAt|occurredAt|post-commit|atomically persists|confirmed" docs/design/modules/12-usage-analytics.md
32:  observedAt: string;
53:  occurredAt: string;
54:  receivedAt: string;
64:- `source.observedAt` is the provider/runtime-reported observation time.
65:- `occurredAt` identifies the usage period or usage event time when the provider supplies or the owner context establishes it; it must not be invented from ingestion.
66:- `receivedAt` is captured by MOD-12 before the SQLite transaction and is the ingestion time that is persisted atomically with the usage record and owner event.
68:No `recordedAt` field is added after commit. Persistence `confirmed` is returned only after the transaction commits; it does not mean that a post-commit timestamp was written in that transaction.
104:4. Before starting the transaction, MOD-12 captures `receivedAt` in UTC. MOD-12 then atomically persists the usage record and owner `DomainEvent<T>` with `receivedAt`, the correlation/run/session context and other evidence. It returns persistence `confirmed` only after the commit succeeds. It does not perform a follow-up timestamp update or claim that a post-commit timestamp was included in the commit.
```
