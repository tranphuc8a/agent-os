# MOD-11 — MCP Manager Technical Design

## 1. Requirement/source mapping

- **MOD-11; P1.** Source: [module requirements](../../modules/11-mcp-manager.md), FR-047, FR-053.
- P1 only: server registration/configuration, connect/disconnect, discovery, status and agent/project/action/resource authorization.
- Not an MVP acceptance boundary. MCP discovery or connectivity must never be inferred from configuration or user intent.

## 2. Components/files

Future implementation locations:

- `src/server/domain/mcp/mcp-server.ts` — future server records and connection state.
- `src/server/domain/mcp/mcp-discovery.ts` — future discovery provenance and item state.
- `src/server/application/mcp/mcp-use-cases.ts` — future register, connect, disconnect and discovery commands.
- `src/server/infrastructure/mcp/` — future transport implementation; browser access is not direct.
- `src/server/http/mcp-handlers.ts` — future named, allow-listed same-origin API operations.
- `src/client/features/mcp-manager/` — future browser presentation and API/event consumption only.

MOD-11 owns future MCP server/discovery records. MOD-09 owns permission/approval, MOD-10 owns future tool assignment for discovered tools, MOD-01 owns runtime evidence, and MOD-16 owns persistence/recovery.

## 3. Public interfaces

```ts
type McpServerId = string;
type McpSecretRef = {
  secretRefId: string;
  purpose: string;
};

type McpServerRegistration = {
  mcpServerId: McpServerId;
  name: string;
  source: string;
  transportMetadata: Record<string, string>;
  secretRefs: McpSecretRef[];
  lifecycle: "draft" | "configured" | "connecting" | "connected"
    | "disconnected" | "failed" | "unknown" | "unsupported";
  evidence: EvidenceRef[];
  correlationId: string;
};

type McpDiscoveryItem = {
  discoveryId: string;
  mcpServerId: McpServerId;
  itemType: "tool" | "resource" | "prompt";
  itemId: string;
  name: string;
  lifecycle: "supported" | "unsupported" | "unknown";
  discoveredAt: string;
  sourceEvidence: EvidenceRef[];
};

type McpInvocation = {
  invocationId: string;
  mcpServerId: McpServerId;
  discoveryId: string;
  runId?: string;
  taskId?: string;
  sessionId?: string;
  lifecycle: "pending" | "succeeded" | "failed" | "timeout"
    | "disconnected" | "unknown";
  resultEvidence: EvidenceRef[];
  secretRefs: McpSecretRef[];
  correlationId: string;
};
```

These DTOs reuse shared `ApiRequest<T>`, `ApiResult<T>`, `DomainEvent<T>`, `EvidenceRef`, `ErrorEnvelope`, and canonical IDs contracts. Named browser API operations include `mcp.register`, `mcp.connect`, `mcp.disconnect`, `mcp.discovery.run`, `mcp.invoke` and `mcp.status.get`. Side-effecting operations use `ApiRequest<T>` and return `ApiResult<T>`; reads use `ApiResult<T>`. All browser inputs are untrusted and are validated and authorized by `src/server`.

A server registration must not store or expose a secret value in `transportMetadata`, events or UI/log payloads; only opaque secret references are permitted by this design. Concrete storage policy (OS keychain, encryption or external runtime-owned credentials) remains deferred.

## 4. State/data/persistence

- Server lifecycle: `draft`, `configured`, `connecting`, `connected`, `disconnected`, `failed`, `unknown`, `unsupported`.
- `connected` requires verified server connection evidence. Configuration, a successful historical connection or an unresolved prior state does not prove current connectivity.
- Discovery items exist only after a verified discovery response and retain discovery source/time/evidence. Partial discovery preserves only confirmed items; unknown items remain unavailable.
- An invocation references canonical `runId`, `taskId`, and `sessionId` where those contexts exist. MOD-11 never owns or redefines MOD-07 Run fields.
- Persistence stores opaque configuration and secret references. The exact transport and configuration schema is implementation-plan work.

## 5. Future behavior sequence

1. The user registers an MCP server and confirms configuration/connect intent.
2. The local backend validates source/transport metadata and resolves secret references without exposing them to browser payloads, events or logs.
3. Connect state is `connecting` until server evidence verifies `connected`. Timeout/refusal/auth failure becomes `failed` or `unknown`, never fallback-connected.
4. Discovery runs only after verified connection evidence. Each tool/resource/prompt keeps its source and discovery timestamp.
5. MOD-09 binds permissions to exact agent/project/action/resource context when assignment is requested. Grant revocation or scope change does not retain an implicit grant.
6. Invocation checks current connection, confirmed discovery item, MOD-09 permission and run/task/session context. Result/transport evidence determines success or failure.
7. Disconnect updates the server lifecycle and blocks new invocation. Active invocation remains pending/unknown or failure until evidence says otherwise.

## 6. Error/permission/recovery

- Connect/refusal/auth/timeout: `MCP_CONNECT_FAILED`, `MCP_AUTH_UNKNOWN`, `MCP_CONNECT_TIMEOUT` or `MCP_UNKNOWN`; no alternate server fallback.
- Discovery failure/partial list: `MCP_DISCOVERY_FAILED`/partial with only confirmed items; unconfirmed items unavailable.
- Permission missing: block or create MOD-09 approval. Pending/denied approval never permits invocation.
- Server disconnect during invocation: not succeeded from disconnect alone; preserve unknown/pending or verified failure evidence.
- Persistence failure: configuration/connection state unknown; no confirmed capability.
- Recovery may reconnect only when transport is safe and currently authorized. It must not replay invocation unless replay safety is verified; active action history remains linked.

## 7. Test cases

| Case | Expected result | Requirements |
|---|---|---|
| P1 module not implemented | No MCP connected/capability UI or claim | FR-053 |
| Configuration saved but server untested | `configured`/unknown, never `connected` | FR-053 |
| Server verifies connection | `connected` and discovery starts only with evidence | FR-053 |
| Discovery returns partial items | Confirmed items available; absent/unknown items unavailable | FR-053 |
| Agent requests action without grant | MOD-09 blocks or creates approval; no invocation | FR-047 |
| Server disconnects during invocation | Invocation not shown succeeded; owner evidence is preserved | FR-053 |
| Secret is inspected or logged | Raw secret absent; opaque reference and purpose only | FR-047, FR-053 |
| Duplicate connect/discovery command replay | Idempotent result/evidence, no duplicate connection or discovery side effect | FR-056–FR-060 |

## 8. Priority boundary

MOD-11 and all MCP functions are P1/deferred. MVP may consume no MCP capability and must not display an MCP server as available until this module is implemented and evidence-verified.

## 9. Dependencies

- MOD-09 for authorization/approval.
- MOD-10 for future discovered-tool assignment.
- MOD-01/MOD-02 for runtime/agent compatibility context.
- MOD-07 for canonical `RunId` attribution.
- MOD-08/MOD-16 for observations and recovery.
