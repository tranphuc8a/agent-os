# Agent OS Technical Design

## Reading order

1. [Architecture](architecture.md) — process, trust, ownership, startup, and packaging boundaries.
2. [Shared contracts](contracts.md) — shared IPC, event, error, evidence, and cross-module invariants.
3. Source requirements: [product specification](../spec.md), [module requirement index](../modules/README.md), and [approved technical design](../superpowers/specs/2026-12-01-agent-os-technical-design.md).

## Requirements and source authority

This design set is subordinate to the existing product sources:

- FR-001–FR-060 and SC-001–SC-012: [docs/spec.md](../spec.md)
- UI-001–UI-008: [docs/spec.md](../spec.md)
- MOD-01–MOD-16 requirements and priorities: [docs/modules/README.md](../modules/README.md)

Technical documents add implementation boundaries; they do not change, reinterpret, or promote product requirements.

## Priority rules

- **P0** is required for MVP and must have implementation-detail boundaries and test cases.
- **P1** is deferred after MVP; documents may define future boundaries but must not make P1 behavior an MVP requirement.
- **P2** is future scope; documents may state exclusion only and must not imply that it is a selected implementation.
- P0/P1/P2 labels come from the source requirement documents and are never promoted or demoted by convenience.

## Planned module designs

These code paths are planned design targets, not broken Markdown links. Task 7 may convert them to links after the files exist.

| ID | Module | Priority | Planned path | Status |
|---|---|---|---|---|
| MOD-01 | Runtime Manager | P0 | `docs/design/modules/01-runtime-manager.md` | planned |
| MOD-02 | Agent Registry | P0 | `docs/design/modules/02-agent-registry.md` | planned |
| MOD-03 | Project Management | P0 | `docs/design/modules/03-project-management.md` | planned |
| MOD-04 | Task Management | P0 | `docs/design/modules/04-task-management.md` | planned |
| MOD-05 | Session & Terminal | P0 | `docs/design/modules/05-session-terminal.md` | planned |
| MOD-06 | Collaboration Engine | P0 | `docs/design/modules/06-collaboration-engine.md` | planned |
| MOD-07 | Workflow & Orchestration | P0 | `docs/design/modules/07-workflow-orchestration.md` | planned |
| MOD-08 | Observability | P0 | `docs/design/modules/08-observability.md` | planned |
| MOD-09 | Permissions & Approval | P0 | `docs/design/modules/09-permissions-approval.md` | planned |
| MOD-10 | Skills & Tools | P1 | `docs/design/modules/10-skills-tools.md` | planned |
| MOD-11 | MCP Manager | P1 | `docs/design/modules/11-mcp-manager.md` | planned |
| MOD-12 | Usage Analytics | P0/P1 | `docs/design/modules/12-usage-analytics.md` | planned |
| MOD-13 | Memory & Context | P1 | `docs/design/modules/13-memory-context.md` | planned |
| MOD-14 | Artifacts & Files | P0/P1 | `docs/design/modules/14-artifacts-files.md` | planned |
| MOD-15 | UI Experience | P0 | `docs/design/modules/15-ui-experience.md` | planned |
| MOD-16 | Reliability & Recovery | P0 | `docs/design/modules/16-reliability-recovery.md` | planned |

## Module document template

Every module design must contain:

1. **Requirement/source mapping** — source FR, UI, SC and MOD IDs, with source priority preserved.
2. **Components/files** — responsibility and proposed code locations; no application code is introduced by this document set.
3. **Public interfaces** — module-owned DTO/use-case fields defined once by the owning module and shared names referenced from [contracts.md](contracts.md).
4. **State/data/persistence** — entity ownership, transitions, identities, and SQLite transaction boundaries.
5. **Behavior sequence** — main success and error flows across renderer, preload, main, adapter/infrastructure and user approval where relevant.
6. **Error/permission/recovery** — stable outcomes, EvidenceRef usage, authorization/approval, retry, interruption and safe recovery behavior.
7. **Test cases** — unit, integration and end-to-end cases mapped to requirements and success criteria.
8. **Priority boundary** — P0 MVP behavior separated explicitly from P1/P2 future behavior.
9. **Dependencies** — required module contracts and exclusions for this design.

## Update policy

- Product requirements change only in `docs/spec.md` or `docs/modules/*.md`; design documents must be updated to follow them.
- Shared names owned by [contracts.md](contracts.md) are referenced, never redefined, by module documents.
- Module-specific request/result fields are defined once in the owning module design and referenced by later designs.
- Priority and scope changes require source-document updates as well as design updates.
- Add or modify a design module only through the module template, preserving stable MOD IDs and FR mappings.
