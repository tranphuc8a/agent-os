import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPROVAL_PENDING_TTL_MS,
  APPROVAL_USABLE_WINDOW_MS,
  type ApprovalRequest,
} from "../../src/shared/contracts/index.js";
import { insertApproval, insertAudit, insertConsumption, insertDecision } from "../../src/server/infrastructure/sqlite/approvalRepository.js";
import { makeTempDir } from "../helpers/fsKit.js";
import { cleanup, errorCode, rows, setupApprovals, type ApprovalEnv } from "./helpers/approvalsKit.js";

let env: ApprovalEnv | undefined;

afterEach(async () => {
  if (env !== undefined) await cleanup(env);
  env = undefined;
});

const use = async (options: Parameters<typeof setupApprovals>[0] = {}): Promise<ApprovalEnv> => {
  env = await setupApprovals(options);
  return env;
};

function seedApproval(e: ApprovalEnv, overrides: Partial<Parameters<typeof insertApproval>[1]> = {}): string {
  const approvalId = randomUUID();
  const createdAt = new Date(e.clock.ms).toISOString();
  insertApproval(e.h.container.db, {
    approvalId,
    projectId: e.projectId,
    action: "destructive",
    cause: "destructive_action",
    target: "/t",
    scope: "/s",
    bindingHash: randomUUID().replaceAll("-", "").repeat(2),
    grantId: randomUUID(),
    reason: "r",
    consequences: [],
    requestedBy: "application",
    correlationId: randomUUID(),
    createdAt,
    expiresAt: new Date(e.clock.ms + APPROVAL_PENDING_TTL_MS).toISOString(),
    ...overrides,
  });
  return approvalId;
}

const decision = (e: ApprovalEnv, approvalId: string, outcome: "approved" | "denied" | "expired" | "cancelled", decidedAt = e.clock.ms, actor = "user") => ({
  approvalId,
  outcome,
  actor,
  correlationId: randomUUID(),
  decidedAt: new Date(decidedAt).toISOString(),
  ...(outcome === "approved" ? { usableUntil: new Date(decidedAt + APPROVAL_USABLE_WINDOW_MS).toISOString() } : {}),
});

describe("database guarantees (migration 8), independent of the application", () => {
  it("approvals, decisions, consumptions and audit reject UPDATE, DELETE and INSERT OR REPLACE", async () => {
    const e = await use();
    const approvalId = seedApproval(e);
    insertDecision(e.h.container.db, decision(e, approvalId, "approved"));
    insertConsumption(e.h.container.db, { approvalId, consumedAt: new Date(e.clock.ms).toISOString(), correlationId: randomUUID() });
    insertAudit(e.h.container.db, {
      auditId: randomUUID(),
      actor: "user",
      category: "approval",
      kind: "approval_approved",
      approvalId,
      evidence: [],
      correlationId: randomUUID(),
      occurredAt: new Date(e.clock.ms).toISOString(),
    });
    const statements = [
      "UPDATE approvals SET target = '/evil'",
      "UPDATE approvals SET expires_at = '2999-01-01T00:00:00.000Z'",
      "DELETE FROM approvals",
      "INSERT OR REPLACE INTO approvals SELECT * FROM approvals",
      "REPLACE INTO approvals SELECT * FROM approvals",
      "UPDATE approval_decisions SET outcome = 'denied', usable_until = NULL",
      "DELETE FROM approval_decisions",
      "INSERT OR REPLACE INTO approval_decisions SELECT * FROM approval_decisions",
      "UPDATE approval_consumptions SET consumed_at = '2000-01-01T00:00:00.000Z'",
      "DELETE FROM approval_consumptions",
      "INSERT OR REPLACE INTO approval_consumptions SELECT * FROM approval_consumptions",
      "UPDATE approval_audit SET actor = 'someone'",
      "DELETE FROM approval_audit",
      "INSERT OR REPLACE INTO approval_audit SELECT * FROM approval_audit",
    ];
    for (const sql of statements) {
      expect(() => e.h.container.db.exec(sql), sql).toThrow(/append-only|immutable/);
    }
    expect(rows(e, "SELECT * FROM approvals")).toHaveLength(1);
    expect(rows(e, "SELECT * FROM approval_decisions")).toHaveLength(1);
    expect(rows(e, "SELECT * FROM approval_consumptions")).toHaveLength(1);
    expect(rows(e, "SELECT * FROM approval_audit WHERE category <> 'permission_change'")).toHaveLength(1);
  });

  it("an approval has at most one decision, whatever it was", async () => {
    const e = await use();
    const approvalId = seedApproval(e);
    insertDecision(e.h.container.db, decision(e, approvalId, "denied"));
    for (const outcome of ["approved", "denied", "cancelled"] as const) {
      expect(() => insertDecision(e.h.container.db, decision(e, approvalId, outcome))).toThrow(/UNIQUE|PRIMARY/);
    }
    expect(rows(e, "SELECT outcome FROM approval_decisions")).toEqual([{ outcome: "denied" }]);
  });

  it("approved and denied decisions can only come from the user; an expiry before its time is refused; approving at or after the expiry is refused", async () => {
    const e = await use();
    const a = seedApproval(e);
    expect(() => insertDecision(e.h.container.db, decision(e, a, "approved", e.clock.ms, "agent:x"))).toThrow(/CHECK/);
    expect(() => insertDecision(e.h.container.db, decision(e, a, "denied", e.clock.ms, "system"))).toThrow(/CHECK/);
    expect(() => insertDecision(e.h.container.db, decision(e, a, "expired", e.clock.ms, "system"))).toThrow(/cannot expire before/);
    expect(() => insertDecision(e.h.container.db, decision(e, a, "approved", e.clock.ms + APPROVAL_PENDING_TTL_MS))).toThrow(/expired approval/);
    expect(() => insertDecision(e.h.container.db, decision(e, a, "approved", e.clock.ms + APPROVAL_PENDING_TTL_MS + 5000))).toThrow(/expired approval/);
    insertDecision(e.h.container.db, decision(e, a, "approved", e.clock.ms + APPROVAL_PENDING_TTL_MS - 1));
    expect(rows(e, "SELECT outcome FROM approval_decisions")).toEqual([{ outcome: "approved" }]);
  });

  it("only an approved approval inside its usable window can be consumed, and only once", async () => {
    const e = await use();
    const never = seedApproval(e);
    const denied = seedApproval(e);
    const approved = seedApproval(e);
    insertDecision(e.h.container.db, decision(e, denied, "denied"));
    insertDecision(e.h.container.db, decision(e, approved, "approved"));
    const consume = (approvalId: string, at = e.clock.ms) =>
      insertConsumption(e.h.container.db, { approvalId, consumedAt: new Date(at).toISOString(), correlationId: randomUUID() });
    expect(() => consume(never)).toThrow(/only an approved/);
    expect(() => consume(denied)).toThrow(/only an approved/);
    expect(() => consume(approved, e.clock.ms + APPROVAL_USABLE_WINDOW_MS)).toThrow(/only an approved/);
    consume(approved, e.clock.ms + 1);
    expect(() => consume(approved, e.clock.ms + 2)).toThrow(/UNIQUE|PRIMARY/);
  });

  it("at most one pending approval per binding", async () => {
    const e = await use();
    const bindingHash = "a".repeat(64);
    const first = seedApproval(e, { bindingHash });
    expect(() => seedApproval(e, { bindingHash })).toThrow(/pending approval already exists/);
    insertDecision(e.h.container.db, decision(e, first, "denied"));
    seedApproval(e, { bindingHash });
    expect(rows(e, "SELECT * FROM approvals WHERE binding_hash = ?", bindingHash)).toHaveLength(2);
  });

  it("audit rows accept only the outcome 'recorded' and the known kinds", async () => {
    const e = await use();
    const base = { auditId: randomUUID(), actor: "user", category: "approval" as const, kind: "approval_approved" as const, evidence: [], correlationId: randomUUID(), occurredAt: new Date(e.clock.ms).toISOString() };
    insertAudit(e.h.container.db, base);
    expect(() => e.h.container.db.prepare("INSERT INTO approval_audit (audit_id, actor, category, kind, outcome, evidence_json, correlation_id, occurred_at) VALUES (?, 'u', 'approval', 'approval_approved', 'failed', '[]', 'c', 'x')").run(randomUUID())).toThrow(/CHECK/);
    expect(() => e.h.container.db.prepare("INSERT INTO approval_audit (audit_id, actor, category, kind, outcome, evidence_json, correlation_id, occurred_at) VALUES (?, 'u', 'approval', 'made_up', 'recorded', '[]', 'c', 'x')").run(randomUUID())).toThrow(/CHECK/);
  });
});

describe("persistence failure never leaves an approval, and never publishes one", () => {
  async function pendingWithBrokenAudit(failOn: "audit" | "decision"): Promise<{ e: ApprovalEnv; approval: ApprovalRequest }> {
    const e = await use();
    const approval = await e.pending();
    if (failOn === "audit") {
      e.h.container.db.exec(
        "CREATE TRIGGER test_fail_audit BEFORE INSERT ON approval_audit WHEN NEW.kind = 'approval_approved' BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
      );
    } else {
      e.h.container.db.exec(
        "CREATE TRIGGER test_fail_decision BEFORE INSERT ON approval_decisions BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
      );
    }
    return { e, approval };
  }

  it("an audit write failure: AUDIT_PERSISTENCE_FAILED, still pending, nothing published, gate never says approved", async () => {
    const { e, approval } = await pendingWithBrokenAudit("audit");
    const publishedBefore = e.published.length;
    const res = await e.decide("approve", approval);
    expect(res.status).toBe(422);
    expect(errorCode(res.body)).toBe("AUDIT_PERSISTENCE_FAILED");
    expect(res.body.ok === false && res.body.error.retryable).toBe(true);
    expect(rows(e, "SELECT * FROM approval_decisions")).toHaveLength(0);
    expect(rows(e, "SELECT * FROM approval_audit WHERE kind = 'approval_approved'")).toHaveLength(0);
    expect(e.published).toHaveLength(publishedBefore);
    expect(e.published.map((event) => event.eventType)).not.toContain("ApprovalApproved");
    expect(e.enforce({ action: "destructive", requestedPath: path.join("src", "a.txt") }).kind).toBe("approval");
    expect(rows(e, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    // The failure is not sticky: with storage back, a NEW command approves.
    e.h.container.db.exec("DROP TRIGGER test_fail_audit");
    const retry = await e.decide("approve", approval);
    expect(retry.body).toMatchObject({ ok: true, data: { lifecycle: "approved" } });
  });

  it("a decision write failure: APPROVAL_NOT_PERSISTED, still pending, nothing published", async () => {
    const { e, approval } = await pendingWithBrokenAudit("decision");
    const publishedBefore = e.published.length;
    const res = await e.decide("approve", approval);
    expect(errorCode(res.body)).toBe("APPROVAL_NOT_PERSISTED");
    expect(rows(e, "SELECT * FROM approval_decisions")).toHaveLength(0);
    expect(e.published).toHaveLength(publishedBefore);
    const detail = await e.detail(approval.approvalId);
    expect(detail.body).toMatchObject({ ok: true, data: { approval: { lifecycle: "pending" } } });
  });

  it("a deny failure is reported as a failure, not as a denial", async () => {
    const { e, approval } = await pendingWithBrokenAudit("decision");
    const res = await e.decide("deny", approval);
    expect(errorCode(res.body)).toBe("APPROVAL_NOT_PERSISTED");
    expect(e.published.map((event) => event.eventType)).not.toContain("ApprovalDenied");
  });

  it("a failing audit write on a new request creates no approval and no event", async () => {
    const e = await use();
    e.h.container.db.exec(
      "CREATE TRIGGER test_fail_request BEFORE INSERT ON approval_audit WHEN NEW.kind = 'approval_requested' BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
    );
    const publishedBefore = e.published.length;
    const res = await e.request({});
    expect(errorCode(res.body)).toBe("AUDIT_PERSISTENCE_FAILED");
    expect(rows(e, "SELECT * FROM approvals")).toHaveLength(0);
    expect(e.published).toHaveLength(publishedBefore);
  });

  it("a failing consumption leaves the approval unconsumed and the action NOT granted", async () => {
    const e = await use();
    const approval = await e.pending();
    await e.decide("approve", approval);
    e.h.container.db.exec(
      "CREATE TRIGGER test_fail_consume BEFORE INSERT ON approval_audit WHEN NEW.kind = 'approval_consumed' BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
    );
    const outcome = e.enforce({ action: "destructive", requestedPath: path.join("src", "a.txt") });
    expect(outcome).toMatchObject({ kind: "persistence", stage: "audit" });
    expect(rows(e, "SELECT * FROM approval_consumptions")).toHaveLength(0);
    expect(e.published.map((event) => event.eventType)).not.toContain("ApprovalConsumed");
  });

  it("events are published only after commit: a thrown handler publishes nothing", async () => {
    const e = await use();
    const approval = await e.pending();
    const publishedBefore = e.published.length;
    // The event journal rejects the append (the unit of work rolls back everything and answers INTERNAL_ERROR).
    e.h.container.db.exec(
      "CREATE TRIGGER test_fail_event BEFORE INSERT ON events WHEN NEW.event_type = 'ApprovalApproved' BEGIN SELECT RAISE(ABORT, 'journal down'); END;",
    );
    const res = await e.decide("approve", approval);
    expect(res.status).toBe(500);
    expect(errorCode(res.body)).toBe("INTERNAL_ERROR");
    expect(rows(e, "SELECT * FROM approval_decisions")).toHaveLength(0);
    expect(rows(e, "SELECT * FROM approval_audit WHERE kind = 'approval_approved'")).toHaveLength(0);
    expect(rows(e, "SELECT * FROM commands WHERE operation = 'approval.approve'")).toHaveLength(0);
    expect(e.published).toHaveLength(publishedBefore);
  });
});

describe("restart", () => {
  it("pending, approved (unconsumed) and decided approvals and their audit survive; nothing is self-approved or consumed", async () => {
    const dir = makeTempDir("agent-os-approvals-restart-");
    try {
      const first = await setupApprovals({ persistent: true, dir });
      const pending = await first.pending("a.txt");
      const approved = await first.pending("b.txt");
      await first.decide("approve", approved);
      const denied = await first.pending("c.txt");
      await first.decide("deny", denied);
      const auditBefore = rows<{ audit_id: string }>(first, "SELECT audit_id FROM approval_audit ORDER BY seq");
      const { projectId, clock } = first;
      await first.close();

      env = await setupApprovals({ persistent: true, dir, projectId, startMs: clock.ms + 1000 });
      const lifecycles = rows<{ approval_id: string; outcome: string | null }>(
        env,
        "SELECT a.approval_id, d.outcome FROM approvals a LEFT JOIN approval_decisions d ON d.approval_id = a.approval_id",
      );
      expect(Object.fromEntries(lifecycles.map((r) => [r.approval_id, r.outcome]))).toEqual({
        [pending.approvalId]: null,
        [approved.approvalId]: "approved",
        [denied.approvalId]: "denied",
      });
      expect(rows(env, "SELECT audit_id FROM approval_audit ORDER BY seq")).toEqual(auditBefore);
      expect(rows(env, "SELECT * FROM approval_consumptions")).toHaveLength(0);
      // Pending stays pending (still decidable by the user); the approved one is still only a decision, consumed on enforce.
      expect((await env.detail(pending.approvalId)).body).toMatchObject({ ok: true, data: { approval: { lifecycle: "pending" } } });
      expect(env.enforce({ action: "destructive", requestedPath: path.join("src", "b.txt") })).toMatchObject({ kind: "granted" });
      expect(env.enforce({ action: "destructive", requestedPath: path.join("src", "c.txt") })).toMatchObject({
        kind: "refused",
        code: "APPROVAL_DENIED",
      });
    } finally {
      await (env === undefined ? Promise.resolve() : cleanup(env));
      env = undefined;
      dir.cleanup();
    }
  });

  it("requests that became overdue while the server was down are recorded as expired at startup, never approved", async () => {
    const dir = makeTempDir("agent-os-approvals-restart-");
    try {
      const first = await setupApprovals({ persistent: true, dir });
      const pending = await first.pending();
      const { projectId, clock } = first;
      await first.close();

      env = await setupApprovals({ persistent: true, dir, projectId, startMs: clock.ms + APPROVAL_PENDING_TTL_MS + 1 });
      expect(env.h.container.approvals.expiredAtStartup).toBe(1);
      const detail = await env.detail(pending.approvalId);
      expect(detail.body).toMatchObject({ ok: true, data: { approval: { lifecycle: "expired" } } });
      expect(rows(env, "SELECT actor FROM approval_decisions")).toEqual([{ actor: "system" }]);
    } finally {
      await (env === undefined ? Promise.resolve() : cleanup(env));
      env = undefined;
      dir.cleanup();
    }
  });
});
