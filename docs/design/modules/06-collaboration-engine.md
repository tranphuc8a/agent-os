# MOD-06 — Collaboration Engine Technical Design

## 1. Requirement/source mapping

- **MOD-06; P0.** Source: [module requirements](../../modules/06-collaboration-engine.md), FR-026–FR-029.
- P0 behavior covers traceable messages, delivery evidence, structured handoff, and owner/contributor/reviewer context.
- Message content is never task acceptance evidence, delivery evidence, or a run-state transition.

## 2. Components/files

- `src/server/domain/collaboration/message-service.ts` — validates, persists, and retrieves messages and handoffs.
- `src/server/domain/collaboration/message-repository.ts` — stores owner-scoped records and delivery attempts.
- `src/server/http/collaboration-handlers.ts` — named, allow-listed same-origin API operations using shared API envelopes.
- `src/server/domain/observability/` — receives owner events; MOD-08 owns projections and timeline presentation.
- `src/client/features/collaboration/` — browser presentation and API/event consumption only.
- No browser-side state mutation or direct transport, filesystem, or database access.

## 3. Public interfaces

MOD-06 owns message/handoff fields; it consumes `DomainEvent<T>`, `ApiRequest<T>`, `ApiResult<T>`, `EvidenceRef`, and `ErrorEnvelope` from [shared contracts](../contracts.md).

Named browser API operations include `collaboration.message.create`, `collaboration.message.get`, `collaboration.message.list`, `collaboration.handoff.create`, `collaboration.handoff.get` and `collaboration.handoff.deliver`. Side-effecting operations use `ApiRequest<T>`; reads and the returned operation data use `ApiResult<T>`. The backend publishes committed owner `DomainEvent<T>` records to the browser event stream; event transport remains open as specified in `docs/design/contracts.md`.

| Contract | Fields / behavior |
|---|---|
| `MessageRecord` | `messageId`, `kind` (`request`, `question`, `response`, `report`, `handoff`, `error`), `senderId`, `recipientId`, `createdAt`, `content`, `transportState`, `correlationId`, optional `taskId`, `runId`, `sessionId`, `relatedMessageId`, `evidence[]`. |
| `HandoffPayload` | `handoffId`, `messageId`, optional `summary`, `artifactRefs[]`, `decisions[]`, `openIssues[]`, `nextAction`, `missingFields[]`, `state`. Missing information remains missing; it is not inferred. |
| `CreateMessageInput` | `kind`, sender/recipient IDs, content, correlation ID, optional task/run/session context, optional related message ID and idempotency key. |
| `MessageDeliveryState` | `queued`, `sent`, `received`, `failed`, `unknown`. A transition requires corresponding persistence or transport evidence. |
| `HandoffState` | `pending`, `delivered`, `failed`, `superseded`; a delivery failure creates a linked attempt/message rather than rewriting the prior delivery history. |

`senderId` and `recipientId` identify the user or agent in the owning context. `taskId`, `runId`, `sessionId`, and artifact references use the canonical IDs owned by their modules. `ApiResult<T>` wraps command results; these types do not define a competing result/error envelope.

## 4. State/data/persistence

- MOD-06 owns message and handoff records, their transport-attempt history, and context links. MOD-04 owns task state; MOD-05 owns session lifecycle; MOD-07 owns run state.
- Persist a message and its creation event in one transaction before returning a persisted/queued result. A transport receipt is a separate event and cannot be inferred from local persistence.
- Deduplicate creation by the side-effecting command's idempotency identity and delivery events by stable event/message IDs. Retries preserve prior attempts.
- Transport state is not task progress: `received` does not mean read, accepted, delivered to a human, or completed.
- `HandoffPayload` retains both supplied and missing fields. A referenced artifact is linked only when its source identity is known; artifact availability remains MOD-14-owned.
- An unknown result after timeout remains `unknown`; retry requires a linked attempt and must not silently duplicate a side effect.

### Browser API trust boundary

- All collaboration API inputs are untrusted browser input. The loopback-only local backend validates JSON shape, Host/Origin, local-session/CSRF protections, sender/recipient identity, workspace scope and authorization before dispatch.
- Unexpected Host or Origin values and cross-origin state-changing requests are rejected before any message or handoff side effect. Loopback binding is not authorization.
- Browser send/disconnect state is not delivery evidence. Only owner-persisted transport evidence creates sent/received state.

## 5. Behavior sequence

1. An agent or user submits `CreateMessageInput` through a named same-origin `collaboration.message.create` API operation; the browser never receives a generic command endpoint or direct database/transport access.
2. The backend validates sender, recipient, role, context IDs, authorization, payload bounds selected by the implementation plan, and correlation.
3. MOD-06 commits the message and creation event, then returns an `ApiResult<MessageRecord>` with persistence evidence.
4. If a transport is used, the sender records `queued`/`sent` only after that transport's evidence. A recipient acknowledgment separately records `received`.
5. A handoff is persisted with the data actually supplied. MOD-04/MOD-07 decide whether task/run state changes; MOD-06 does not.
6. MOD-08 projects the committed events. MOD-16 reconciles missed or duplicate events after restart without fabricating delivery.

## 6. Error/permission/recovery

- Invalid or missing sender, recipient, required context, or permission returns an explicit shared `ErrorEnvelope`; it is not converted into a successful message result.
- Destructive or out-of-workspace actions mentioned by a message still require MOD-09 authorization/approval. A message requesting an action grants no permission.
- A send timeout with no receipt yields `unknown`; a verified transport failure yields `failed`. Neither means the recipient received the message.
- A recipient that is no longer valid does not cause silent reassignment. Preserve the message/context and surface an error or unknown outcome.
- On recovery, deduplicate by stable identity, preserve original order/evidence where available, and ask for user action when the delivery outcome remains ambiguous.

## 7. Test cases

| Case | Expected result | Requirements |
|---|---|---|
| Persist a report with valid sender, recipient, and task/run context | Stable ID, correlation, timestamp and persisted evidence are returned | FR-026–FR-028 |
| Message text says “task completed” with no acceptance evidence | MOD-04/MOD-07 remain unchanged | FR-026–FR-027 |
| Transport has not acknowledged receipt | State is `queued`, `sent`, or `unknown` according to evidence, never `received` | FR-028 |
| Handoff omits decisions or artifact context | Missing fields remain explicitly absent; no values are invented | FR-029 |
| Duplicate delivery event or timeout retry | Duplicate side effect is suppressed; retry is linked and history remains | FR-026–FR-028 |
| Invalid recipient or denied permission | No re-assignment or execution; error/approval state is explicit | FR-027–FR-028 |

## 8. Priority boundary

All specified MOD-06 behavior is P0. Do not promote P1/P2 capabilities from other modules. Payload size, transport protocol, retention, and exactly-once transport guarantees remain implementation-plan decisions; no such guarantee is implied here.

## 9. Dependencies

- Consumes MOD-02 agent identity, MOD-04 task/roles, MOD-05 session identity, MOD-07 run/correlation, MOD-09 permission decisions, and MOD-16 persistence/recovery.
- Publishes owner-sourced events to MOD-08.
- Shared names and entity-state ownership are defined in [contracts](../contracts.md); module priorities and acceptance details remain in the [source requirement](../../modules/06-collaboration-engine.md).
