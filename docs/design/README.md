# Agent OS Local Webapp Technical Design

The canonical deployment and process boundary is the approved [local webapp architecture design](../superpowers/specs/2026-12-03-agent-os-webapp-architecture-design.md): a browser UI served by a local Node.js/TypeScript backend on the user's machine. The [2026-12-01 technical design](../superpowers/specs/2026-12-01-agent-os-technical-design.md) remains historical rationale; its Electron deployment/process-boundary decisions are superseded.

## Reading order

1. [Architecture](architecture.md) — browser/backend trust, ownership, startup, and local deployment boundaries.
2. [Shared contracts](contracts.md) — shared API, event, error, evidence, and cross-module invariants.
3. Architecture decision: [approved local webapp design](../superpowers/specs/2026-12-03-agent-os-webapp-architecture-design.md); [historical technical design](../superpowers/specs/2026-12-01-agent-os-technical-design.md) for prior rationale only.
4. Source requirements: [product specification](../spec.md) and [module requirement index](../modules/README.md).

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

## Module designs

| ID | Module | Priority | Technical design | Status |
|---|---|---|---|---|
| MOD-01 | Runtime Manager | P0 | [01-runtime-manager.md](modules/01-runtime-manager.md) | complete |
| MOD-02 | Agent Registry | P0; templates P1 | [02-agent-registry.md](modules/02-agent-registry.md) | complete |
| MOD-03 | Project Management | P0 | [03-project-management.md](modules/03-project-management.md) | complete |
| MOD-04 | Task Management | P0 | [04-task-management.md](modules/04-task-management.md) | complete |
| MOD-05 | Session & Terminal | P0; native fork/pause P1 | [05-session-terminal.md](modules/05-session-terminal.md) | complete |
| MOD-06 | Collaboration Engine | P0 | [06-collaboration-engine.md](modules/06-collaboration-engine.md) | complete |
| MOD-07 | Workflow & Orchestration | P0; visual/dynamic P1 | [07-workflow-orchestration.md](modules/07-workflow-orchestration.md) | complete |
| MOD-08 | Observability | P0; advanced history P1 | [08-observability.md](modules/08-observability.md) | complete |
| MOD-09 | Permissions & Approval | P0; detailed grants/autonomy P1 | [09-permissions-approval.md](modules/09-permissions-approval.md) | complete |
| MOD-10 | Skills & Tools | P1 | [10-skills-tools.md](modules/10-skills-tools.md) | complete |
| MOD-11 | MCP Manager | P1 | [11-mcp-manager.md](modules/11-mcp-manager.md) | complete |
| MOD-12 | Usage Analytics | P0 capture; P1 reporting/budget | [12-usage-analytics.md](modules/12-usage-analytics.md) | complete |
| MOD-13 | Memory & Context | P1 | [13-memory-context.md](modules/13-memory-context.md) | complete |
| MOD-14 | Artifacts & Files | P0 links; P1 version/isolation | [14-artifacts-files.md](modules/14-artifacts-files.md) | complete |
| MOD-15 | UI Experience | P0; theme P1 | [15-ui-experience.md](modules/15-ui-experience.md) | complete |
| MOD-16 | Reliability & Recovery | P0 | [16-reliability-recovery.md](modules/16-reliability-recovery.md) | complete |

## Functional requirement traceability

The priority is the source priority and is never promoted or demoted. Cross-cutting entries link every responsible technical design.

| FR | Priority | Responsible technical design |
|---|---|---|
| FR-001 | P0 | [MOD-01 Runtime Manager](modules/01-runtime-manager.md) |
| FR-002 | P0 | [MOD-01 Runtime Manager](modules/01-runtime-manager.md) |
| FR-003 | P0 | [MOD-01 Runtime Manager](modules/01-runtime-manager.md), [MOD-05 Session & Terminal](modules/05-session-terminal.md) |
| FR-004 | P0 | [MOD-05 Session & Terminal](modules/05-session-terminal.md) |
| FR-005 | P0 | [MOD-05 Session & Terminal](modules/05-session-terminal.md), [MOD-02 Agent Registry](modules/02-agent-registry.md), [MOD-03 Project Management](modules/03-project-management.md), [MOD-04 Task Management](modules/04-task-management.md) |
| FR-006 | P0 | [MOD-05 Session & Terminal](modules/05-session-terminal.md), [MOD-08 Observability](modules/08-observability.md) |
| FR-007 | P0 | [MOD-05 Session & Terminal](modules/05-session-terminal.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-008 | P1 | [MOD-05 Session & Terminal](modules/05-session-terminal.md), [MOD-01 Runtime Manager](modules/01-runtime-manager.md) |
| FR-009 | P0 | [MOD-02 Agent Registry](modules/02-agent-registry.md) |
| FR-010 | P0 | [MOD-02 Agent Registry](modules/02-agent-registry.md), [MOD-10 Skills & Tools](modules/10-skills-tools.md) |
| FR-011 | P0 | [MOD-02 Agent Registry](modules/02-agent-registry.md) |
| FR-012 | P0 | [MOD-02 Agent Registry](modules/02-agent-registry.md), [MOD-01 Runtime Manager](modules/01-runtime-manager.md) |
| FR-013 | P1 | [MOD-02 Agent Registry](modules/02-agent-registry.md) |
| FR-014 | P1 | [MOD-02 Agent Registry](modules/02-agent-registry.md), [MOD-10 Skills & Tools](modules/10-skills-tools.md), [MOD-09 Permissions & Approval](modules/09-permissions-approval.md) |
| FR-015 | P0 | [MOD-03 Project Management](modules/03-project-management.md) |
| FR-016 | P0 | [MOD-03 Project Management](modules/03-project-management.md), [MOD-04 Task Management](modules/04-task-management.md) |
| FR-017 | P0 | [MOD-04 Task Management](modules/04-task-management.md) |
| FR-018 | P0 | [MOD-04 Task Management](modules/04-task-management.md) |
| FR-019 | P0 | [MOD-04 Task Management](modules/04-task-management.md), [MOD-02 Agent Registry](modules/02-agent-registry.md) |
| FR-020 | P0 | [MOD-14 Artifacts & Files](modules/14-artifacts-files.md) |
| FR-021 | P1 | [MOD-14 Artifacts & Files](modules/14-artifacts-files.md) |
| FR-022 | P1 | [MOD-14 Artifacts & Files](modules/14-artifacts-files.md) |
| FR-023 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md), [MOD-06 Collaboration Engine](modules/06-collaboration-engine.md) |
| FR-024 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) |
| FR-025 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md), [MOD-04 Task Management](modules/04-task-management.md) |
| FR-026 | P0 | [MOD-06 Collaboration Engine](modules/06-collaboration-engine.md), [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) |
| FR-027 | P0 | [MOD-06 Collaboration Engine](modules/06-collaboration-engine.md) |
| FR-028 | P0 | [MOD-06 Collaboration Engine](modules/06-collaboration-engine.md) |
| FR-029 | P0 | [MOD-06 Collaboration Engine](modules/06-collaboration-engine.md), [MOD-14 Artifacts & Files](modules/14-artifacts-files.md) |
| FR-030 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) |
| FR-031 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) |
| FR-032 | P1 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-033 | P1 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md), [MOD-06 Collaboration Engine](modules/06-collaboration-engine.md) |
| FR-034 | P0 | [MOD-08 Observability](modules/08-observability.md), [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) |
| FR-035 | P0 | [MOD-08 Observability](modules/08-observability.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-036 | P0 | [MOD-08 Observability](modules/08-observability.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-037 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md), [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md) |
| FR-038 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md), [MOD-05 Session & Terminal](modules/05-session-terminal.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-039 | P0 | [MOD-08 Observability](modules/08-observability.md), [MOD-05 Session & Terminal](modules/05-session-terminal.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-040 | P1 | [MOD-08 Observability](modules/08-observability.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-041 | P0 | [MOD-09 Permissions & Approval](modules/09-permissions-approval.md), [MOD-03 Project Management](modules/03-project-management.md) |
| FR-042 | P0 | [MOD-09 Permissions & Approval](modules/09-permissions-approval.md), [MOD-10 Skills & Tools](modules/10-skills-tools.md), [MOD-11 MCP Manager](modules/11-mcp-manager.md) |
| FR-043 | P0 | [MOD-09 Permissions & Approval](modules/09-permissions-approval.md), [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) |
| FR-044 | P0 | [MOD-09 Permissions & Approval](modules/09-permissions-approval.md), [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) |
| FR-045 | P0 | [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md), [MOD-09 Permissions & Approval](modules/09-permissions-approval.md) |
| FR-046 | P0 | [MOD-09 Permissions & Approval](modules/09-permissions-approval.md), [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md) |
| FR-047 | P1 | [MOD-09 Permissions & Approval](modules/09-permissions-approval.md), [MOD-10 Skills & Tools](modules/10-skills-tools.md), [MOD-11 MCP Manager](modules/11-mcp-manager.md) |
| FR-048 | P1 | [MOD-09 Permissions & Approval](modules/09-permissions-approval.md) |
| FR-049 | P0 | [MOD-12 Usage Analytics](modules/12-usage-analytics.md) |
| FR-050 | P0 | [MOD-12 Usage Analytics](modules/12-usage-analytics.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-051 | P1 | [MOD-12 Usage Analytics](modules/12-usage-analytics.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-052 | P1 | [MOD-12 Usage Analytics](modules/12-usage-analytics.md), [MOD-09 Permissions & Approval](modules/09-permissions-approval.md) |
| FR-053 | P1 | [MOD-10 Skills & Tools](modules/10-skills-tools.md), [MOD-11 MCP Manager](modules/11-mcp-manager.md), [MOD-09 Permissions & Approval](modules/09-permissions-approval.md) |
| FR-054 | P1 | [MOD-13 Memory & Context](modules/13-memory-context.md) |
| FR-055 | P1 | [MOD-13 Memory & Context](modules/13-memory-context.md), [MOD-12 Usage Analytics](modules/12-usage-analytics.md) |
| FR-056 | P0 | [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md) |
| FR-057 | P0 | [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md), [MOD-08 Observability](modules/08-observability.md) |
| FR-058 | P0 | [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md), [MOD-01 Runtime Manager](modules/01-runtime-manager.md), [MOD-05 Session & Terminal](modules/05-session-terminal.md), [MOD-15 UI Experience](modules/15-ui-experience.md) |
| FR-059 | P0 | [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md) |
| FR-060 | P0 | [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md), [MOD-08 Observability](modules/08-observability.md) |

## UI requirement traceability

| UI | Priority | Responsible technical design | Future test |
|---|---|---|---|
| UI-001 | P0 | [MOD-15 UI Experience](modules/15-ui-experience.md) | Navigation reaches all core destinations and non-ready P1 entries are visibly unavailable. |
| UI-002 | P0 | [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-07 Workflow & Orchestration](modules/07-workflow-orchestration.md) | Run overview remains owner-evidenced and exposes only available controls. |
| UI-003 | P0 | [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-08 Observability](modules/08-observability.md) | Canvas/timeline uses labels and relationships, not color alone. |
| UI-004 | P0 | [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md), [MOD-12 Usage Analytics](modules/12-usage-analytics.md) | Error, approval, disconnect and usage-unknown states are text-labelled. |
| UI-005 | P0 | [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-09 Permissions & Approval](modules/09-permissions-approval.md) | Confirmation shows target, scope and known consequences. |
| UI-006 | P1 | [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-08 Observability](modules/08-observability.md) | P1 history search/filter navigation is tested only after P1 implementation. |
| UI-007 | P0 | [MOD-15 UI Experience](modules/15-ui-experience.md), [MOD-16 Reliability & Recovery](modules/16-reliability-recovery.md) | Failed persistence rolls back or shows an error and never claims completion. |
| UI-008 | P1 | [MOD-15 UI Experience](modules/15-ui-experience.md) | P1 light/dark or OS theme behavior is tested as non-blocking scope. |

## Success criterion traceability

All success criteria belong to the MVP validation set; P1/P2 implementation scope does not change these P0 source validations.

| SC | Priority | Responsible technical design | Evidence/future test |
|---|---|---|---|
| SC-001 | P0 | [MOD-01](modules/01-runtime-manager.md), [MOD-02](modules/02-agent-registry.md), [MOD-03](modules/03-project-management.md), [MOD-07](modules/07-workflow-orchestration.md), [MOD-15](modules/15-ui-experience.md) | Usability scenario: runtime discovery, agent/project creation and run start in no more than three main configuration screens. |
| SC-002 | P0 | [MOD-07](modules/07-workflow-orchestration.md), [MOD-08](modules/08-observability.md), [MOD-15](modules/15-ui-experience.md) | Run usability: at least 90% distinguish running/waiting/failed from owner-evidenced run states. |
| SC-003 | P0 | [MOD-08](modules/08-observability.md), [MOD-15](modules/15-ui-experience.md), [MOD-16](modules/16-reliability-recovery.md) | Event-acceptance-to-rendered-state timing: at least 95% within 1 second on target test machines. |
| SC-004 | P0 | [MOD-08](modules/08-observability.md), [MOD-15](modules/15-ui-experience.md) | Navigation and local metadata update p95 below 300 ms in the performance suite. |
| SC-005 | P0 | [MOD-07](modules/07-workflow-orchestration.md), [MOD-15](modules/15-ui-experience.md), [MOD-16](modules/16-reliability-recovery.md) | Pause/stop confirmation within 2 seconds in at least 95% of application-controlled cases; runtime exceptions remain visible. |
| SC-006 | P0 | [MOD-03](modules/03-project-management.md), [MOD-04](modules/04-task-management.md), [MOD-07](modules/07-workflow-orchestration.md), [MOD-09](modules/09-permissions-approval.md), [MOD-16](modules/16-reliability-recovery.md) | Restart recovery exposes every confirmed configuration/state and labels unrecoverable runs as user-action-required, never completed. |
| SC-007 | P0 | [MOD-04](modules/04-task-management.md), [MOD-07](modules/07-workflow-orchestration.md) | Five-agent/ten-dependency scenario validates exact dependency and concurrency behavior. |
| SC-008 | P0 | [MOD-09](modules/09-permissions-approval.md), [MOD-16](modules/16-reliability-recovery.md) | Approval/denial/permission-change events record actor, action, object and timestamp. |
| SC-009 | P0 | [MOD-12](modules/12-usage-analytics.md), [MOD-15](modules/15-ui-experience.md) | Every displayed usage value is labelled reported, estimated or unavailable. |
| SC-010 | P0 | [MOD-09](modules/09-permissions-approval.md), [MOD-15](modules/15-ui-experience.md) | Rejected action identifies agent/action/scope, executes no side effect and produces visible audit evidence. |
| SC-011 | P0 | [MOD-08](modules/08-observability.md), [MOD-15](modules/15-ui-experience.md), [MOD-16](modules/16-reliability-recovery.md) | Realtime reconnect synchronizes the latest owner state and deduplicates eventId. |
| SC-012 | P0 | [MOD-08](modules/08-observability.md), [MOD-14](modules/14-artifacts-files.md), [MOD-15](modules/15-ui-experience.md), [MOD-16](modules/16-reliability-recovery.md) | End-to-end report traces artifacts to task/run and never claims completion without required evidence. |

## Module document template

Every module design must contain:

1. **Requirement/source mapping** — source FR, UI, SC and MOD IDs, with source priority preserved.
2. **Components/files** — responsibility and proposed code locations; no application code is introduced by this document set.
3. **Public interfaces** — module-owned DTO/use-case fields defined once by the owning module and shared names referenced from [contracts.md](contracts.md).
4. **State/data/persistence** — entity ownership, transitions, identities, and SQLite transaction boundaries.
5. **Behavior sequence** — main success and error flows across the browser, local backend/API, adapter/infrastructure, and user approval where relevant.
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
