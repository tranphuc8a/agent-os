import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APPROVAL_PENDING_MAX,
  APPROVAL_PENDING_TTL_MS,
  APPROVAL_USABLE_WINDOW_MS,
  approvalListSchema,
  apiResultSchema,
} from "../../src/shared/contracts/index.js";
import { createDefaultCommandRegistry } from "../../src/server/application/systemCommands.js";
import { insertApproval } from "../../src/server/infrastructure/sqlite/approvalRepository.js";
import { symlinksSupported, linkDirectory } from "../helpers/fsKit.js";
import { HOST_HEADER } from "./helpers/harness.js";
import {
  cleanup,
  command,
  detailResult,
  errorCode,
  get,
  liveGrantId,
  rows,
  setupApprovals,
  type ApprovalEnv,
} from "./helpers/approvalsKit.js";

let env: ApprovalEnv;

beforeEach(async () => {
  env = await setupApprovals();
});

afterEach(async () => {
  await cleanup(env);
});

const eventTypes = (): string[] => env.published.map((event) => event.eventType);

describe("access control: only the user's session and CSRF can ask or decide", () => {
  it("every read needs the local session", async () => {
    const approval = await env.pending();
    for (const url of ["/api/approvals", `/api/approvals/${approval.approvalId}`]) {
      expect((await get(env.h, null, url)).status, url).toBe(401);
    }
  });

  it("approve / deny / cancel / request without a session are refused and change nothing", async () => {
    const approval = await env.pending();
    for (const operation of ["approve", "deny", "cancel"]) {
      const res = await env.h.post(null, `approval.${operation}`, {
        commandId: randomUUID(),
        correlationId: randomUUID(),
        payload: { approvalId: approval.approvalId, bindingHash: approval.bindingHash },
      });
      expect(res.statusCode).toBe(401);
    }
    const res = await env.h.post(null, "approval.request", {
      commandId: randomUUID(),
      correlationId: randomUUID(),
      payload: { projectId: env.projectId, action: "destructive", requestedPath: "src/b.txt" },
    });
    expect(res.statusCode).toBe(401);
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(0);
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(1);
  });

  it("approve without the CSRF token is refused: a page cannot approve for the user", async () => {
    const approval = await env.pending();
    const res = await env.h.app.inject({
      method: "POST",
      url: "/api/commands/approval.approve",
      headers: { host: HOST_HEADER, "content-type": "application/json", cookie: env.auth.cookie },
      payload: JSON.stringify({
        commandId: randomUUID(),
        correlationId: randomUUID(),
        payload: { approvalId: approval.approvalId, bindingHash: approval.bindingHash },
      }),
    });
    expect(res.statusCode).toBe(403);
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(0);
    expect((await env.detail(approval.approvalId)).body).toMatchObject({ ok: true, data: { approval: { lifecycle: "pending" } } });
  });

  it("a foreign Origin or Host is refused before the handler", async () => {
    const approval = await env.pending();
    const payload = JSON.stringify({
      commandId: randomUUID(),
      correlationId: randomUUID(),
      payload: { approvalId: approval.approvalId, bindingHash: approval.bindingHash },
    });
    const headers = {
      "content-type": "application/json",
      cookie: env.auth.cookie,
      "x-csrf-token": env.auth.csrf,
    };
    const foreignOrigin = await env.h.app.inject({
      method: "POST",
      url: "/api/commands/approval.approve",
      headers: { ...headers, host: HOST_HEADER, origin: "http://evil.example" },
      payload,
    });
    const foreignHost = await env.h.app.inject({
      method: "POST",
      url: "/api/commands/approval.approve",
      headers: { ...headers, host: "evil.example" },
      payload,
    });
    expect(foreignOrigin.statusCode).toBe(403);
    expect(foreignHost.statusCode).toBe(403);
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(0);
  });

  it("exactly the four approval commands are allow-listed; there is no generic decision or grant operation", async () => {
    const names = createDefaultCommandRegistry({ approvals: env.h.container.approvals.service }).names();
    expect(names.filter((name) => name.startsWith("approval.")).sort()).toEqual([
      "approval.approve",
      "approval.cancel",
      "approval.deny",
      "approval.request",
    ]);
    for (const operation of ["approval.decision", "approval.grant", "approval.enforce", "permission.grant", "approval.consume"]) {
      const res = await command(env.h, env.auth, operation, {});
      expect(res.status, operation).toBe(404);
      expect(errorCode(res.body)).toBe("UNKNOWN_OPERATION");
    }
  });

  it("payloads are strict: unknown fields, a bad hash, an unknown action and a control character are VALIDATION_FAILED", async () => {
    const approval = await env.pending();
    const bad: [string, unknown][] = [
      ["approval.approve", { approvalId: approval.approvalId, bindingHash: approval.bindingHash, decidedBy: "agent" }],
      ["approval.approve", { approvalId: approval.approvalId, bindingHash: "abc" }],
      ["approval.approve", { approvalId: "not-a-uuid", bindingHash: approval.bindingHash }],
      ["approval.approve", { approvalId: approval.approvalId }],
      ["approval.request", { projectId: env.projectId, action: "rm -rf", requestedPath: "src/a.txt" }],
      ["approval.request", { projectId: env.projectId, action: "execute", requestedPath: "src/a.txt" }],
      ["approval.request", { projectId: env.projectId, action: "destructive", requestedPath: "a\u0000b" }],
      ["approval.request", { projectId: env.projectId, action: "destructive", requestedPath: "src/a.txt", target: "/etc" }],
      ["approval.request", { projectId: env.projectId, action: "destructive", requestedPath: "src/a.txt", scope: "/" }],
      ["approval.request", { projectId: env.projectId, action: "destructive", requestedPath: "src/a.txt", command: "rm" }],
    ];
    for (const [operation, payload] of bad) {
      const res = await command(env.h, env.auth, operation, payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(errorCode(res.body)).toBe("VALIDATION_FAILED");
    }
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(0);
  });
});

describe("policy P0: classification of the requested action", () => {
  it("a normal read/write/create inside the workspace is granted without an approval", async () => {
    for (const [action, requestedPath] of [
      ["read", "src/a.txt"],
      ["write", "src/a.txt"],
      ["create", "src/new.txt"],
    ] as const) {
      const { status, body } = await env.request({ action, requestedPath });
      expect(status).toBe(200);
      if (!body.ok) throw new Error("expected ok");
      expect(body.data.decision).toMatchObject({ lifecycle: "granted", reason: "in_scope", action });
      expect(body.data.approval).toBeUndefined();
    }
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(0);
    const audit = rows<{ kind: string; actor: string }>(env, "SELECT kind, actor FROM approval_audit WHERE category <> 'permission_change'");
    expect(audit.map((row) => row.kind)).toEqual(["permission_granted", "permission_granted", "permission_granted"]);
  });

  it("a destructive action inside the workspace needs an approval, pending, bound to the canonical target", async () => {
    const approval = await env.pending("a.txt");
    expect(approval).toMatchObject({
      lifecycle: "pending",
      action: "destructive",
      cause: "destructive_action",
      insideWorkspace: true,
      projectId: env.projectId,
      scope: fs.realpathSync(env.workspace),
      target: fs.realpathSync(path.join(env.workspace, "src", "a.txt")),
    });
    expect(approval.bindingHash).toMatch(/^[0-9a-f]{64}$/);
    expect(approval.knownConsequences.length).toBeGreaterThan(0);
    expect(approval.expiresAt).toBe(new Date(env.clock.ms + APPROVAL_PENDING_TTL_MS).toISOString());
    expect(eventTypes()).toContain("ApprovalRequested");
  });

  it("any action on a target outside the workspace needs an approval and does not widen the workspace", async () => {
    for (const action of ["read", "write", "destructive", "outside_workspace"] as const) {
      const { body } = await env.request({ action, requestedPath: path.join(env.outside, "secret.txt") });
      if (!body.ok || body.data.approval === undefined) throw new Error(`expected approval for ${action}`);
      expect(body.data.decision.lifecycle).toBe("approval_required");
      expect(body.data.approval).toMatchObject({
        cause: "outside_scope",
        insideWorkspace: false,
        target: fs.realpathSync(path.join(env.outside, "secret.txt")),
        scope: fs.realpathSync(env.workspace),
      });
    }
    // The project's grant is untouched.
    expect(rows<{ canonical_workspace_root: string; lifecycle: string }>(env, "SELECT canonical_workspace_root, lifecycle FROM workspace_grants")).toEqual([
      { canonical_workspace_root: fs.realpathSync(env.workspace), lifecycle: "granted" },
    ]);
  });

  it("../ escapes are resolved physically and need an approval", async () => {
    const escape = ["src", "..", "..", "outside", "secret.txt"].join(path.sep);
    const { body } = await env.request({ action: "read", requestedPath: escape });
    if (!body.ok || body.data.approval === undefined) throw new Error("expected approval");
    expect(body.data.approval.cause).toBe("outside_scope");
  });

  it.skipIf(!symlinksSupported)("a symlink inside the workspace that resolves outside needs an approval, bound to the OUTSIDE target", async () => {
    linkDirectory(env.outside, path.join(env.workspace, "link"));
    const { body } = await env.request({ action: "read", requestedPath: path.join("link", "secret.txt") });
    if (!body.ok || body.data.approval === undefined) throw new Error("expected approval");
    expect(body.data.approval).toMatchObject({
      cause: "outside_scope",
      target: fs.realpathSync(path.join(env.outside, "secret.txt")),
    });
  });

  it("an unestablished target is refused (deny by default), never turned into an approval", async () => {
    const missing = await env.request({ action: "destructive", requestedPath: "src/missing.txt" });
    expect(missing.status).toBe(422);
    expect(errorCode(missing.body)).toBe("PERMISSION_DENIED");
    const malformed = await env.request({ action: "read", requestedPath: "‮" });
    expect(["PERMISSION_DENIED", "PERMISSION_UNKNOWN"]).toContain(errorCode(malformed.body));
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(0);
    const kinds = rows<{ kind: string }>(env, "SELECT kind FROM approval_audit WHERE category <> 'permission_change'").map((row) => row.kind);
    expect(kinds.length).toBe(2);
    expect(kinds.every((kind) => kind === "permission_denied" || kind === "permission_unknown")).toBe(true);
  });

  it("an unknown project, agent or session is APPROVAL_LINK_INVALID; an archived project is refused", async () => {
    const unknownProject = await env.request({ projectId: randomUUID() });
    expect(errorCode(unknownProject.body)).toBe("APPROVAL_LINK_INVALID");
    const unknownAgent = await env.request({ agentId: randomUUID() });
    expect(errorCode(unknownAgent.body)).toBe("APPROVAL_LINK_INVALID");
    const unknownSession = await env.request({ sessionId: randomUUID() });
    expect(errorCode(unknownSession.body)).toBe("APPROVAL_LINK_INVALID");
    expect((await command(env.h, env.auth, "project.archive", { projectId: env.projectId })).status).toBe(200);
    const archived = await env.request({});
    expect(archived.status).toBe(422);
    expect(["PERMISSION_DENIED", "PERMISSION_UNKNOWN"]).toContain(errorCode(archived.body));
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(0);
  });

  it("a request is idempotent: the same binding returns the same pending approval (one row, one request audit)", async () => {
    const first = await env.pending("a.txt");
    const second = await env.pending("a.txt");
    expect(second.approvalId).toBe(first.approvalId);
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(1);
    expect(rows(env, "SELECT * FROM approval_audit WHERE kind = 'approval_requested'")).toHaveLength(1);
    const other = await env.pending("b.txt");
    expect(other.approvalId).not.toBe(first.approvalId);
  });

  it("the number of pending requests is bounded", async () => {
    const db = env.h.container.db;
    const at = new Date(env.clock.ms).toISOString();
    const expires = new Date(env.clock.ms + APPROVAL_PENDING_TTL_MS).toISOString();
    for (let i = 0; i < APPROVAL_PENDING_MAX; i += 1) {
      insertApproval(db, {
        approvalId: randomUUID(),
        projectId: env.projectId,
        action: "destructive",
        cause: "destructive_action",
        target: `/t/${i}`,
        scope: "/s",
        bindingHash: i.toString(16).padStart(64, "0"),
        grantId: randomUUID(),
        reason: "r",
        consequences: [],
        requestedBy: "application",
        correlationId: randomUUID(),
        createdAt: at,
        expiresAt: expires,
      });
    }
    const res = await env.request({ requestedPath: "src/b.txt" });
    expect(res.status).toBe(422);
    expect(errorCode(res.body)).toBe("APPROVAL_TOO_MANY_PENDING");
  });
});

describe("decisions: approve, deny, cancel", () => {
  it("approve records the user's decision with audit and event and a usable window; it does not execute anything", async () => {
    const approval = await env.pending();
    const res = await env.decide("approve", approval);
    expect(res.status).toBe(200);
    if (!res.body.ok) throw new Error("expected ok");
    expect(res.body.data).toMatchObject({
      approvalId: approval.approvalId,
      lifecycle: "approved",
      decidedAt: new Date(env.clock.ms).toISOString(),
      usableUntil: new Date(env.clock.ms + APPROVAL_USABLE_WINDOW_MS).toISOString(),
    });
    expect(res.body.data.consumedAt).toBeUndefined();
    expect(res.body.evidence[0]).toMatchObject({ source: "permissions-approval", status: "verified" });
    expect(eventTypes()).toEqual(["ProjectCreated", "WorkspaceGrantChanged", "ApprovalRequested", "ApprovalApproved"]);
    const detail = detailResult.parse((await env.detail(approval.approvalId)).body);
    if (!detail.ok) throw new Error("expected ok");
    expect(detail.data.audit.map((record) => [record.kind, record.actor, record.action, record.outcome])).toEqual([
      ["approval_requested", "user", "approval", "recorded"],
      ["approval_approved", "user", "approval", "recorded"],
    ]);
  });

  it("deny records a denial (category denial), keeps the action blocked and carries the comment only in storage", async () => {
    const approval = await env.pending();
    const res = await env.decide("deny", approval, undefined, { comment: "not now" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, data: { lifecycle: "denied" } });
    expect(rows(env, "SELECT comment, actor FROM approval_decisions")).toEqual([{ comment: "not now", actor: "user" }]);
    expect(rows<{ category: string }>(env, "SELECT category FROM approval_audit WHERE kind = 'approval_denied'")).toEqual([
      { category: "denial" },
    ]);
    expect(eventTypes()).toContain("ApprovalDenied");
    expect(env.enforce({ action: "destructive", requestedPath: "src/a.txt" })).toMatchObject({
      kind: "refused",
      code: "APPROVAL_DENIED",
    });
  });

  it("cancel moves a pending request to cancelled (not denied)", async () => {
    const approval = await env.pending();
    const res = await env.decide("cancel", approval);
    expect(res.body).toMatchObject({ ok: true, data: { lifecycle: "cancelled" } });
    expect(eventTypes()).toContain("ApprovalCancelled");
  });

  it("a decision for another binding than the one presented is refused (APPROVAL_BINDING_MISMATCH) and nothing changes", async () => {
    const approval = await env.pending("a.txt");
    const other = await env.pending("b.txt");
    const res = await env.decide("approve", { approvalId: approval.approvalId, bindingHash: other.bindingHash });
    expect(res.status).toBe(409);
    expect(errorCode(res.body)).toBe("APPROVAL_BINDING_MISMATCH");
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(0);
  });

  it("an unknown approval is APPROVAL_NOT_FOUND", async () => {
    const res = await env.decide("approve", { approvalId: randomUUID(), bindingHash: "a".repeat(64) });
    expect(res.status).toBe(404);
    expect(errorCode(res.body)).toBe("APPROVAL_NOT_FOUND");
  });

  it("a decided request cannot be decided again, whatever the first decision was", async () => {
    const denied = await env.pending("a.txt");
    await env.decide("deny", denied);
    const approvedAfterDeny = await env.decide("approve", denied);
    expect(approvedAfterDeny.status).toBe(409);
    expect(errorCode(approvedAfterDeny.body)).toBe("APPROVAL_ALREADY_DECIDED");

    const cancelled = await env.pending("b.txt");
    await env.decide("cancel", cancelled);
    const approvedAfterCancel = await env.decide("approve", cancelled);
    expect(approvedAfterCancel.status).toBe(409);
    expect(errorCode(approvedAfterCancel.body)).toBe("APPROVAL_CANCELLED");

    const approved = await env.pending("c.txt");
    await env.decide("approve", approved);
    for (const operation of ["approve", "deny"] as const) {
      const again = await env.decide(operation, approved);
      expect(again.status, operation).toBe(409);
      expect(errorCode(again.body)).toBe("APPROVAL_ALREADY_DECIDED");
    }
    expect(rows(env, "SELECT outcome FROM approval_decisions ORDER BY decided_at, approval_id").length).toBe(3);
  });

  it("the same commandId replays the stored outcome: no second decision, audit row or event", async () => {
    const approval = await env.pending();
    const commandId = randomUUID();
    const first = await env.decide("approve", approval, commandId);
    const eventsAfterFirst = env.published.length;
    const replay = await env.decide("approve", approval, commandId);
    expect(replay.status).toBe(200);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect(env.published).toHaveLength(eventsAfterFirst);
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(1);
    expect(rows(env, "SELECT * FROM approval_audit WHERE kind = 'approval_approved'")).toHaveLength(1);
  });

  it("the same commandId with another approval is COMMAND_ID_REUSED", async () => {
    const a = await env.pending("a.txt");
    const b = await env.pending("b.txt");
    const commandId = randomUUID();
    await env.decide("approve", a, commandId);
    const reuse = await env.decide("approve", b, commandId);
    expect(errorCode(reuse.body)).toBe("COMMAND_ID_REUSED");
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(1);
  });

  it("two concurrent approvals: exactly one wins", async () => {
    const approval = await env.pending();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => env.decide("approve", approval)),
    );
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(results.filter((res) => res.status === 409)).toHaveLength(3);
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(1);
    expect(rows(env, "SELECT * FROM approval_audit WHERE kind = 'approval_approved'")).toHaveLength(1);
  });

  it("concurrent approve and deny: one outcome only", async () => {
    const approval = await env.pending();
    const [a, d] = await Promise.all([env.decide("approve", approval), env.decide("deny", approval)]);
    expect([a.status, d.status].sort()).toEqual([200, 409]);
    expect(rows(env, "SELECT * FROM approval_decisions")).toHaveLength(1);
  });
});

describe("expiry: nothing is approved or denied by time passing", () => {
  it("approving after the expiry time is APPROVAL_EXPIRED; the request is recorded as expired with audit and event", async () => {
    const approval = await env.pending();
    env.clock.advance(APPROVAL_PENDING_TTL_MS);
    const res = await env.decide("approve", approval);
    expect(res.status).toBe(409);
    expect(errorCode(res.body)).toBe("APPROVAL_EXPIRED");
    const detail = detailResult.parse((await env.detail(approval.approvalId)).body);
    if (!detail.ok) throw new Error("expected ok");
    expect(detail.data.approval.lifecycle).toBe("expired");
    expect(detail.data.audit.map((record) => [record.kind, record.actor])).toEqual([
      ["approval_requested", "user"],
      ["approval_expired", "system"],
    ]);
    expect(eventTypes()).toContain("ApprovalExpired");
    expect(rows(env, "SELECT outcome FROM approval_decisions")).toEqual([{ outcome: "expired" }]);
  });

  it("one millisecond before the expiry time the request can still be approved", async () => {
    const approval = await env.pending();
    env.clock.advance(APPROVAL_PENDING_TTL_MS - 1);
    expect((await env.decide("approve", approval)).status).toBe(200);
  });

  it("deny and cancel after expiry are also APPROVAL_EXPIRED", async () => {
    const approval = await env.pending();
    env.clock.advance(APPROVAL_PENDING_TTL_MS + 1000);
    expect(errorCode((await env.decide("deny", approval)).body)).toBe("APPROVAL_EXPIRED");
    expect(errorCode((await env.decide("cancel", approval)).body)).toBe("APPROVAL_EXPIRED");
  });

  it("an overdue request is never shown as pending: reads record the expiry first", async () => {
    const approval = await env.pending();
    env.clock.advance(APPROVAL_PENDING_TTL_MS + 1);
    const pendingList = apiResultSchema(approvalListSchema).parse((await get(env.h, env.auth, "/api/approvals?lifecycle=pending")).body);
    if (!pendingList.ok) throw new Error("expected ok");
    expect(pendingList.data.approvals).toHaveLength(0);
    const expiredList = apiResultSchema(approvalListSchema).parse((await get(env.h, env.auth, "/api/approvals?lifecycle=expired")).body);
    if (!expiredList.ok) throw new Error("expected ok");
    expect(expiredList.data.approvals.map((item) => item.approvalId)).toEqual([approval.approvalId]);
  });

  it("an overdue request does not authorize anything and a fresh one can be requested (supersedes the expired one)", async () => {
    const approval = await env.pending();
    env.clock.advance(APPROVAL_PENDING_TTL_MS + 1);
    expect(env.h.container.projectDeps.approvalGate.evaluate({
      projectId: env.projectId,
      action: "destructive",
      canonicalTarget: approval.target,
      workspaceRoot: approval.scope,
      grantId: liveGrantId(env),
      cause: "destructive_action",
    })).toEqual({ status: "none" });
    const fresh = await env.pending();
    expect(fresh.approvalId).not.toBe(approval.approvalId);
    expect(fresh.supersedesApprovalId).toBe(approval.approvalId);
    expect(fresh.lifecycle).toBe("pending");
  });

  it("an approved approval stops being usable after its window", async () => {
    const approval = await env.pending();
    await env.decide("approve", approval);
    env.clock.advance(APPROVAL_USABLE_WINDOW_MS);
    const outcome = env.enforce({ action: "destructive", requestedPath: "src/a.txt" });
    expect(outcome.kind).toBe("approval");
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
  });
});

describe("binding: an approval covers exactly one action, target, scope, agent, session and run", () => {
  it("enforce consumes an approved approval once; the same action again needs a new approval", async () => {
    const approval = await env.pending();
    await env.decide("approve", approval);
    const first = env.enforce({ action: "destructive", requestedPath: "src/a.txt" });
    expect(first).toMatchObject({ kind: "granted", decision: { reason: "approval_consumed" }, consumed: { approvalId: approval.approvalId } });
    const second = env.enforce({ action: "destructive", requestedPath: "src/a.txt" });
    expect(second.kind).toBe("approval");
    if (second.kind !== "approval") throw new Error("expected approval");
    expect(second.approval.approvalId).not.toBe(approval.approvalId);
    expect(second.approval.lifecycle).toBe("pending");
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(1);
    expect(eventTypes()).toContain("ApprovalConsumed");
    const consumed = rows<{ kind: string; category: string }>(env, "SELECT kind, category FROM approval_audit WHERE kind = 'approval_consumed'");
    expect(consumed).toEqual([{ kind: "approval_consumed", category: "impactful_action" }]);
  });

  it("an approval for target X does not authorize target Y", async () => {
    const x = await env.pending("a.txt");
    await env.decide("approve", x);
    const y = env.enforce({ action: "destructive", requestedPath: "src/b.txt" });
    expect(y.kind).toBe("approval");
    if (y.kind !== "approval") throw new Error("expected approval");
    expect(y.approval.approvalId).not.toBe(x.approvalId);
    expect(y.approval.lifecycle).toBe("pending");
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
  });

  it("an approval for action A does not authorize action B on the same target", async () => {
    const destructive = await env.pending("a.txt");
    await env.decide("approve", destructive);
    const other = env.enforce({ action: "outside_workspace", requestedPath: "src/a.txt" });
    expect(other.kind).toBe("approval");
    if (other.kind !== "approval") throw new Error("expected approval");
    expect(other.approval.approvalId).not.toBe(destructive.approvalId);
  });

  it("an approval for run A does not authorize run B nor a run-less action", async () => {
    const runA = randomUUID();
    const runB = randomUUID();
    env.confirmedRuns.add(runA);
    env.confirmedRuns.add(runB);
    const approval = await env.pending("a.txt", { runId: runA });
    expect(approval.runId).toBe(runA);
    await env.decide("approve", approval);
    for (const runId of [runB, undefined]) {
      const outcome = env.enforce({ action: "destructive", requestedPath: "src/a.txt", ...(runId === undefined ? {} : { runId }) });
      expect(outcome.kind, String(runId)).toBe("approval");
      if (outcome.kind !== "approval") throw new Error("expected approval");
      expect(outcome.approval.approvalId).not.toBe(approval.approvalId);
    }
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    const granted = env.enforce({ action: "destructive", requestedPath: "src/a.txt", runId: runA });
    expect(granted).toMatchObject({ kind: "granted", consumed: { approvalId: approval.approvalId } });
  });

  it("an approval for agent A does not authorize agent B or an agent-less action", async () => {
    const agentRes = await command(env.h, env.auth, "agent.create", {
      name: "A", roleDescription: "r", instructions: "i", runtimeId: "runtime-a", lifecycle: "active",
    });
    const agentA = (agentRes.body as { data: { agentId: string } }).data.agentId;
    const agentB = ((await command(env.h, env.auth, "agent.create", {
      name: "B", roleDescription: "r", instructions: "i", runtimeId: "runtime-a", lifecycle: "active",
    })).body as { data: { agentId: string } }).data.agentId;
    const approval = await env.pending("a.txt", { agentId: agentA });
    await env.decide("approve", approval);
    for (const agentId of [agentB, undefined]) {
      const outcome = env.enforce({ action: "destructive", requestedPath: "src/a.txt", ...(agentId === undefined ? {} : { agentId }) });
      expect(outcome.kind).toBe("approval");
      if (outcome.kind !== "approval") throw new Error("expected approval");
      expect(outcome.approval.approvalId).not.toBe(approval.approvalId);
    }
    expect(env.enforce({ action: "destructive", requestedPath: "src/a.txt", agentId: agentA }).kind).toBe("granted");
    expect(rows(env, "SELECT actor FROM approval_audit WHERE kind = 'approval_consumed'")).toEqual([{ actor: `agent:${agentA}` }]);
  });

  it("the same relative spelling resolved after a symlink swap is a different target and needs a new approval", async () => {
    if (!symlinksSupported) return;
    fs.mkdirSync(path.join(env.workspace, "d1"));
    fs.mkdirSync(path.join(env.workspace, "d2"));
    fs.writeFileSync(path.join(env.workspace, "d1", "f.txt"), "1");
    fs.writeFileSync(path.join(env.workspace, "d2", "f.txt"), "2");
    linkDirectory(path.join(env.workspace, "d1"), path.join(env.workspace, "cur"));
    const first = await env.request({ requestedPath: path.join("cur", "f.txt") });
    if (!first.body.ok || first.body.data.approval === undefined) throw new Error("expected approval");
    await env.decide("approve", first.body.data.approval);
    fs.rmSync(path.join(env.workspace, "cur"));
    linkDirectory(path.join(env.workspace, "d2"), path.join(env.workspace, "cur"));
    const outcome = env.enforce({ action: "destructive", requestedPath: path.join("cur", "f.txt") });
    expect(outcome.kind).toBe("approval");
    if (outcome.kind !== "approval") throw new Error("expected approval");
    expect(outcome.approval.approvalId).not.toBe(first.body.data.approval.approvalId);
    expect(outcome.approval.target).toBe(fs.realpathSync(path.join(env.workspace, "d2", "f.txt")));
  });

  it("a request pending for a workspace that was retargeted can no longer be approved (SCOPE_REVOKED) and is cancelled", async () => {
    const approval = await env.pending();
    const second = path.join(env.dir.root, "ws2");
    fs.mkdirSync(second);
    const project = (await get(env.h, env.auth, `/api/projects/${env.projectId}`)).body as {
      data: { project: { updatedAt: string } };
    };
    const update = await command(env.h, env.auth, "project.update", {
      projectId: env.projectId,
      expectedUpdatedAt: project.data.project.updatedAt,
      workspacePath: second,
    });
    expect(update.status).toBe(200);
    const res = await env.decide("approve", approval);
    expect(res.status).toBe(409);
    expect(errorCode(res.body)).toBe("SCOPE_REVOKED");
    const detail = detailResult.parse((await env.detail(approval.approvalId)).body);
    if (!detail.ok) throw new Error("expected ok");
    expect(detail.data.approval.lifecycle).toBe("cancelled");
    expect(detail.data.audit.map((record) => [record.kind, record.actor, record.reasonCode])).toEqual([
      ["approval_requested", "user", "destructive_action"],
      ["approval_cancelled", "system", "scope_revoked"],
    ]);
  });

  it("a request pending for an archived project can no longer be approved (SCOPE_REVOKED), but it can still be denied", async () => {
    const approval = await env.pending("a.txt");
    const other = await env.pending("b.txt");
    await command(env.h, env.auth, "project.archive", { projectId: env.projectId });
    const res = await env.decide("approve", approval);
    expect(errorCode(res.body)).toBe("SCOPE_REVOKED");
    expect(rows(env, "SELECT outcome FROM approval_decisions")).toEqual([{ outcome: "cancelled" }]);
    expect((await env.decide("deny", other)).body).toMatchObject({ ok: true, data: { lifecycle: "denied" } });
  });

  it("a run-bound action is not dispatched until the user's run policy is confirmed (RUN_POLICY_NOT_CONFIRMED)", () => {
    const runId = randomUUID();
    const blocked = env.enforce({ action: "read", requestedPath: "src/a.txt", runId });
    expect(blocked).toMatchObject({ kind: "run_policy_not_confirmed", runId });
    expect(rows<{ kind: string; reason_code: string }>(env, "SELECT kind, reason_code FROM approval_audit WHERE category <> 'permission_change'")).toEqual([
      { kind: "run_policy_blocked", reason_code: "RUN_POLICY_NOT_CONFIRMED" },
    ]);
    env.confirmedRuns.add(runId);
    expect(env.enforce({ action: "read", requestedPath: "src/a.txt", runId })).toMatchObject({ kind: "granted" });
  });

  it("enforce with an action outside the P0 allow-list is refused without touching the filesystem", () => {
    const outcome = env.enforce({ action: "execute" as never, requestedPath: "src/a.txt" });
    expect(outcome).toMatchObject({ kind: "invalid" });
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(0);
    expect(rows(env, "SELECT * FROM approval_audit WHERE category <> 'permission_change'")).toHaveLength(0);
  });
});

describe("re-requesting after a decision", () => {
  it("a denied binding is asked again only on an explicit re-ask, visibly: the new request points to the denied one", async () => {
    const first = await env.pending();
    await env.decide("deny", first);
    const refused = await env.request({});
    expect(errorCode(refused.body)).toBe("APPROVAL_DENIED");
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(1);
    const again = await env.pending("a.txt", { reAsk: true });
    expect(again.approvalId).not.toBe(first.approvalId);
    expect(again.supersedesApprovalId).toBe(first.approvalId);
    expect(again.lifecycle).toBe("pending");
  });

  it("an approved approval is returned as is by approval.request (not consumed, not duplicated)", async () => {
    const approval = await env.pending();
    await env.decide("approve", approval);
    const again = await env.request({});
    if (!again.body.ok) throw new Error("expected ok");
    expect(again.body.data.approval).toMatchObject({ approvalId: approval.approvalId, lifecycle: "approved" });
    expect(again.body.data.decision.lifecycle).toBe("approval_required");
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(1);
  });
});

describe("reads", () => {
  it("lists newest first with filters and a cursor; detail carries the audit trail", async () => {
    const a = await env.pending("a.txt");
    const b = await env.pending("b.txt");
    const c = await env.pending("c.txt", { runId: randomUUID() });
    await env.decide("deny", a);
    const all = apiResultSchema(approvalListSchema).parse((await get(env.h, env.auth, "/api/approvals?limit=2")).body);
    if (!all.ok) throw new Error("expected ok");
    expect(all.data.approvals.map((x) => x.approvalId)).toEqual([c.approvalId, b.approvalId]);
    expect(all.data.nextCursor).toBeDefined();
    const next = apiResultSchema(approvalListSchema).parse(
      (await get(env.h, env.auth, `/api/approvals?limit=2&cursor=${all.data.nextCursor ?? ""}`)).body,
    );
    if (!next.ok) throw new Error("expected ok");
    expect(next.data.approvals.map((x) => x.approvalId)).toEqual([a.approvalId]);
    expect(next.data.nextCursor).toBeUndefined();

    const denied = apiResultSchema(approvalListSchema).parse((await get(env.h, env.auth, "/api/approvals?lifecycle=denied")).body);
    expect(denied.ok && denied.data.approvals.map((x) => x.approvalId)).toEqual([a.approvalId]);
    const byRun = apiResultSchema(approvalListSchema).parse((await get(env.h, env.auth, `/api/approvals?runId=${c.runId ?? ""}`)).body);
    expect(byRun.ok && byRun.data.approvals.map((x) => x.approvalId)).toEqual([c.approvalId]);
    const byProject = apiResultSchema(approvalListSchema).parse((await get(env.h, env.auth, `/api/approvals?projectId=${randomUUID()}`)).body);
    expect(byProject.ok && byProject.data.approvals).toEqual([]);
  });

  it("malformed ids and queries are VALIDATION_FAILED; an unknown id is APPROVAL_NOT_FOUND; no query accepts a path", async () => {
    for (const url of [
      "/api/approvals/not-a-uuid",
      "/api/approvals?limit=0",
      "/api/approvals?limit=201",
      "/api/approvals?lifecycle=unknown",
      "/api/approvals?projectId=nope",
      "/api/approvals?path=/etc/passwd",
      "/api/approvals?cursor=-1",
    ]) {
      const res = await get(env.h, env.auth, url);
      expect(res.status, url).toBe(400);
      expect(errorCode(res.body)).toBe("VALIDATION_FAILED");
    }
    const missing = await get(env.h, env.auth, `/api/approvals/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(errorCode(missing.body)).toBe("APPROVAL_NOT_FOUND");
  });

  it("error bodies carry no stack and no internal location; events carry no filesystem path", async () => {
    const approval = await env.pending();
    const bodies = [
      await get(env.h, env.auth, "/api/approvals/not-a-uuid"),
      await get(env.h, env.auth, `/api/approvals/${randomUUID()}`),
      await env.decide("approve", { approvalId: randomUUID(), bindingHash: approval.bindingHash }),
      await env.request({ requestedPath: "src/missing.txt" }),
    ];
    for (const res of bodies) {
      expect(JSON.stringify(res.body)).not.toMatch(/stack|\n\s+at |node_modules|agent-os-approvals/);
    }
    await env.decide("approve", approval);
    for (const event of env.published.filter((e) => e.entityType === "approval" || e.entityType === "permission")) {
      expect(JSON.stringify(event.payload), event.eventType).not.toContain(env.dir.root);
    }
  });
});
