import { describe, expect, it } from "vitest";
import {
  APPROVAL_ERROR_CODES,
  APPROVAL_LIFECYCLES,
  approvalRequestSchema,
  decideApprovalPayloadSchema,
  listApprovalsQuerySchema,
  requestApprovalPayloadSchema,
  type WorkspaceGuardReason,
  type WorkspaceGuardResult,
} from "../../../src/shared/contracts/index.js";
import { classOf, defaultReason, knownConsequences } from "../../../src/server/domain/permissions/actions.js";
import { bindingHashOf, type ApprovalBinding } from "../../../src/server/domain/permissions/binding.js";
import { addMs, isOverdue, isUsable } from "../../../src/server/domain/permissions/lifecycle.js";
import { verdictOf } from "../../../src/server/domain/permissions/policy.js";

const guard = (decision: WorkspaceGuardResult["decision"], reason: WorkspaceGuardReason): WorkspaceGuardResult => ({
  decision,
  reason,
  code: null,
  check: {
    projectId: "p",
    requestedPath: "x",
    workspaceRoot: "/w",
    insideWorkspace: true,
    symlink: "none",
    accessibility: "available",
    evidence: [],
  },
});

describe("action allow-list", () => {
  it("classifies exactly the P0 actions and nothing else", () => {
    expect(classOf("read")).toBe("normal");
    expect(classOf("write")).toBe("normal");
    expect(classOf("create")).toBe("normal");
    expect(classOf("destructive")).toBe("destructive");
    expect(classOf("outside_workspace")).toBe("external");
    for (const unknown of ["", "execute", "delete", "rm", "READ", "__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(classOf(unknown), unknown).toBeUndefined();
    }
  });

  it("consequence and reason texts are fixed per cause", () => {
    expect(knownConsequences("outside_scope")).not.toEqual(knownConsequences("destructive_action"));
    expect(defaultReason("outside_scope")).not.toBe(defaultReason("destructive_action"));
  });
});

describe("policy verdict (deny by default)", () => {
  it("grants only an in-scope or approved allow", () => {
    expect(verdictOf(guard("allow", "in_scope")).lifecycle).toBe("granted");
    expect(verdictOf(guard("allow", "approved")).lifecycle).toBe("granted");
    // an allow for any other reason is not trusted
    for (const reason of ["outside_scope", "destructive_action", "target_unknown", "action_unsupported"] as const) {
      expect(verdictOf(guard("allow", reason)).lifecycle, reason).toBe("denied");
    }
  });

  it("maps approval_required to approval_required", () => {
    for (const reason of ["outside_scope", "destructive_action", "approval_pending", "approval_not_decided"] as const) {
      expect(verdictOf(guard("approval_required", reason)).lifecycle, reason).toBe("approval_required");
    }
  });

  it("separates unknown (scope or target not established) from denied, and never grants a blocked result", () => {
    const unknown: WorkspaceGuardReason[] = ["workspace_not_available", "target_unknown", "outside_scope"];
    const denied: WorkspaceGuardReason[] = [
      "project_not_found",
      "project_archived",
      "grant_not_granted",
      "path_unsupported",
      "path_malformed",
      "action_unsupported",
      "target_forbidden",
      "target_missing",
      "target_inaccessible",
      "approval_denied",
    ];
    for (const reason of unknown) {
      const verdict = verdictOf(guard("blocked", reason));
      expect(verdict).toMatchObject({ lifecycle: "unknown", code: APPROVAL_ERROR_CODES.permissionUnknown });
    }
    for (const reason of denied) {
      const verdict = verdictOf(guard("blocked", reason));
      expect(verdict, reason).toMatchObject({ lifecycle: "denied", code: APPROVAL_ERROR_CODES.permissionDenied });
    }
  });
});

describe("binding hash", () => {
  const base: ApprovalBinding = {
    projectId: "11111111-1111-4111-8111-111111111111",
    action: "destructive",
    target: "/w/src/a.txt",
    scope: "/w",
    grantId: "99999999-9999-4999-8999-999999999999",
    agentId: "22222222-2222-4222-8222-222222222222",
    runId: "33333333-3333-4333-8333-333333333333",
    sessionId: "44444444-4444-4444-8444-444444444444",
  };

  it("is a stable 64-hex digest", () => {
    expect(bindingHashOf(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(bindingHashOf({ ...base })).toBe(bindingHashOf(base));
  });

  it("changes with every bound field", () => {
    const variants: Partial<ApprovalBinding>[] = [
      { projectId: "55555555-5555-4555-8555-555555555555" },
      { action: "outside_workspace" },
      { target: "/w/src/b.txt" },
      { scope: "/w2" },
      { grantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      { agentId: "66666666-6666-4666-8666-666666666666" },
      { agentId: undefined },
      { runId: "77777777-7777-4777-8777-777777777777" },
      { runId: undefined },
      { sessionId: "88888888-8888-4888-8888-888888888888" },
      { sessionId: undefined },
    ];
    const hashes = new Set([bindingHashOf(base), ...variants.map((variant) => bindingHashOf({ ...base, ...variant }))]);
    expect(hashes.size).toBe(variants.length + 1);
  });

  it("field boundaries cannot be shifted: a separator inside a path is not a second field", () => {
    const a = bindingHashOf({ ...base, target: "/w/a", scope: "/w" });
    const b = bindingHashOf({ ...base, target: "/w", scope: "/a/w" });
    const c = bindingHashOf({ ...base, target: '/w/a","/w', scope: "" });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("an absent run never equals a run whose id is the string 'null'", () => {
    expect(bindingHashOf({ ...base, runId: undefined })).not.toBe(bindingHashOf({ ...base, runId: "null" }));
  });
});

describe("lifecycle rules", () => {
  const T = "2026-12-05T10:00:00.000Z";
  const later = (ms: number) => addMs(T, ms);

  it("a pending request is overdue from its expiry instant on", () => {
    expect(isOverdue("pending", later(1000), later(999))).toBe(false);
    expect(isOverdue("pending", later(1000), later(1000))).toBe(true);
    expect(isOverdue("pending", later(1000), later(5000))).toBe(true);
    expect(isOverdue("approved", later(1000), later(5000))).toBe(false);
  });

  it("only an approved, unconsumed approval inside its window is usable", () => {
    const approved = { lifecycle: "approved" as const, usableUntil: later(1000), consumedAt: null };
    expect(isUsable(approved, later(999))).toBe(true);
    expect(isUsable(approved, later(1000))).toBe(false);
    expect(isUsable({ ...approved, consumedAt: later(1) }, later(2))).toBe(false);
    expect(isUsable({ ...approved, usableUntil: null }, later(2))).toBe(false);
    for (const lifecycle of APPROVAL_LIFECYCLES.filter((value) => value !== "approved")) {
      expect(isUsable({ ...approved, lifecycle }, later(2)), lifecycle).toBe(false);
    }
  });
});

describe("contracts", () => {
  const projectId = "11111111-1111-4111-8111-111111111111";

  it("the request payload is strict and takes only an action from the allow-list", () => {
    const valid = { projectId, action: "destructive", requestedPath: "src/a.txt" };
    expect(requestApprovalPayloadSchema.safeParse(valid).success).toBe(true);
    expect(requestApprovalPayloadSchema.safeParse({ ...valid, action: "execute" }).success).toBe(false);
    expect(requestApprovalPayloadSchema.safeParse({ ...valid, target: "/etc" }).success).toBe(false);
    expect(requestApprovalPayloadSchema.safeParse({ ...valid, scope: "/" }).success).toBe(false);
    expect(requestApprovalPayloadSchema.safeParse({ ...valid, requestedPath: "a\nb" }).success).toBe(false);
    expect(requestApprovalPayloadSchema.safeParse({ ...valid, requestedPath: "" }).success).toBe(false);
    expect(requestApprovalPayloadSchema.safeParse({ ...valid, reason: "x".repeat(501) }).success).toBe(false);
    expect(requestApprovalPayloadSchema.safeParse({ ...valid, runId: "run-1" }).success).toBe(false);
  });

  it("a decision carries the approval id and the exact binding hash, nothing else", () => {
    const valid = { approvalId: projectId, bindingHash: "a".repeat(64) };
    expect(decideApprovalPayloadSchema.safeParse(valid).success).toBe(true);
    expect(decideApprovalPayloadSchema.safeParse({ ...valid, bindingHash: "A".repeat(64) }).success).toBe(false);
    expect(decideApprovalPayloadSchema.safeParse({ ...valid, actor: "agent" }).success).toBe(false);
    expect(decideApprovalPayloadSchema.safeParse({ approvalId: projectId }).success).toBe(false);
  });

  it("the list query accepts only its own filters", () => {
    expect(listApprovalsQuerySchema.safeParse({ lifecycle: "pending", limit: "10", cursor: "5" }).success).toBe(true);
    expect(listApprovalsQuerySchema.safeParse({ lifecycle: "approved_forever" }).success).toBe(false);
    expect(listApprovalsQuerySchema.safeParse({ path: "/etc" }).success).toBe(false);
    expect(listApprovalsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
  });

  it("the approval DTO has no field for a decider or an approval flag the browser could set", () => {
    expect(Object.keys(approvalRequestSchema.shape)).not.toContain("decidedBy");
    expect(Object.keys(approvalRequestSchema.shape)).not.toContain("approved");
  });
});
