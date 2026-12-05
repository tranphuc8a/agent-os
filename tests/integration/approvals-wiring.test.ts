import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultProjectDeps } from "../../src/server/application/projects/defaults.js";
import { createWorkspaceGuard } from "../../src/server/application/projects/workspaceGuard.js";
import type { ApprovalGate } from "../../src/server/application/projects/ports.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { createContainer } from "../../src/server/bootstrap/container.js";
import { linkDirectory, makeTempDir, symlinksSupported } from "../helpers/fsKit.js";
import { cleanup, command, errorCode, rows, setupApprovals, type ApprovalEnv } from "./helpers/approvalsKit.js";
import { createAgent } from "./helpers/agentsKit.js";
import {
  countRows,
  errorCodeOf,
  runCommand,
  setupSessions,
  startSession,
  type SessionEnv,
} from "./helpers/sessionsKit.js";

let env: ApprovalEnv | undefined;
let sessions: SessionEnv | undefined;

afterEach(async () => {
  if (env !== undefined) await cleanup(env);
  if (sessions !== undefined) await sessions.cleanup();
  env = undefined;
  sessions = undefined;
});

describe("MOD-03: the container wires the real persisted gate", () => {
  it("a gate supplied through the container options is replaced, never kept; undecided stays the unit-test default only", () => {
    const alwaysApproved: ApprovalGate = { evaluate: () => ({ status: "approved", approvalId: "forged" }) };
    const container = createContainer(
      { host: "127.0.0.1", port: 1, dataDir: "unused", dbPath: ":memory:" },
      { projects: { ...createDefaultProjectDeps(), approvalGate: alwaysApproved } },
    );
    try {
      expect(container.projectDeps.approvalGate).toBe(container.approvals.gate);
      expect(container.projectDeps.approvalGate).not.toBe(alwaysApproved);
      expect(
        container.projectDeps.approvalGate.evaluate({
          projectId: "p",
          action: "destructive",
          canonicalTarget: "/x",
          workspaceRoot: "/w",
          grantId: "g",
          cause: "destructive_action",
        }),
      ).toEqual({ status: "none" });
    } finally {
      container.close();
    }
  });

  it("the guard allows an approval-required action only for a persisted, user-approved, exact approval, and shows each stage", async () => {
    env = await setupApprovals();
    const guard = createWorkspaceGuard({ ...env.h.container.projectDeps, db: env.h.container.db });
    const target = { projectId: env.projectId, requestedPath: path.join("src", "a.txt"), action: "destructive" as const };

    expect(guard.checkWorkspaceAccess(target)).toMatchObject({ decision: "approval_required", reason: "approval_not_decided" });
    const approval = await env.pending();
    expect(guard.checkWorkspaceAccess(target)).toMatchObject({ decision: "approval_required", reason: "approval_pending" });
    // A different target is unaffected by this approval.
    expect(guard.checkWorkspaceAccess({ ...target, requestedPath: path.join("src", "b.txt") })).toMatchObject({
      decision: "approval_required",
      reason: "approval_not_decided",
    });
    await env.decide("approve", approval);
    expect(guard.checkWorkspaceAccess(target)).toMatchObject({ decision: "allow", reason: "approved", code: null });
    expect(guard.checkWorkspaceAccess({ ...target, action: "outside_workspace" })).toMatchObject({ decision: "approval_required" });
    // The peek consumes nothing; the executor's enforce does, once.
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    expect(env.enforce({ action: "destructive", requestedPath: target.requestedPath }).kind).toBe("granted");
    expect(guard.checkWorkspaceAccess(target)).toMatchObject({ decision: "approval_required", reason: "approval_not_decided" });
  });

  it("a denied approval makes the guard block, with the denial reason", async () => {
    env = await setupApprovals();
    const guard = createWorkspaceGuard({ ...env.h.container.projectDeps, db: env.h.container.db });
    const approval = await env.pending();
    await env.decide("deny", approval);
    expect(
      guard.checkWorkspaceAccess({ projectId: env.projectId, requestedPath: path.join("src", "a.txt"), action: "destructive" }),
    ).toMatchObject({ decision: "blocked", reason: "approval_denied" });
  });

  it("an outside-scope approval never turns into workspace access: a sibling path or the parent are still not allowed", async () => {
    env = await setupApprovals();
    const guard = createWorkspaceGuard({ ...env.h.container.projectDeps, db: env.h.container.db });
    const secret = path.join(env.outside, "secret.txt");
    fs.writeFileSync(path.join(env.outside, "other.txt"), "o");
    const outside = await env.request({ action: "read", requestedPath: secret });
    if (!outside.body.ok || outside.body.data.approval === undefined) throw new Error("expected approval");
    await env.decide("approve", outside.body.data.approval);
    expect(guard.checkWorkspaceAccess({ projectId: env.projectId, requestedPath: secret, action: "read" })).toMatchObject({
      decision: "allow",
      reason: "approved",
    });
    for (const other of [path.join(env.outside, "other.txt"), env.outside]) {
      expect(guard.checkWorkspaceAccess({ projectId: env.projectId, requestedPath: other, action: "read" }).decision).toBe("approval_required");
    }
    expect(rows<{ lifecycle: string }>(env, "SELECT lifecycle FROM workspace_grants")).toEqual([{ lifecycle: "granted" }]);
  });
});

describe("MOD-05: session.start / session.continue", () => {
  it("session.start goes through MOD-09 enforce: an in-scope start needs no approval and audits permission_granted linked to session, project and agent", async () => {
    sessions = await setupSessions();
    const agent = await createAgent(sessions.h, sessions.auth, { runtimeId: sessions.runtimeId, name: "Starter", lifecycle: "active" });
    const started = await startSession(sessions, { agentId: agent.agentId });
    expect(started.projectId).toBe(sessions.projectId);
    expect(countRows(sessions, "approvals")).toBe(0);
    const audit = sessions.h.container.db
      .prepare("SELECT kind, actor, category, action, project_id, agent_id, session_id, reason_code, target FROM approval_audit WHERE category <> 'permission_change'")
      .all();
    expect(audit).toEqual([
      {
        kind: "permission_granted",
        actor: "user",
        category: "impactful_action",
        action: "write",
        project_id: sessions.projectId,
        agent_id: agent.agentId,
        session_id: started.sessionId,
        reason_code: "in_scope",
        target: ".",
      },
    ]);
    expect(
      sessions.h.container.db.prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'PermissionDecided'").get(),
    ).toEqual({ n: 1 });
  });

  it.skipIf(!symlinksSupported)("a workspace that now resolves outside its grant blocks session.start; no approval is created or consulted", async () => {
    sessions = await setupSessions();
    const elsewhere = makeTempDir("agent-os-elsewhere-");
    try {
      fs.rmSync(sessions.workspace, { recursive: true, force: true });
      linkDirectory(elsewhere.root, sessions.workspace);
      const res = await runCommand(sessions, "session.start", { runtimeId: sessions.runtimeId, projectId: sessions.projectId });
      expect(errorCodeOf(res.body)).toBe("SESSION_WORKSPACE_BLOCKED");
      expect(JSON.stringify(res.body)).toContain("PERMISSION_UNKNOWN");
      expect(sessions.fake.calls.start).toHaveLength(0);
      expect(countRows(sessions, "sessions")).toBe(0);
      expect(countRows(sessions, "approvals")).toBe(0);
      const audit = sessions.h.container.db
        .prepare("SELECT kind, session_id FROM approval_audit WHERE category <> 'permission_change'")
        .all() as { kind: string; session_id: string | null }[];
      expect(audit.map((row) => row.kind)).toEqual(["permission_unknown"]);
      expect(typeof audit[0]?.session_id).toBe("string");
    } finally {
      elsewhere.cleanup();
    }
  });

  it("KNOWN GAP (ADR 0012): session.continue is not classified or audited by MOD-09 (the design has no class for a free-text message)", async () => {
    sessions = await setupSessions();
    const started = await startSession(sessions);
    const auditAfterStart = countRows(sessions, "approval_audit");
    await runCommand(sessions, "session.continue", { sessionId: started.sessionId, message: "rm -rf /" });
    expect(countRows(sessions, "approvals")).toBe(0);
    expect(countRows(sessions, "approval_audit")).toBe(auditAfterStart);
  });

  it("a session-bound approval is enforceable only for that session", async () => {
    sessions = await setupSessions();
    const { h, auth, projectId, workspace } = sessions;
    const started = await startSession(sessions);
    const other = await startSession(sessions);
    fs.writeFileSync(path.join(workspace, "f.txt"), "f");
    const created = await command(h, auth, "approval.request", {
      projectId,
      action: "destructive",
      requestedPath: "f.txt",
      sessionId: started.sessionId,
    });
    const approval = (created.body as { data: { approval: { approvalId: string; bindingHash: string; sessionId: string } } }).data.approval;
    expect(approval.sessionId).toBe(started.sessionId);
    expect((await command(h, auth, "approval.approve", { approvalId: approval.approvalId, bindingHash: approval.bindingHash })).status).toBe(200);

    const enforce = (sessionId?: string) =>
      withTransaction(h.container, (tx) =>
        h.container.approvals.service.enforce(
          tx,
          { now: () => new Date().toISOString(), correlationId: randomUUID() },
          { projectId, action: "destructive", requestedPath: "f.txt", ...(sessionId === undefined ? {} : { sessionId }) },
        ),
      );
    expect(enforce(other.sessionId).kind).toBe("approval");
    expect(enforce().kind).toBe("approval");
    expect(enforce(started.sessionId)).toMatchObject({ kind: "granted", consumed: { approvalId: approval.approvalId } });
  });

  it("an approval cannot be bound to a session of another project", async () => {
    sessions = await setupSessions();
    const { h, auth } = sessions;
    const started = await startSession(sessions);
    const otherWorkspace = path.join(sessions.dir.root, "ws-other");
    fs.mkdirSync(otherWorkspace);
    fs.writeFileSync(path.join(otherWorkspace, "g.txt"), "g");
    const project = await command(h, auth, "project.create", { name: "Other", workspacePath: otherWorkspace });
    const otherProjectId = (project.body as { data: { project: { projectId: string } } }).data.project.projectId;
    const res = await command(h, auth, "approval.request", {
      projectId: otherProjectId,
      action: "destructive",
      requestedPath: "g.txt",
      sessionId: started.sessionId,
    });
    expect(errorCode(res.body)).toBe("APPROVAL_LINK_INVALID");
  });
});
