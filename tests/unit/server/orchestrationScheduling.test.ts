import { describe, expect, it } from "vitest";
import type { EvidenceRef, NodeState, RunState } from "../../../src/shared/contracts/index.js";
import { NODE_STATES, RUN_STATES } from "../../../src/shared/contracts/index.js";
import {
  canDispatchInRunState,
  describeCause,
  dispatchCandidates,
  effectiveCause,
  isReconsiderable,
  nodeStepsTo,
  planNext,
  predecessorVerdict,
  readinessOf,
  runStepsTo,
  waitingOnKeys,
  type AttemptFacts,
  type NodeFacts,
  type RunFacts,
  type SessionObservation,
} from "../../../src/server/domain/orchestration/scheduling.js";
import {
  ATTEMPT_TRANSITIONS,
  GATE_STATE_OF_OPERATION,
  NODE_TRANSITIONS,
  RUN_TRANSITIONS,
  checkAttemptTransition,
  checkNodeTransition,
  decideControlOutcome,
  isAllowedControlOutcome,
  nodePath,
  runPath,
  verifyCompletion,
  verifyNodeCompletion,
} from "../../../src/server/domain/orchestration/stateMachine.js";

const verified: EvidenceRef = { source: "test", occurredAt: "2026-12-06T09:00:00.000Z", status: "verified" };
const pending: EvidenceRef = { source: "test", occurredAt: "2026-12-06T09:00:00.000Z", status: "pending" };

let counter = 0;
function node(key: string, overrides: Partial<NodeFacts> = {}): NodeFacts {
  counter += 1;
  return {
    nodeId: `node-${key}`,
    key,
    taskId: `task-${key}`,
    position: counter,
    required: true,
    state: "pending",
    dependsOn: [],
    acceptanceVerified: false,
    externals: [],
    ...overrides,
  };
}

function run(nodes: NodeFacts[], overrides: Partial<RunFacts> = {}): RunFacts {
  const ordered = nodes.map((candidate, index) => ({ ...candidate, position: index }));
  return {
    runState: "queued",
    gate: "open",
    concurrencyLimit: 2,
    activeAttempts: ordered.filter((candidate) => candidate.attempt !== undefined && (candidate.attempt.state === "pending" || candidate.attempt.state === "running")).length,
    nodes: ordered,
    ...overrides,
  };
}

const attempt = (state: AttemptFacts["state"], session?: SessionObservation, attemptNumber = 1): AttemptFacts => ({
  attemptId: `attempt-${attemptNumber}`,
  attemptNumber,
  state,
  ...(session === undefined ? {} : { session }),
});

const session = (lifecycle: SessionObservation["lifecycle"], overrides: Partial<SessionObservation> = {}): SessionObservation => ({
  lifecycle,
  verified: true,
  evidence: [verified],
  ...overrides,
});

describe("the readiness of a node: every prerequisite satisfied by evidence", () => {
  const byKey = (...nodes: NodeFacts[]) => new Map(nodes.map((candidate) => [candidate.key, candidate]));

  it("is ready without prerequisites, waits for one that is not done and is ready when all completed", () => {
    const a = node("a");
    expect(readinessOf(a, byKey(a))).toEqual({ kind: "ready" });
    const done = node("done", { state: "completed" });
    const todo = node("todo", { state: "running" });
    expect(readinessOf(node("x", { dependsOn: ["done", "todo"] }), byKey(done, todo))).toEqual({ kind: "wait" });
    expect(readinessOf(node("x", { dependsOn: ["done"] }), byKey(done))).toEqual({ kind: "ready" });
  });

  it("a failed, cancelled or blocked predecessor blocks with that predecessor as the cause; a waiting node whose attempt failed too", () => {
    const cases: [Partial<NodeFacts>, string, string][] = [
      [{ state: "failed" }, "prerequisite_failed", "node_failed"],
      [{ state: "cancelled" }, "prerequisite_cancelled", "node_cancelled"],
      [{ state: "blocked" }, "prerequisite_blocked", "node_blocked"],
      [{ state: "waiting", attempt: attempt("failed") }, "prerequisite_failed", "attempt_failed"],
      [{ state: "waiting", attempt: attempt("cancelled") }, "prerequisite_cancelled", "attempt_cancelled"],
    ];
    for (const [overrides, kind, code] of cases) {
      const predecessor = node("p", overrides);
      expect(readinessOf(node("x", { dependsOn: ["p"] }), byKey(predecessor))).toEqual({ kind: "blocked", cause: { kind, nodeKey: "p", taskId: "task-p", code } });
    }
    expect(predecessorVerdict({ key: "p", taskId: "t", state: "waiting", attempt: attempt("completed") })).toEqual({ kind: "unmet" });
    expect(predecessorVerdict({ key: "p", taskId: "t", state: "waiting" })).toEqual({ kind: "unmet" });
  });

  it("MOD-04 prerequisites outside the workflow count the same way", () => {
    const a = node("a", { externals: [{ taskId: "t1", lifecycle: "satisfied" }] });
    expect(readinessOf(a, byKey(a))).toEqual({ kind: "ready" });
    const waiting = node("b", { externals: [{ taskId: "t1", lifecycle: "satisfied" }, { taskId: "t2", lifecycle: "unmet" as never }] });
    expect(readinessOf(waiting, byKey(waiting)).kind).toBe("wait");
    for (const lifecycle of ["failed", "blocked"] as const) {
      const bad = node("c", { externals: [{ taskId: "t3", lifecycle }] });
      expect(readinessOf(bad, byKey(bad))).toEqual({ kind: "blocked", cause: { kind: "external_prerequisite", taskId: "t3", code: lifecycle } });
    }
  });

  it("an unknown predecessor is a defect, not a silent pass", () => {
    const a = node("a", { dependsOn: ["ghost"] });
    expect(() => readinessOf(a, byKey(a))).toThrow(/unknown node ghost/);
  });
});

describe("planNext: one step at a time, from facts only", () => {
  it("dispatches the first ready node by position and no more than the concurrency limit", () => {
    const facts = run([node("a"), node("b"), node("c")], { concurrencyLimit: 2 });
    expect(planNext(facts)).toEqual({ kind: "dispatch", nodeKey: "a" });
    const full = run([node("a", { state: "running", attempt: attempt("running", session("running")) }), node("b", { state: "running", attempt: attempt("running", session("running"), 1) }), node("c")], { concurrencyLimit: 2, runState: "running" });
    expect(full.activeAttempts).toBe(2);
    expect(planNext(full)).toEqual({ kind: "none" });
    const one = run([node("a", { state: "running", attempt: attempt("running", session("running")) }), node("b"), node("c")], { concurrencyLimit: 2, runState: "running" });
    expect(planNext(one)).toEqual({ kind: "dispatch", nodeKey: "b" });
  });

  it("limit 1 dispatches again only after the claim table says the slot is free", () => {
    const busy = run([node("a", { state: "running", attempt: attempt("running", session("running")) }), node("b")], { concurrencyLimit: 1, runState: "running" });
    expect(planNext(busy)).toEqual({ kind: "none" });
    const free = run([node("a", { state: "completed", acceptanceVerified: true, attempt: attempt("completed") }), node("b")], { concurrencyLimit: 1, runState: "running", activeAttempts: 0 });
    expect(planNext(free)).toEqual({ kind: "dispatch", nodeKey: "b" });
  });

  it("never dispatches with a closed gate, for a run that is not queued, running or waiting, or for a node that is not ready", () => {
    expect(planNext(run([node("a")], { gate: "closed" })).kind).not.toBe("dispatch");
    for (const state of RUN_STATES) {
      const plan = planNext(run([node("a")], { runState: state }));
      expect(plan.kind === "dispatch", state).toBe(state === "queued" || state === "running" || state === "waiting");
    }
    expect(canDispatchInRunState("paused")).toBe(false);
    expect(canDispatchInRunState("awaiting_approval")).toBe(false);
    expect(planNext(run([node("a"), node("b", { dependsOn: ["a"] })]))).toEqual({ kind: "dispatch", nodeKey: "a" });
    const waitingForA = run([node("a", { state: "running", attempt: attempt("running", session("running")) }), node("b", { dependsOn: ["a"] })], { runState: "running" });
    expect(planNext(waitingForA)).toEqual({ kind: "none" });
  });

  it("a terminal run plans nothing at all", () => {
    for (const state of ["completed", "failed", "cancelled"] as RunState[]) expect(planNext(run([node("a")], { runState: state }))).toEqual({ kind: "none" });
  });

  it("blocks a dependant of a failed prerequisite with the cause before anything is dispatched for it", () => {
    const facts = run([node("a", { state: "waiting", attempt: attempt("failed", session("failed")) }), node("b", { dependsOn: ["a"] })], { runState: "running", activeAttempts: 0 });
    expect(planNext(facts)).toEqual({ kind: "block_node", nodeKey: "b", cause: { kind: "prerequisite_failed", nodeKey: "a", taskId: "task-a", code: "attempt_failed" } });
  });

  it("a blocked node whose prerequisite cause is re-evaluable is considered again; one blocked by the user's denial is not", () => {
    const recovered = node("b", { state: "blocked", cause: { kind: "prerequisite_failed", nodeKey: "a" }, dependsOn: ["a"] });
    expect(isReconsiderable(recovered)).toBe(true);
    expect(isReconsiderable(node("c", { state: "blocked", cause: { kind: "dispatch_refused", code: "APPROVAL_DENIED" } }))).toBe(false);
    expect(isReconsiderable(node("c2", { state: "blocked", cause: { kind: "dispatch_refused", code: "AGENT_NOT_ACTIVE" } }))).toBe(true);
    expect(isReconsiderable(node("d", { state: "blocked" }))).toBe(false);
    expect(isReconsiderable(node("e", { state: "running" }))).toBe(false);
  });

  it("an approval wait is considered again unless it is still pending: approved, closed (denied, expired, cancelled, consumed) or gone", () => {
    const base = { state: "blocked" as const, cause: { kind: "approval_pending" as const, approvalId: "ap" } };
    for (const approval of ["approved", "closed", undefined] as const) {
      expect(isReconsiderable(node("a", { ...base, ...(approval === undefined ? {} : { approval }) })), String(approval)).toBe(true);
    }
    expect(isReconsiderable(node("a", { ...base, approval: "pending" }))).toBe(false);
    const waiting = run([node("a", { ...base, approval: "pending" }), node("b")], { runState: "running" });
    expect(planNext(waiting)).toEqual({ kind: "dispatch", nodeKey: "b" });
    const approved = run([node("a", { ...base, approval: "approved" }), node("b")], { runState: "running" });
    expect(planNext(approved)).toEqual({ kind: "dispatch", nodeKey: "a" });
  });

  it("the skip set keeps a node that made no progress from starving the others", () => {
    const facts = run([node("a"), node("b")]);
    expect(planNext(facts, new Set(["a"]))).toEqual({ kind: "dispatch", nodeKey: "b" });
    expect(dispatchCandidates(facts, new Set(["a"])).map((candidate) => candidate.key)).toEqual(["b"]);
    expect(planNext(facts, new Set(["a", "b"])).kind).toBe("none");
    expect(planNext({ ...facts, runState: "running" }, new Set(["a", "b"])).kind).toBe("settle_run");
  });

  it("settles the run's own state last: running while there is work or a live attempt, waiting when nothing can progress, never leaving paused", () => {
    const stuck = run([node("a", { state: "waiting", attempt: attempt("completed") })], { runState: "running", activeAttempts: 0 });
    expect(planNext(stuck)).toEqual({ kind: "settle_run", to: "waiting", cause: { kind: "no_progress_possible" } });
    const working = run([node("a", { state: "running", attempt: attempt("running", session("running")) })], { runState: "waiting" });
    expect(planNext(working)).toEqual({ kind: "settle_run", to: "running", cause: { kind: "work_available" } });
    const closedWithWork = run([node("a")], { runState: "waiting", gate: "closed", activeAttempts: 0 });
    expect(planNext(closedWithWork)).toEqual({ kind: "none" });
    expect(planNext(run([node("a")], { runState: "paused", gate: "closed" }))).toEqual({ kind: "none" });
    expect(planNext(run([node("a", { state: "running", attempt: attempt("running", session("running")) })], { runState: "paused", gate: "closed" }))).toEqual({ kind: "none" });
  });
});

describe("planNext follows the evidence of sessions, never anything else", () => {
  const running = (overrides: Partial<NodeFacts> = {}, lifecycle: SessionObservation["lifecycle"] = "running", sessionOverrides: Partial<SessionObservation> = {}) =>
    run([node("a", { state: "running", attempt: attempt("running", session(lifecycle, sessionOverrides)), ...overrides })], { runState: "running" });

  it("creating changes nothing; running moves a queued node and a pending attempt forward", () => {
    const creating = run([node("a", { state: "queued", attempt: attempt("pending", session("creating")) })], { runState: "running" });
    expect(planNext(creating)).toEqual({ kind: "none" });
    const started = run([node("a", { state: "queued", attempt: attempt("pending", session("running")) })], { runState: "running" });
    expect(planNext(started)).toMatchObject({ kind: "follow_session", attemptTo: "running", nodeSteps: [{ to: "running" }] });
    expect(planNext(running())).toEqual({ kind: "none" });
  });

  it("a session that waits for input parks the node in waiting with the reason", () => {
    expect(planNext(running({}, "waiting"))).toMatchObject({ kind: "follow_session", nodeSteps: [{ to: "waiting", cause: { kind: "session_waiting_input", attemptNumber: 1 } }] });
  });

  it("a stopped session with verified evidence ends the attempt; without verified evidence nothing happens", () => {
    expect(planNext(running({}, "stopped", { verified: false, evidence: [pending] }))).toEqual({ kind: "none" });
    const noEvidence = planNext(running({ acceptanceVerified: true }, "stopped", { verified: false }));
    expect(noEvidence).toEqual({ kind: "none" });
  });

  it("stopped and acceptance verified: attempt completed, node completed; not verified: node waiting for the evidence", () => {
    expect(planNext(running({ acceptanceVerified: true }, "stopped"))).toMatchObject({ kind: "settle_attempt", attemptTo: "completed", completesNode: true, nodeSteps: [{ to: "completed" }] });
    const plan = planNext(running({ acceptanceVerified: false }, "stopped"));
    expect(plan).toMatchObject({ kind: "settle_attempt", attemptTo: "completed", completesNode: false });
    expect(plan.kind === "settle_attempt" && plan.nodeSteps.map((step) => step.to)).toEqual(["waiting"]);
    expect(plan.kind === "settle_attempt" && plan.nodeSteps.at(-1)?.cause).toEqual({ kind: "awaiting_acceptance_evidence", attemptNumber: 1 });
  });

  it("a stop the user asked for cancels the attempt and parks the node in waiting(session_stopped_by_user): never a completion, even with verified criteria", () => {
    const plan = planNext(running({ acceptanceVerified: true }, "stopped", { stopReason: "user_stop" }));
    expect(plan).toMatchObject({ kind: "settle_attempt", attemptTo: "cancelled", attemptReasonCode: "user_stop", completesNode: false });
    const steps = plan.kind === "settle_attempt" ? plan.nodeSteps : [];
    expect(steps.map((step) => step.to)).toEqual(["waiting"]);
    expect(steps[0]?.cause).toEqual({ kind: "session_stopped_by_user", attemptNumber: 1, code: "user_stop" });
    const queued = run([node("a", { state: "queued", attempt: attempt("pending", session("stopped", { stopReason: "user_stop" })) })], { runState: "running" });
    const queuedPlan = planNext(queued);
    expect(queuedPlan.kind === "settle_attempt" && queuedPlan.nodeSteps.map((step) => step.to)).toEqual(["running", "waiting"]);
    expect(queuedPlan.kind === "settle_attempt" && queuedPlan.nodeSteps[0]?.cause).toEqual({ kind: "bridge", via: "running" });
  });

  it("any other asked-for stop cancels the attempt without a completion and names it as cancelled by that reason", () => {
    for (const stopReason of ["run_stop", "runtime_error", "shutdown"]) {
      const plan = planNext(running({ acceptanceVerified: true }, "stopped", { stopReason }));
      expect(plan, stopReason).toMatchObject({ kind: "settle_attempt", attemptTo: "cancelled", attemptReasonCode: stopReason, completesNode: false });
      expect(plan.kind === "settle_attempt" && plan.nodeSteps[0]?.cause, stopReason).toEqual({ kind: "attempt_cancelled", attemptNumber: 1, code: stopReason });
    }
  });

  it("the cause shown for a waiting node whose attempt was cancelled by the user says so; any other cancellation does not", () => {
    const waiting = (reasonCode?: string) =>
      effectiveCause({ state: "waiting", attempt: { attemptNumber: 2, state: "cancelled", ...(reasonCode === undefined ? {} : { reasonCode }) } });
    expect(waiting("user_stop")).toEqual({ kind: "session_stopped_by_user", attemptNumber: 2, code: "user_stop" });
    expect(waiting("run_stop")).toEqual({ kind: "attempt_cancelled", attemptNumber: 2 });
    expect(waiting()).toEqual({ kind: "attempt_cancelled", attemptNumber: 2 });
  });

  it("a failed or cancelled session fails or cancels the attempt and parks a running node in waiting: no auto-retry, no node failure", () => {
    for (const [lifecycle, attemptTo, kind] of [["failed", "failed", "attempt_failed"], ["cancelled", "cancelled", "attempt_cancelled"], ["archived", "failed", "attempt_failed"]] as const) {
      const plan = planNext(running({}, lifecycle, { failureCode: "SESSION_X" }));
      expect(plan, lifecycle).toMatchObject({ kind: "settle_attempt", attemptTo, completesNode: false });
      const steps = plan.kind === "settle_attempt" ? plan.nodeSteps : [];
      expect(steps.map((step) => step.to), lifecycle).toEqual(["waiting"]);
      expect(steps[0]?.cause?.kind, lifecycle).toBe(kind);
    }
    const queued = run([node("a", { state: "queued", attempt: attempt("pending", session("failed", { failureCode: "SESSION_START_FAILED" })) })], { runState: "running" });
    const plan = planNext(queued);
    expect(plan.kind === "settle_attempt" && plan.nodeSteps.map((step) => step.to)).toEqual(["blocked"]);
  });

  it("a waiting node whose attempt completed is completed later, only when the criteria are verified by then", () => {
    const base = node("a", { state: "waiting", attempt: attempt("completed") });
    expect(planNext(run([base], { runState: "running", activeAttempts: 0 })).kind).toBe("settle_run");
    const late = planNext(run([{ ...base, acceptanceVerified: true }], { runState: "running", activeAttempts: 0 }));
    expect(late).toMatchObject({ kind: "complete_node", nodeKey: "a" });
    expect(late.kind === "complete_node" && late.nodeSteps.map((step) => step.to)).toEqual(["running", "completed"]);
  });

  it("while a stop of the run has no verdict nothing completes: not the session's end, not a waiting node, not the run", () => {
    const stopped = node("a", { state: "running", acceptanceVerified: true, attempt: attempt("running", session("stopped", { verified: true })) });
    expect(planNext(run([stopped], { runState: "running" }))).toMatchObject({ kind: "settle_attempt", completesNode: true });
    const ending = planNext(run([stopped], { runState: "running", ending: true }));
    expect(ending).toMatchObject({ kind: "settle_attempt", attemptTo: "completed", completesNode: false });
    expect(ending.kind === "settle_attempt" && ending.nodeSteps.map((step) => step.to)).toEqual(["waiting"]);

    const late = node("a", { state: "waiting", acceptanceVerified: true, attempt: attempt("completed") });
    expect(planNext(run([late], { runState: "running", activeAttempts: 0 })).kind).toBe("complete_node");
    expect(planNext(run([late], { runState: "running", activeAttempts: 0, ending: true })).kind).not.toBe("complete_node");

    const done = node("a", { state: "completed", acceptanceVerified: true, attempt: attempt("completed") });
    expect(planNext(run([done], { runState: "running", activeAttempts: 0 })).kind).toBe("complete_run");
    expect(planNext(run([done], { runState: "running", activeAttempts: 0, ending: true })).kind).not.toBe("complete_run");
  });

  it("the run completes only when every required node is completed and nothing is in flight; an optional node is cancelled, not waited for", () => {
    const done = (key: string) => node(key, { state: "completed", acceptanceVerified: true, attempt: attempt("completed") });
    expect(planNext(run([done("a"), node("b", { state: "running", attempt: attempt("running", session("running")) })], { runState: "running" })).kind).toBe("none");
    const complete = planNext(run([done("a"), done("b")], { runState: "running", activeAttempts: 0 }));
    expect(complete).toEqual({ kind: "complete_run", cancelNodeKeys: [] });
    const optional = planNext(run([done("a"), node("o", { required: false })], { runState: "running", activeAttempts: 0 }));
    expect(optional).toEqual({ kind: "complete_run", cancelNodeKeys: ["o"] });
    const noRequired = planNext(run([node("o", { required: false, state: "completed" })], { runState: "running", activeAttempts: 0 }));
    expect(noRequired.kind).not.toBe("complete_run");
    const inFlight = run([done("a")], { runState: "running", activeAttempts: 1 });
    expect(planNext(inFlight).kind).not.toBe("complete_run");
  });
});

describe("paths along the tables", () => {
  it("nodePath and runPath are the shortest ways, and `[]` when already there; the tables force the bridges", () => {
    expect(nodePath("queued", "queued")).toEqual([]);
    expect(nodePath("waiting", "completed")).toEqual(["running", "completed"]);
    expect(nodePath("queued", "waiting")).toEqual(["running", "waiting"]);
    expect(nodePath("pending", "queued")).toEqual(["queued"]);
    expect(nodePath("completed", "running")).toBeUndefined();
    expect(runPath("queued", "paused")).toEqual(["running", "paused"]);
    expect(runPath("waiting", "paused")).toEqual(["running", "paused"]);
    expect(runPath("paused", "running")).toEqual(["running"]);
    expect(runPath("cancelled", "running")).toBeUndefined();
  });

  it("every step of every path is allowed by its table, and every reachable pair has a path", () => {
    for (const from of NODE_STATES) {
      for (const to of NODE_STATES) {
        const path = nodePath(from, to);
        if (path === undefined) continue;
        let current: NodeState = from;
        for (const next of path) {
          expect(NODE_TRANSITIONS[current], `${current} -> ${next}`).toContain(next);
          current = next;
        }
        expect(current).toBe(to);
      }
    }
    for (const from of RUN_STATES) {
      for (const to of RUN_STATES) {
        const path = runPath(from, to);
        if (path === undefined) continue;
        let current: RunState = from;
        for (const next of path) {
          expect(RUN_TRANSITIONS[current]).toContain(next);
          current = next;
        }
        expect(current).toBe(to);
      }
    }
  });

  it("steps mark every intermediate state as a bridge and give the cause to the last one only", () => {
    const steps = nodeStepsTo("waiting", "completed", { kind: "not_needed" });
    expect(steps).toEqual([{ to: "running", cause: { kind: "bridge", via: "running" } }, { to: "completed", cause: { kind: "not_needed" } }]);
    expect(nodeStepsTo("pending", "queued")).toEqual([{ to: "queued" }]);
    expect(nodeStepsTo("completed", "pending")).toBeUndefined();
    expect(runStepsTo("queued", "paused")).toEqual([{ to: "running", cause: { kind: "bridge", via: "running" } }, { to: "paused" }]);
    expect(runStepsTo("running", "running")).toEqual([]);
    expect(runStepsTo("completed", "running")).toBeUndefined();
  });
});

describe("causes are readable and carry only ids and codes", () => {
  it("describes every kind without free text from outside", () => {
    const kinds = ["prerequisite_failed", "prerequisite_blocked", "prerequisite_cancelled", "external_prerequisite", "dispatch_refused", "approval_pending", "attempt_failed", "attempt_cancelled", "session_waiting_input", "awaiting_acceptance_evidence", "not_needed", "bridge"] as const;
    for (const kind of kinds) expect(describeCause({ kind, nodeKey: "a", code: "X", attemptNumber: 2, via: "running" }).length, kind).toBeGreaterThan(5);
    expect(describeCause({ kind: "dispatch_refused", code: "APPROVAL_DENIED" })).toContain("APPROVAL_DENIED");
  });

  it("a waiting node shows what its attempt says now", () => {
    expect(effectiveCause({ state: "waiting", attempt: attempt("failed") })).toEqual({ kind: "attempt_failed", attemptNumber: 1 });
    expect(effectiveCause({ state: "waiting", attempt: attempt("cancelled") })).toEqual({ kind: "attempt_cancelled", attemptNumber: 1 });
    expect(effectiveCause({ state: "waiting", attempt: attempt("completed") })).toEqual({ kind: "awaiting_acceptance_evidence", attemptNumber: 1 });
    expect(effectiveCause({ state: "waiting", attempt: attempt("running") })).toEqual({ kind: "session_waiting_input", attemptNumber: 1 });
    expect(effectiveCause({ state: "blocked", cause: { kind: "dispatch_refused" } })).toEqual({ kind: "dispatch_refused" });
    expect(effectiveCause({ state: "running" })).toBeUndefined();
  });
});

describe("completion is proved, never assumed", () => {
  it("a node completes with a completed attempt and verified acceptance evidence, nothing less", () => {
    const evidence = [verified];
    expect(verifyNodeCompletion({ attemptState: "completed", acceptanceVerified: true, acceptanceEvidence: evidence }).ok).toBe(true);
    for (const attemptState of ["pending", "running", "failed", "cancelled", undefined] as const) {
      expect(verifyNodeCompletion({ attemptState, acceptanceVerified: true, acceptanceEvidence: evidence }).ok, String(attemptState)).toBe(false);
    }
    expect(verifyNodeCompletion({ attemptState: "completed", acceptanceVerified: false, acceptanceEvidence: evidence }).ok).toBe(false);
    expect(verifyNodeCompletion({ attemptState: "completed", acceptanceVerified: true, acceptanceEvidence: [pending] }).ok).toBe(false);
    expect(verifyNodeCompletion({ attemptState: "completed", acceptanceVerified: true, acceptanceEvidence: [] }).ok).toBe(false);
  });

  it("a run completes with every required node completed with verified evidence and verified acceptance, and at least one required node", () => {
    const done = { key: "a", required: true, state: "completed" as const, evidence: [verified], acceptanceVerified: true };
    expect(verifyCompletion([done]).ok).toBe(true);
    expect(verifyCompletion([done, { ...done, key: "o", required: false, state: "waiting" }]).ok).toBe(true);
    expect(verifyCompletion([]).ok).toBe(false);
    expect(verifyCompletion([{ ...done, required: false }]).ok).toBe(false);
    expect(verifyCompletion([{ ...done, state: "waiting" }]).ok).toBe(false);
    expect(verifyCompletion([{ ...done, evidence: [pending] }]).ok).toBe(false);
    expect(verifyCompletion([{ ...done, acceptanceVerified: false }]).ok).toBe(false);
  });

  it("checkNodeTransition refuses completed without the proof, even with verified evidence", () => {
    const transition = { from: "running" as const, to: "completed" as const, source: "scheduler" as const, evidence: [verified] };
    expect(checkNodeTransition(transition).ok).toBe(false);
    const verdict = verifyNodeCompletion({ attemptState: "completed", acceptanceVerified: true, acceptanceEvidence: [verified] });
    expect(verdict.ok && checkNodeTransition(transition, verdict.proof).ok).toBe(true);
    expect(checkNodeTransition({ ...transition, evidence: [pending] }, verdict.ok ? verdict.proof : undefined).ok).toBe(false);
  });
});

describe("attempt transitions and control outcomes", () => {
  it("an attempt is born pending by the scheduler; it ends once; completed needs verified evidence", () => {
    expect(checkAttemptTransition({ from: null, to: "pending", source: "scheduler", evidence: [pending] }).ok).toBe(true);
    for (const source of ["user", "runtime", "approval", "recovery"] as const) expect(checkAttemptTransition({ from: null, to: "pending", source, evidence: [pending] }).ok, source).toBe(false);
    expect(checkAttemptTransition({ from: null, to: "running", source: "scheduler", evidence: [pending] }).ok).toBe(false);
    for (const from of ["completed", "failed", "cancelled"] as const) {
      for (const to of ["pending", "running", "completed", "failed", "cancelled"] as const) {
        expect(checkAttemptTransition({ from, to, source: "runtime", evidence: [verified] }).ok, `${from} -> ${to}`).toBe(false);
      }
    }
    expect(checkAttemptTransition({ from: "running", to: "pending", source: "runtime", evidence: [verified] }).ok).toBe(false);
    expect(checkAttemptTransition({ from: "pending", to: "completed", source: "runtime", evidence: [pending] }).ok).toBe(false);
    expect(checkAttemptTransition({ from: "pending", to: "completed", source: "runtime", evidence: [verified] }).ok).toBe(true);
    expect(checkAttemptTransition({ from: "running", to: "failed", source: "runtime", evidence: [] }).ok).toBe(false);
    expect(checkAttemptTransition({ from: "running", to: "failed", source: "nobody" as never, evidence: [verified] }).ok).toBe(false);
    for (const [from, targets] of Object.entries(ATTEMPT_TRANSITIONS)) {
      for (const to of targets) expect(checkAttemptTransition({ from: from as never, to, source: "runtime", evidence: [verified] }).ok, `${from} -> ${to}`).toBe(true);
    }
  });

  it("a control reaches one verdict: confirmed only when the gate was observed in the state the operation asks for", () => {
    expect(decideControlOutcome("pause", { state: "closed" })).toBe("confirmed");
    expect(decideControlOutcome("stop", { state: "closed" })).toBe("confirmed");
    expect(decideControlOutcome("resume", { state: "open" })).toBe("confirmed");
    expect(decideControlOutcome("pause", { state: "open" })).toBe("unknown");
    expect(decideControlOutcome("resume", { state: "closed" })).toBe("unknown");
    for (const operation of ["pause", "resume", "stop"] as const) expect(decideControlOutcome(operation, "unknown"), operation).toBe("unknown");
    expect(GATE_STATE_OF_OPERATION).toEqual({ pause: "closed", stop: "closed", resume: "open" });
    expect(isAllowedControlOutcome("pending", "confirmed")).toBe(true);
    expect(isAllowedControlOutcome("pending", "unknown")).toBe(true);
    expect(isAllowedControlOutcome("pending", "rejected")).toBe(true);
    expect(isAllowedControlOutcome("unknown", "confirmed")).toBe(true);
    expect(isAllowedControlOutcome("unknown", "rejected")).toBe(true);
    expect(isAllowedControlOutcome("unknown", "pending")).toBe(false);
    expect(isAllowedControlOutcome("unknown", "unknown")).toBe(false);
    for (const from of ["confirmed", "rejected"] as const) for (const to of ["pending", "confirmed", "unknown", "rejected"] as const) expect(isAllowedControlOutcome(from, to), `${from} -> ${to}`).toBe(false);
  });
});

describe("waitingOnKeys: the predecessors a pending node still waits for, derived and never stored", () => {
  const byKey = (nodes: NodeFacts[]) => new Map(nodes.map((candidate) => [candidate.key, candidate]));

  it("names the predecessors that are not completed and can still be satisfied, in key order", () => {
    const nodes = [
      node("a", { state: "running", attempt: attempt("running", session("running")) }),
      node("b", { state: "completed" }),
      node("c", { state: "queued" }),
      node("d", { state: "pending", dependsOn: ["c", "b", "a"] }),
    ];
    expect(waitingOnKeys(nodes[3]!, byKey(nodes))).toEqual(["a", "c"]);
  });

  it("is empty for a node that is not pending, for completed predecessors and for a predecessor that can no longer be satisfied (that is a blocker, not a wait)", () => {
    const failed = node("f", { state: "waiting", attempt: attempt("failed", session("failed")) });
    const done = node("g", { state: "completed" });
    const dependent = node("h", { state: "pending", dependsOn: ["f", "g"] });
    expect(waitingOnKeys(dependent, byKey([failed, done, dependent]))).toEqual([]);
    expect(waitingOnKeys({ state: "blocked", dependsOn: ["f"] }, byKey([failed]))).toEqual([]);
    expect(waitingOnKeys({ state: "queued", dependsOn: ["g"] }, byKey([done]))).toEqual([]);
  });
});
