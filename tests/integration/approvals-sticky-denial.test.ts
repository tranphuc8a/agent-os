import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { APPROVAL_PENDING_TTL_MS } from "../../src/shared/contracts/index.js";
import { cleanup, errorCode, liveGrantId, rows, setupApprovals, type ApprovalEnv } from "./helpers/approvalsKit.js";

let env: ApprovalEnv;
afterEach(async () => {
  await cleanup(env);
});

const SRC_A = path.join("src", "a.txt");
const destructiveA = { action: "destructive" as const, requestedPath: SRC_A };

describe("a denial survives a user re-ask that is cancelled or never answered", () => {
  it("re-ask then cancel: the executor is still refused and no pending request appears", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "refused", code: "APPROVAL_DENIED" });

    const reAsk = await env.pending("a.txt", { reAsk: true });
    await env.decide("cancel", reAsk);

    expect(env.enforce(destructiveA)).toMatchObject({ kind: "refused", code: "APPROVAL_DENIED" });
    const again = await env.request({ requestedPath: SRC_A });
    expect(errorCode(again.body)).toBe("APPROVAL_DENIED");
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(2);
  });

  it("re-ask then expiry: the executor is still refused and no pending request appears", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    await env.pending("a.txt", { reAsk: true });
    env.clock.advance(APPROVAL_PENDING_TTL_MS + 1000);

    expect(env.enforce(destructiveA)).toMatchObject({ kind: "refused", code: "APPROVAL_DENIED" });
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(2);
    expect(rows(env, "SELECT outcome FROM approval_decisions ORDER BY decided_at")).toEqual([
      { outcome: "denied" },
      { outcome: "expired" },
    ]);
  });

  it("the raw gate also reads a lapsed re-ask as the earlier denial", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    const reAsk = await env.pending("a.txt", { reAsk: true });
    await env.decide("cancel", reAsk);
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

  it("an approved re-ask is used once and then the denial no longer applies", async () => {
    env = await setupApprovals();
    await env.decide("deny", await env.pending("a.txt"));
    const reAsk = await env.pending("a.txt", { reAsk: true });
    await env.decide("approve", reAsk);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "granted", consumed: { approvalId: reAsk.approvalId } });
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "approval", created: true });
  });

  it("an approval the user withdrew after a re-ask returns to the denial", async () => {
    env = await setupApprovals();
    await env.decide("deny", await env.pending("a.txt"));
    const reAsk = await env.pending("a.txt", { reAsk: true });
    await env.decide("approve", reAsk);
    await env.decide("cancel", reAsk);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "refused", code: "APPROVAL_DENIED" });
  });

  it("a request that simply expired without any denial is asked again normally", async () => {
    env = await setupApprovals();
    await env.pending("a.txt");
    env.clock.advance(APPROVAL_PENDING_TTL_MS + 1);
    expect(env.enforce(destructiveA)).toMatchObject({ kind: "approval", created: true });
  });
});

describe("a denial does not depend on the run or the session the executor claims", () => {
  it("the same agent, action, target and grant under another run is still denied", async () => {
    env = await setupApprovals();
    const runA = randomUUID();
    const runB = randomUUID();
    env.confirmedRuns.add(runA);
    env.confirmedRuns.add(runB);
    await env.decide("deny", await env.pending("a.txt", { runId: runA }));

    expect(env.enforce({ ...destructiveA, runId: runA })).toMatchObject({ kind: "refused", code: "APPROVAL_DENIED" });
    for (const runId of [runB, undefined]) {
      const outcome = env.enforce({ ...destructiveA, ...(runId === undefined ? {} : { runId }) });
      expect(outcome, String(runId)).toMatchObject({ kind: "refused", code: "APPROVAL_DENIED" });
    }
    expect(rows(env, "SELECT * FROM approvals")).toHaveLength(1);
  });

  it("the raw gate answers denied for another session id, but not for another target or action", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    const base = {
      projectId: env.projectId,
      action: "destructive" as const,
      canonicalTarget: first.target,
      workspaceRoot: first.scope,
      grantId: liveGrantId(env),
      cause: "destructive_action" as const,
    };
    const gate = env.h.container.projectDeps.approvalGate;
    expect(gate.evaluate({ ...base, sessionId: randomUUID() })).toMatchObject({ status: "denied" });
    expect(gate.evaluate({ ...base, runId: randomUUID() })).toMatchObject({ status: "denied" });
    expect(gate.evaluate({ ...base, canonicalTarget: `${first.target}.other` })).toEqual({ status: "none" });
    expect(gate.evaluate({ ...base, action: "outside_workspace" })).toEqual({ status: "none" });
    expect(gate.evaluate({ ...base, grantId: randomUUID() })).toEqual({ status: "none" });
  });

  it("a denial of one agent does not deny another agent or an agent-less action", async () => {
    env = await setupApprovals();
    const first = await env.pending("a.txt");
    await env.decide("deny", first);
    const gate = env.h.container.projectDeps.approvalGate;
    expect(
      gate.evaluate({
        projectId: env.projectId,
        action: "destructive",
        canonicalTarget: first.target,
        workspaceRoot: first.scope,
        grantId: liveGrantId(env),
        cause: "destructive_action",
        agentId: randomUUID(),
      }),
    ).toEqual({ status: "none" });
  });

  it("an explicit re-ask for another run opens a request, and approving it covers that run only", async () => {
    env = await setupApprovals();
    const runA = randomUUID();
    const runB = randomUUID();
    env.confirmedRuns.add(runA);
    env.confirmedRuns.add(runB);
    await env.decide("deny", await env.pending("a.txt", { runId: runA }));
    const reAsk = await env.pending("a.txt", { runId: runB, reAsk: true });
    await env.decide("approve", reAsk);
    expect(env.enforce({ ...destructiveA, runId: runB })).toMatchObject({ kind: "granted", consumed: { approvalId: reAsk.approvalId } });
    expect(env.enforce({ ...destructiveA, runId: runA })).toMatchObject({ kind: "refused", code: "APPROVAL_DENIED" });
  });
});
