import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPROVAL_PENDING_TTL_MS,
  APPROVAL_USABLE_WINDOW_MS,
  apiResultSchema,
  auditListSchema,
  type ApiResult,
  type AuditList,
} from "../../src/shared/contracts/index.js";
import { withTransaction } from "../../src/server/application/unitOfWork.js";
import { bindingHashOf } from "../../src/server/domain/permissions/binding.js";
import { insertDecision } from "../../src/server/infrastructure/sqlite/approvalRepository.js";
import { openDatabase, type Db } from "../../src/server/infrastructure/sqlite/database.js";
import { runMigrations } from "../../src/server/infrastructure/sqlite/migrationRunner.js";
import { MIGRATIONS } from "../../src/server/infrastructure/sqlite/migrations.js";
import { makeTempDir } from "../helpers/fsKit.js";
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
afterEach(async () => {
  await cleanup(env);
});

const SRC_A = path.join("src", "a.txt");
const destructiveA = { action: "destructive" as const, requestedPath: SRC_A };

/** `project.update` of the workspace path; returns the HTTP status. */
async function retarget(e: ApprovalEnv, workspacePath: string): Promise<number> {
  const updatedAt = rows<{ updated_at: string }>(e, "SELECT updated_at FROM projects")[0]?.updated_at;
  const res = await command(e.h, e.auth, "project.update", {
    projectId: e.projectId,
    expectedUpdatedAt: updatedAt,
    workspacePath,
  });
  return res.status;
}

async function auditPage(e: ApprovalEnv, query: string): Promise<AuditList> {
  const res = await get(e.h, e.auth, `/api/audit${query}`);
  const parsed = apiResultSchema(auditListSchema).parse(res.body);
  if (!parsed.ok) throw new Error(`audit list failed: ${parsed.error.code}`);
  return parsed.data;
}

describe("M1: an approval is bound to the grant, not only to the root (grant A -> B -> A)", () => {
  it("an approved approval is not reused after the grant was revoked and re-issued for the same root", async () => {
    env = await setupApprovals();
    const approval = await env.pending("a.txt");
    await env.decide("approve", approval);
    const firstGrant = liveGrantId(env);

    const other = path.join(env.dir.root, "other");
    fs.mkdirSync(other);
    expect(await retarget(env, other)).toBe(200);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "refused" });
    expect(await retarget(env, env.workspace)).toBe(200);
    expect(liveGrantId(env)).not.toBe(firstGrant);

    const after = env.enforce(destructiveA);
    expect(after).toMatchObject({ kind: "approval", created: true });
    expect(after.kind === "approval" && after.approval.approvalId).not.toBe(approval.approvalId);
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    // The new request is bound to the new grant: another binding hash, another grant id.
    const stored = rows<{ approval_id: string; grant_id: string; binding_hash: string }>(
      env,
      "SELECT approval_id, grant_id, binding_hash FROM approvals ORDER BY seq",
    );
    expect(stored).toHaveLength(2);
    expect(stored[0]?.grant_id).toBe(firstGrant);
    expect(stored[1]?.grant_id).toBe(liveGrantId(env));
    expect(stored[1]?.binding_hash).not.toBe(stored[0]?.binding_hash);
  });

  it("an approval that was pending before the grant round trip can no longer be approved (SCOPE_REVOKED)", async () => {
    env = await setupApprovals();
    const approval = await env.pending("a.txt");
    const other = path.join(env.dir.root, "other");
    fs.mkdirSync(other);
    await retarget(env, other);
    await retarget(env, env.workspace);
    const res = await env.decide("approve", approval);
    expect(res.status).toBe(409);
    expect(errorCode(res.body)).toBe("SCOPE_REVOKED");
    expect(rows(env, "SELECT outcome, actor FROM approval_decisions")).toEqual([{ outcome: "cancelled", actor: "system" }]);
  });

  it("a row written before migration 9 (no grant id) is never usable, even when its binding hash matches (fail-closed)", async () => {
    env = await setupApprovals();
    const grantId = liveGrantId(env);
    const root = fs.realpathSync(env.workspace);
    const target = path.join(root, "src", "a.txt");
    const hash = bindingHashOf({ projectId: env.projectId, action: "destructive", target, scope: root, grantId });
    const legacyId = randomUUID();
    const db = env.h.container.db;
    db.prepare(
      `INSERT INTO approvals (approval_id, project_id, action, cause, target, scope, binding_hash, reason,
         consequences_json, requested_by, correlation_id, created_at, expires_at)
       VALUES (?, ?, 'destructive', 'destructive_action', ?, ?, ?, 'r', '[]', 'application', ?, ?, ?)`,
    ).run(
      legacyId,
      env.projectId,
      target,
      root,
      hash,
      randomUUID(),
      new Date(env.clock.ms).toISOString(),
      new Date(env.clock.ms + APPROVAL_PENDING_TTL_MS).toISOString(),
    );
    insertDecision(db, {
      approvalId: legacyId,
      outcome: "approved",
      actor: "user",
      usableUntil: new Date(env.clock.ms + APPROVAL_USABLE_WINDOW_MS).toISOString(),
      correlationId: randomUUID(),
      decidedAt: new Date(env.clock.ms + 1).toISOString(),
    });
    env.clock.advance(2);
    const guarded = env.h.container.projectDeps.approvalGate.evaluate({
      projectId: env.projectId,
      action: "destructive",
      canonicalTarget: target,
      workspaceRoot: root,
      grantId,
      cause: "destructive_action",
    });
    expect(guarded).toEqual({ status: "none" });
    const outcome = env.enforce(destructiveA);
    expect(outcome).toMatchObject({ kind: "approval", created: true });
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
  });

  it("a legacy pending row cannot be approved either (SCOPE_REVOKED)", async () => {
    env = await setupApprovals();
    const legacyId = randomUUID();
    const root = fs.realpathSync(env.workspace);
    const hash = "b".repeat(64);
    env.h.container.db
      .prepare(
        `INSERT INTO approvals (approval_id, project_id, action, cause, target, scope, binding_hash, reason,
           consequences_json, requested_by, correlation_id, created_at, expires_at)
         VALUES (?, ?, 'destructive', 'destructive_action', ?, ?, ?, 'r', '[]', 'application', ?, ?, ?)`,
      )
      .run(
        legacyId,
        env.projectId,
        path.join(root, "src", "a.txt"),
        root,
        hash,
        randomUUID(),
        new Date(env.clock.ms).toISOString(),
        new Date(env.clock.ms + APPROVAL_PENDING_TTL_MS).toISOString(),
      );
    const res = await env.decide("approve", { approvalId: legacyId, bindingHash: hash });
    expect(errorCode(res.body)).toBe("SCOPE_REVOKED");
  });
});

describe("M2: a denial reaches the workflow and cannot be bypassed by asking again", () => {
  it("after a denial, repeated requests and enforce calls answer denied and create no pending request", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    for (let i = 0; i < 5; i += 1) {
      const res = await env.request({ requestedPath: SRC_A });
      expect(res.status, `request ${i}`).toBe(422);
      expect(errorCode(res.body)).toBe("APPROVAL_DENIED");
      expect(env.enforce(destructiveA)).toMatchObject({
        kind: "refused",
        code: "APPROVAL_DENIED",
        decision: { lifecycle: "denied", reason: "approval_denied" },
      });
    }
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(1);
    expect(rows(env, "SELECT * FROM approval_decisions WHERE outcome = 'denied'")).toHaveLength(1);
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    // Every refused attempt is itself audited as a denial.
    expect(rows(env, "SELECT * FROM approval_audit WHERE kind = 'permission_denied' AND reason_code = 'approval_denied'")).toHaveLength(10);
  });

  it("only an explicit re-ask opens a new request, and it points to the denied one", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    const again = await env.pending("a.txt", { reAsk: true });
    expect(again.approvalId).not.toBe(first.approvalId);
    expect(again.supersedesApprovalId).toBe(first.approvalId);
    expect(again.lifecycle).toBe("pending");
    // While that request is pending the executor sees it pending, not denied.
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "approval", created: false });
    await env.decide("approve", again);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "granted", consumed: { approvalId: again.approvalId } });
  });

  it("an explicit re-ask without a prior denial changes nothing; a malformed flag is rejected", async () => {
    env = await setupApprovals();
    const a = await env.pending("a.txt", { reAsk: true });
    const same = await env.pending("a.txt", { reAsk: true });
    expect(same.approvalId).toBe(a.approvalId);
    const bad = await command(env.h, env.auth, "approval.request", { projectId: env.projectId, ...destructiveA, reAsk: "yes" });
    expect(bad.status).toBe(400);
  });

  it("a cancelled or expired request is asked again normally (no denial involved)", async () => {
    env = await setupApprovals();
    const cancelled = await env.pending("a.txt");
    await env.decide("cancel", cancelled);
    const second = await env.pending("a.txt");
    expect(second.supersedesApprovalId).toBe(cancelled.approvalId);
    env.clock.advance(APPROVAL_PENDING_TTL_MS);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "approval", created: true });
  });

  it("the raw guard still blocks with the denial reason", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    const decision = env.h.container.projectDeps.approvalGate.evaluate({
      projectId: env.projectId,
      action: "destructive",
      canonicalTarget: first.target,
      workspaceRoot: first.scope,
      grantId: liveGrantId(env),
      cause: "destructive_action",
    });
    expect(decision).toEqual({ status: "denied", approvalId: first.approvalId });
  });
});

describe("M3: enforce without approvals (the mode session.start uses)", () => {
  const enforceWithoutApprovals = (e: ApprovalEnv, input: { action: "destructive" | "write"; requestedPath: string }) =>
    withTransaction(e.h.container, (tx) =>
      e.h.container.approvals.service.enforce(tx, e.ctx(), { projectId: e.projectId, ...input }, { approvals: false }),
    );

  it("a normal in-scope action is granted and audited, exactly like enforce", async () => {
    env = await setupApprovals();
    expect(enforceWithoutApprovals(env, { action: "write", requestedPath: "." })).toMatchObject({
      kind: "granted",
      check: { insideWorkspace: true },
    });
    expect(rows(env, "SELECT * FROM approval_audit WHERE kind = 'permission_granted'")).toHaveLength(1);
  });

  it("an action that needs approval is refused (APPROVAL_REQUIRED): nothing is requested and an approved approval is not consumed", async () => {
    env = await setupApprovals();
    const outcome = enforceWithoutApprovals(env, destructiveA);
    expect(outcome).toMatchObject({ kind: "refused", code: "APPROVAL_REQUIRED", decision: { lifecycle: "approval_required" } });
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(0);
    const approval = await env.pending("a.txt");
    await env.decide("approve", approval);
    expect(enforceWithoutApprovals(env, destructiveA)).toMatchObject({ kind: "refused", code: "APPROVAL_REQUIRED" });
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(1);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "granted" });
  });
});

describe("M4: permission changes are audited in the same transaction and readable", () => {
  it("create, retarget and archive each leave permission_change records tied to the grant and the command", async () => {
    env = await setupApprovals();
    const firstGrant = liveGrantId(env);
    const other = path.join(env.dir.root, "other");
    fs.mkdirSync(other);
    await retarget(env, other);
    const secondGrant = liveGrantId(env);
    await command(env.h, env.auth, "project.archive", { projectId: env.projectId });

    const page = await auditPage(env, `?category=permission_change&projectId=${env.projectId}&limit=50`);
    const oldestFirst = [...page.records].reverse();
    expect(oldestFirst.map((r) => [r.kind, r.grantId, r.actor, r.action])).toEqual([
      ["grant_created", firstGrant, "user", "permission_change"],
      ["grant_revoked", firstGrant, "user", "permission_change"],
      ["grant_created", secondGrant, "user", "permission_change"],
      ["grant_revoked", secondGrant, "user", "permission_change"],
    ]);
    expect(oldestFirst[1]?.detail).toMatchObject({ previousLifecycle: "granted", newLifecycle: "revoked" });
    expect(oldestFirst[2]?.detail).toMatchObject({ newLifecycle: "granted", newRoot: fs.realpathSync(other) });
    const events = rows<{ event_id: string }>(env, "SELECT event_id FROM events WHERE event_type = 'WorkspaceGrantChanged'");
    for (const record of page.records) {
      expect(events.map((e) => e.event_id)).toContain(record.evidence[0]?.eventId);
    }
  });

  it("a grant change and its audit record commit or roll back together", async () => {
    env = await setupApprovals();
    const db = env.h.container.db;
    const auditBefore = rows<{ n: number }>(env, "SELECT COUNT(*) AS n FROM approval_audit")[0]?.n;
    const eventsBefore = rows<{ n: number }>(env, "SELECT COUNT(*) AS n FROM events")[0]?.n;
    db.exec(
      "CREATE TRIGGER c2_fail BEFORE INSERT ON approval_audit WHEN NEW.kind = 'grant_created' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    );
    const other = path.join(env.dir.root, "second-ws");
    fs.mkdirSync(other);
    const res = await command(env.h, env.auth, "project.create", { name: "Second", workspacePath: other });
    expect(res.status).toBe(500);
    expect(rows(env, "SELECT * FROM projects")).toHaveLength(1);
    expect(rows(env, "SELECT * FROM workspace_grants")).toHaveLength(1);
    expect(rows<{ n: number }>(env, "SELECT COUNT(*) AS n FROM approval_audit")[0]?.n).toBe(auditBefore);
    expect(rows<{ n: number }>(env, "SELECT COUNT(*) AS n FROM events")[0]?.n).toBe(eventsBefore);
    db.exec("DROP TRIGGER c2_fail");
    const ok = await command(env.h, env.auth, "project.create", { name: "Second", workspacePath: other });
    expect(ok.status).toBe(200);
    expect(rows<{ n: number }>(env, "SELECT COUNT(*) AS n FROM approval_audit WHERE kind = 'grant_created'")[0]?.n).toBe(2);
  });

  it("GET /api/audit pages newest first with a stable cursor, filters by project and category", async () => {
    env = await setupApprovals();
    for (const name of ["a.txt", "b.txt", "c.txt"]) await env.pending(name);
    const total = rows<{ n: number }>(env, "SELECT COUNT(*) AS n FROM approval_audit")[0]?.n ?? 0;
    expect(total).toBe(4);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await auditPage(env, `?limit=2${cursor === undefined ? "" : `&cursor=${cursor}`}`);
      seen.push(...page.records.map((r) => r.auditRecordId));
      pages += 1;
      if (pages === 1) {
        // New records arriving between two page reads must not shift the next page.
        await env.pending("a.txt", { requestedPath: path.join("src", "a.txt"), reAsk: true });
        await env.request({ action: "read", requestedPath: SRC_A });
      }
      if (page.nextCursor === undefined) break;
      cursor = page.nextCursor;
    }
    expect(pages).toBe(2);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(total);

    const approvals = await auditPage(env, `?category=approval&projectId=${env.projectId}`);
    expect(approvals.records.length).toBeGreaterThanOrEqual(3);
    expect(approvals.records.every((r) => r.action === "approval" && r.projectId === env.projectId)).toBe(true);
    const none = await auditPage(env, `?projectId=${randomUUID()}`);
    expect(none.records).toEqual([]);
  });

  it("only a user session can read the audit; bad queries are rejected without echoing input", async () => {
    env = await setupApprovals();
    expect((await get(env.h, null, "/api/audit")).status).toBe(401);
    expect((await get(env.h, env.auth, "/api/audit?limit=0")).status).toBe(400);
    expect((await get(env.h, env.auth, "/api/audit?limit=9999")).status).toBe(400);
    expect((await get(env.h, env.auth, "/api/audit?category=bogus")).status).toBe(400);
    expect((await get(env.h, env.auth, "/api/audit?cursor=abc")).status).toBe(400);
    expect((await get(env.h, env.auth, "/api/audit?projectId=../../etc/passwd")).status).toBe(400);
    expect((await get(env.h, env.auth, "/api/audit?extra=1")).status).toBe(400);
  });

  it("the audit response never carries the data directory or a stack", async () => {
    const dir = makeTempDir("agent-os-audit-");
    try {
      env = await setupApprovals({ persistent: true, dir });
      await env.pending("a.txt");
      const res = await get(env.h, env.auth, "/api/audit?limit=200");
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(path.join(dir.root, "data"));
      expect(text).not.toMatch(/stack|node_modules|\.db\b/i);
      expect(res.body.ok).toBe(true);
    } finally {
      // cleanup(env) in afterEach also removes dir
    }
  });
});

describe("L1: a backlog of overdue pending requests never blocks a new request", () => {
  it("150 overdue pending requests are all swept before the first new request (no false APPROVAL_NOT_PERSISTED)", async () => {
    env = await setupApprovals();
    for (let i = 0; i < 150; i += 1) fs.writeFileSync(path.join(env.workspace, "src", `f${i}.txt`), "x");
    for (let i = 0; i < 150; i += 1) await env.pending(`f${i}.txt`);
    env.clock.advance(APPROVAL_PENDING_TTL_MS);
    const first = await env.request({ requestedPath: path.join("src", "f149.txt") });
    expect(first.status).toBe(200);
    expect(first.body.ok && first.body.data.decision.lifecycle).toBe("approval_required");
    expect(rows(env, "SELECT * FROM approval_decisions WHERE outcome = 'expired'")).toHaveLength(150);
    expect(rows(env, "SELECT * FROM approval_audit WHERE kind = 'approval_expired'")).toHaveLength(150);
  }, 120000);
});

describe("L4: the user can withdraw an approved approval nobody used yet", () => {
  it("cancel turns an unconsumed approved approval into cancelled, audited, and enforce no longer grants it", async () => {
    env = await setupApprovals();
    const approval = await env.pending("a.txt");
    await env.decide("approve", approval);
    env.clock.advance(1000);
    const res = await env.decide("cancel", approval);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      data: { lifecycle: "cancelled", revokedAt: new Date(env.clock.ms).toISOString() },
    });
    const detail = detailResult.parse((await env.detail(approval.approvalId)).body);
    if (!detail.ok) throw new Error("expected ok");
    expect(detail.data.approval.lifecycle).toBe("cancelled");
    expect(detail.data.audit.map((r) => [r.kind, r.actor, r.reasonCode])).toEqual([
      ["approval_requested", "user", "destructive_action"],
      ["approval_approved", "user", undefined],
      ["approval_cancelled", "user", "approved_withdrawn"],
    ]);
    // Not usable any more: a new request is needed, and nothing was consumed.
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "approval", created: true });
    expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    // The decision row is untouched: nothing was deleted or rewritten.
    expect(rows(env, "SELECT outcome FROM approval_decisions")).toEqual([{ outcome: "approved" }]);
    expect(rows(env, "SELECT * FROM approval_revocations")).toHaveLength(1);
    // Withdrawing twice, or deciding afterwards, is refused.
    expect(errorCode((await env.decide("cancel", approval)).body)).toBe("APPROVAL_CANCELLED");
    expect(errorCode((await env.decide("approve", approval)).body)).toBe("APPROVAL_CANCELLED");
  });

  it("lists a withdrawn approval as cancelled, not approved", async () => {
    env = await setupApprovals();
    const approval = await env.pending("a.txt");
    await env.decide("approve", approval);
    await env.decide("cancel", approval);
    const ids = async (lifecycle: string): Promise<string[]> => {
      const res = await get(env.h, env.auth, `/api/approvals?lifecycle=${lifecycle}`);
      const body = res.body as ApiResult<{ approvals: { approvalId: string }[] }>;
      if (!body.ok) throw new Error("expected ok");
      return body.data.approvals.map((a) => a.approvalId);
    };
    expect(await ids("cancelled")).toEqual([approval.approvalId]);
    expect(await ids("approved")).toEqual([]);
  });

  it("an approval that an action already used cannot be withdrawn", async () => {
    env = await setupApprovals();
    const approval = await env.pending("a.txt");
    await env.decide("approve", approval);
    expect(env.enforce(destructiveA).kind).toBe("granted");
    const res = await env.decide("cancel", approval);
    expect(res.status).toBe(409);
    expect(errorCode(res.body)).toBe("APPROVAL_ALREADY_DECIDED");
    expect(rows(env, "SELECT * FROM approval_revocations")).toHaveLength(0);
  });

  it("an approved approval whose usable window ended has nothing left to withdraw", async () => {
    env = await setupApprovals();
    const approval = await env.pending("a.txt");
    await env.decide("approve", approval);
    env.clock.advance(APPROVAL_USABLE_WINDOW_MS);
    const res = await env.decide("cancel", approval);
    expect(errorCode(res.body)).toBe("APPROVAL_EXPIRED");
    expect(rows(env, "SELECT * FROM approval_revocations")).toHaveLength(0);
  });

  it("the database itself refuses to consume a revoked approval and to revoke anything but an unconsumed approved one", async () => {
    env = await setupApprovals();
    const db = env.h.container.db;
    const pending = await env.pending("a.txt");
    const approved = await env.pending("b.txt");
    await env.decide("approve", approved);
    const at = new Date(env.clock.ms + 1).toISOString();
    const revoke = (approvalId: string) =>
      db
        .prepare("INSERT INTO approval_revocations (approval_id, actor, correlation_id, revoked_at) VALUES (?, 'user', ?, ?)")
        .run(approvalId, randomUUID(), at);
    expect(() => revoke(pending.approvalId)).toThrow(/only an approved, unconsumed/);
    expect(() =>
      db
        .prepare("INSERT INTO approval_revocations (approval_id, actor, correlation_id, revoked_at) VALUES (?, 'system', ?, ?)")
        .run(approved.approvalId, randomUUID(), at),
    ).toThrow(/CHECK/);
    revoke(approved.approvalId);
    expect(() =>
      db
        .prepare("INSERT INTO approval_consumptions (approval_id, consumed_at, correlation_id) VALUES (?, ?, ?)")
        .run(approved.approvalId, at, randomUUID()),
    ).toThrow(/revoked approval cannot be consumed/);
    for (const sql of [
      "UPDATE approval_revocations SET actor = 'user'",
      "DELETE FROM approval_revocations",
      "INSERT OR REPLACE INTO approval_revocations SELECT * FROM approval_revocations",
    ]) {
      expect(() => db.exec(sql), sql).toThrow(/append-only/);
    }
  });
});

describe("migration 9 on a database that already holds version-8 data", () => {
  const open = (): Db => {
    const db = openDatabase(":memory:");
    runMigrations(db, MIGRATIONS.slice(0, 8));
    return db;
  };

  it("keeps approvals (grant NULL = fail-closed) and audit rows with their seq, and the new kinds and triggers work", () => {
    const db = open();
    try {
      db.pragma("foreign_keys = OFF");
      const stamp = "2026-12-05T10:00:00.000Z";
      db.prepare(
        `INSERT INTO approvals (approval_id, project_id, action, cause, target, scope, binding_hash, reason,
           consequences_json, requested_by, correlation_id, created_at, expires_at)
         VALUES ('11111111-1111-4111-8111-111111111111', 'p', 'destructive', 'destructive_action', '/t', '/s', ?, 'r', '[]', 'application', 'c', ?, '2026-12-05T10:30:00.000Z')`,
      ).run("a".repeat(64), stamp);
      for (const id of ["a1", "a2", "a3"]) {
        db.prepare(
          `INSERT INTO approval_audit (audit_id, actor, category, kind, approval_id, project_id, outcome, evidence_json, correlation_id, occurred_at)
           VALUES (?, 'user', 'approval', 'approval_requested', '11111111-1111-4111-8111-111111111111', 'p', 'recorded', '[]', 'c', ?)`,
        ).run(id, stamp);
      }
      db.pragma("foreign_keys = ON");
      expect(runMigrations(db, MIGRATIONS.slice(0, 9))).toEqual({ applied: [9], currentVersion: 9 });

      expect(db.prepare("SELECT grant_id FROM approvals").all()).toEqual([{ grant_id: null }]);
      expect(db.prepare("SELECT seq, audit_id, grant_id, agent_id, detail_json FROM approval_audit ORDER BY seq").all()).toEqual([
        { seq: 1, audit_id: "a1", grant_id: null, agent_id: null, detail_json: null },
        { seq: 2, audit_id: "a2", grant_id: null, agent_id: null, detail_json: null },
        { seq: 3, audit_id: "a3", grant_id: null, agent_id: null, detail_json: null },
      ]);
      // The sequence continues after the copied rows.
      db.prepare(
        `INSERT INTO approval_audit (audit_id, actor, category, kind, outcome, evidence_json, correlation_id, occurred_at, grant_id)
         VALUES ('g1', 'user', 'permission_change', 'grant_created', 'recorded', '[]', 'c', ?, 'grant')`,
      ).run(stamp);
      expect(db.prepare("SELECT seq FROM approval_audit WHERE audit_id = 'g1'").get()).toEqual({ seq: 4 });
      for (const sql of ["UPDATE approval_audit SET actor = 'x'", "DELETE FROM approval_audit", "INSERT OR REPLACE INTO approval_audit SELECT * FROM approval_audit"]) {
        expect(() => db.exec(sql), sql).toThrow(/append-only/);
      }
      expect(() =>
        db
          .prepare(
            `INSERT INTO approval_audit (audit_id, actor, category, kind, outcome, evidence_json, correlation_id, occurred_at)
             VALUES ('bad', 'user', 'permission_change', 'made_up', 'recorded', '[]', 'c', ?)`,
          )
          .run(stamp),
      ).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});
