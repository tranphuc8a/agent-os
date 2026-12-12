import { describe, expect, it } from "vitest";
import {
  ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS,
  ORCHESTRATION_ERROR_CODES,
  ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS,
  SESSION_ERROR_CODES,
  runRecoverySchema,
  type EvidenceRef,
} from "../../../src/shared/contracts/index.js";
import {
  abandonAvailability,
  abandonableAtMs,
  checkAbandon,
  decideStopSettlement,
  isUnsettled,
  type AbandonFacts,
} from "../../../src/server/domain/orchestration/controls.js";
import { dispatchHoldOf, holdAllows, isLostOnRestart, recoveryOf } from "../../../src/server/domain/orchestration/recovery.js";
import {
  describeCause,
  effectiveCause,
  planNext,
  type AttemptFacts,
  type NodeFacts,
  type RunFacts,
  type SessionObservation,
} from "../../../src/server/domain/orchestration/scheduling.js";

const verified: EvidenceRef = { source: "test", occurredAt: "2026-12-06T09:00:00.000Z", status: "verified" };
const RESTARTED = SESSION_ERROR_CODES.backendRestarted;

let counter = 0;
function node(key: string, overrides: Partial<NodeFacts> = {}): NodeFacts {
  counter += 1;
  return { nodeId: `n-${key}`, key, taskId: `t-${key}`, position: counter, required: true, state: "pending", dependsOn: [], acceptanceVerified: false, externals: [], ...overrides };
}
function run(nodes: NodeFacts[], overrides: Partial<RunFacts> = {}): RunFacts {
  const ordered = nodes.map((candidate, index) => ({ ...candidate, position: index }));
  return { runState: "waiting", gate: "open", concurrencyLimit: 4, activeAttempts: 0, nodes: ordered, ...overrides };
}
const attempt = (state: AttemptFacts["state"], extra: Partial<AttemptFacts> = {}): AttemptFacts => ({ attemptId: "a1", attemptNumber: 1, state, ...extra });
const session = (lifecycle: SessionObservation["lifecycle"], overrides: Partial<SessionObservation> = {}): SessionObservation => ({
  lifecycle,
  verified: true,
  evidence: [verified],
  ...overrides,
});
const lostNode = (key: string, overrides: Partial<NodeFacts> = {}): NodeFacts =>
  node(key, { state: "waiting", attempt: attempt("failed", { reasonCode: RESTARTED }), ...overrides });

describe("a run with an attempt lost on a restart is never completed", () => {
  const done = (key: string): NodeFacts => node(key, { state: "completed", attempt: attempt("completed") });

  it("completes when every required node did and nothing is lost: the control case", () => {
    const optional = node("opt", { required: false, state: "pending" });
    expect(planNext(run([done("a"), optional]))).toEqual({ kind: "complete_run", cancelNodeKeys: ["opt"] });
  });

  it("does not complete, and does not cancel the lost optional node, while an optional node is lost on a restart", () => {
    const plan = planNext(run([done("a"), lostNode("opt", { required: false })]));
    expect(plan.kind).not.toBe("complete_run");
    expect(plan.kind).not.toBe("settle_run");
  });

  it("does not complete either when the lost node is the only thing left of the required work", () => {
    expect(planNext(run([done("a"), lostNode("b")])).kind).not.toBe("complete_run");
  });

  it("completes again once the node has a newer attempt that is not lost (the retry went through)", () => {
    const retried = node("opt", { required: false, state: "completed", attempt: attempt("completed", { attemptNumber: 2 }) });
    expect(planNext(run([done("a"), retried])).kind).toBe("complete_run");
  });
});

describe("an attempt lost on a restart", () => {
  it("is recognised only for a FAILED attempt with the restart code", () => {
    expect(isLostOnRestart({ state: "failed", reasonCode: RESTARTED })).toBe(true);
    expect(isLostOnRestart({ state: "cancelled", reasonCode: RESTARTED })).toBe(false);
    expect(isLostOnRestart({ state: "failed", reasonCode: "SESSION_RUNTIME_FAILED" })).toBe(false);
    expect(isLostOnRestart({ state: "failed" })).toBe(false);
    expect(isLostOnRestart(undefined)).toBe(false);
  });

  it("settles a running attempt whose session MOD-05 failed after the restart: attempt failed, node waiting, cause session_lost_on_restart", () => {
    const lost = node("a", { state: "running", attempt: attempt("running", { session: session("failed", { failureCode: RESTARTED, verified: false }) }) });
    const plan = planNext(run([lost], { runState: "running", activeAttempts: 1 }));
    expect(plan).toMatchObject({ kind: "settle_attempt", attemptTo: "failed", attemptReasonCode: RESTARTED, completesNode: false });
    if (plan.kind !== "settle_attempt") throw new Error("unreachable");
    expect(plan.nodeSteps).toEqual([{ to: "waiting", cause: { kind: "session_lost_on_restart", attemptNumber: 1, code: RESTARTED } }]);
  });

  it("a queued node whose session was lost is blocked (a start that never became work), with the same cause", () => {
    const lost = node("a", { state: "queued", attempt: attempt("pending", { session: session("failed", { failureCode: RESTARTED, verified: false }) }) });
    const plan = planNext(run([lost], { runState: "running", activeAttempts: 1 }));
    expect(plan).toMatchObject({ kind: "settle_attempt", attemptTo: "failed" });
    if (plan.kind !== "settle_attempt") throw new Error("unreachable");
    expect(plan.nodeSteps).toEqual([{ to: "blocked", cause: { kind: "session_lost_on_restart", attemptNumber: 1, code: RESTARTED } }]);
  });

  it("any other failure code keeps the plain attempt_failed cause", () => {
    const failed = node("a", { state: "running", attempt: attempt("running", { session: session("failed", { failureCode: "SESSION_RUNTIME_FAILED" }) }) });
    const plan = planNext(run([failed], { runState: "running", activeAttempts: 1 }));
    if (plan.kind !== "settle_attempt") throw new Error("unreachable");
    expect(plan.nodeSteps[0]?.cause).toEqual({ kind: "attempt_failed", attemptNumber: 1, code: "SESSION_RUNTIME_FAILED" });
  });

  it("a cancelled session with the restart code is NOT a lost session (only a failure is)", () => {
    const cancelled = node("a", { state: "running", attempt: attempt("running", { session: session("cancelled", { failureCode: RESTARTED }) }) });
    const plan = planNext(run([cancelled], { runState: "running", activeAttempts: 1 }));
    if (plan.kind !== "settle_attempt") throw new Error("unreachable");
    expect(plan.nodeSteps[0]?.cause?.kind).toBe("attempt_cancelled");
  });

  it("shows the cause of a waiting node from its attempt, and describes it without ids or paths", () => {
    expect(effectiveCause({ state: "waiting", attempt: { attemptNumber: 2, state: "failed", reasonCode: RESTARTED } })).toEqual({
      kind: "session_lost_on_restart",
      attemptNumber: 2,
      code: RESTARTED,
    });
    expect(effectiveCause({ state: "waiting", attempt: { attemptNumber: 2, state: "failed", reasonCode: "X" } })).toEqual({ kind: "attempt_failed", attemptNumber: 2 });
    expect(describeCause({ kind: "session_lost_on_restart", attemptNumber: 2, code: RESTARTED })).toBe(
      `the session of attempt 2 could not be verified after a restart (${RESTARTED})`,
    );
  });
});

describe("the dispatch hold", () => {
  it("is control_unsettled for a pending or unknown control of any operation, and nothing for a confirmed or rejected one", () => {
    expect(dispatchHoldOf({ outcome: "pending" }, [])).toBe("control_unsettled");
    expect(dispatchHoldOf({ outcome: "unknown" }, [])).toBe("control_unsettled");
    expect(dispatchHoldOf({ outcome: "confirmed" }, [])).toBeUndefined();
    expect(dispatchHoldOf({ outcome: "rejected" }, [])).toBeUndefined();
    expect(dispatchHoldOf(undefined, [])).toBeUndefined();
    expect(isUnsettled({ outcome: "unknown" })).toBe(true);
    expect(isUnsettled(undefined)).toBe(false);
  });

  it("is lost_on_restart while a lost attempt has no confirmed retry, and gone once the user confirmed it", () => {
    const lost = { attempt: { state: "failed", reasonCode: RESTARTED } };
    expect(dispatchHoldOf(undefined, [lost])).toBe("lost_on_restart");
    expect(dispatchHoldOf(undefined, [{ ...lost, retryAuthorized: false }])).toBe("lost_on_restart");
    expect(dispatchHoldOf(undefined, [{ ...lost, retryAuthorized: true }])).toBeUndefined();
    expect(dispatchHoldOf(undefined, [{ ...lost, retryAuthorized: true }, lost])).toBe("lost_on_restart");
    expect(dispatchHoldOf(undefined, [{ attempt: { state: "failed", reasonCode: "SESSION_RUNTIME_FAILED" } }])).toBeUndefined();
  });

  it("an unsettled control wins over the restart hold, and allows nothing, not even a confirmed retry; the restart hold allows only the confirmed retry", () => {
    expect(dispatchHoldOf({ outcome: "pending" }, [{ attempt: { state: "failed", reasonCode: RESTARTED } }])).toBe("control_unsettled");
    expect(holdAllows(undefined, {})).toBe(true);
    expect(holdAllows("control_unsettled", { retryAuthorized: true })).toBe(false);
    expect(holdAllows("recovery", { retryAuthorized: true })).toBe(false);
    expect(holdAllows("lost_on_restart", { retryAuthorized: true })).toBe(true);
    expect(holdAllows("lost_on_restart", {})).toBe(false);
  });

  it("planNext dispatches a ready pending node without a hold and none with any hold; the restart hold lets the confirmed retry through", () => {
    const ready = () => node("b");
    expect(planNext(run([ready()]))).toEqual({ kind: "dispatch", nodeKey: "b" });
    for (const hold of ["control_unsettled", "lost_on_restart", "recovery"] as const) {
      expect(planNext(run([ready()], { hold })), hold).not.toMatchObject({ kind: "dispatch" });
    }
    const retry = lostNode("r", { retryAuthorized: true });
    expect(planNext(run([retry], { hold: "lost_on_restart" }))).toEqual({ kind: "dispatch", nodeKey: "r" });
    expect(planNext(run([retry], { hold: "control_unsettled" }))).not.toMatchObject({ kind: "dispatch" });
    expect(planNext(run([retry], { hold: "recovery" }))).not.toMatchObject({ kind: "dispatch" });
  });

  it("a hold still follows evidence: a finished attempt settles and a dependent of a failed node is blocked", () => {
    const ended = node("a", { state: "running", attempt: attempt("running", { session: session("stopped") }), acceptanceVerified: false });
    expect(planNext(run([ended], { runState: "running", activeAttempts: 1, hold: "recovery" })).kind).toBe("settle_attempt");
    const dependent = node("b", { dependsOn: ["a"] });
    expect(planNext(run([lostNode("a"), dependent], { hold: "lost_on_restart" }))).toMatchObject({ kind: "block_node", nodeKey: "b" });
  });
});

describe("a stop and an attempt lost on a restart", () => {
  const closed = { state: "closed" } as never;
  it("is confirmed only without a lost attempt: a restart's end proves nothing about the process", () => {
    expect(decideStopSettlement(closed, 0, 0)).toEqual({ kind: "confirm" });
    expect(decideStopSettlement(closed, 0)).toEqual({ kind: "confirm" });
    expect(decideStopSettlement(closed, 0, 2)).toEqual({ kind: "unverified_process", lostAttempts: 2 });
  });

  it("keeps the other verdicts first: an unreadable gate is unverified, a live attempt waits", () => {
    expect(decideStopSettlement("unknown", 0, 1)).toEqual({ kind: "unverified" });
    expect(decideStopSettlement(closed, 1, 1)).toEqual({ kind: "wait", liveAttempts: 1 });
  });
});

describe("workflow.run.abandon rules", () => {
  const T0 = 1_000_000;
  const facts = (overrides: Partial<AbandonFacts> = {}): AbandonFacts => ({
    runState: "running",
    latest: { operation: "stop", origin: "user", outcome: "unknown", requestedAtMs: T0 },
    liveAttempts: 1,
    lostAttempts: 0,
    nowMs: T0 + ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS,
    ...overrides,
  });

  it("names its wait: twice the longest wait between the scheduler's own stop tries", () => {
    expect(ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS).toBe(2 * ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS);
    expect(ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS).toBe(120_000);
  });

  it("is available for an unsettled stop (pending or unknown, the user's or the time limit's) past the wait with a live attempt", () => {
    expect(abandonAvailability(facts())).toEqual({ ok: true });
    for (const outcome of ["pending", "unknown"] as const) {
      for (const origin of ["user", "time_limit"] as const) {
        expect(abandonAvailability(facts({ latest: { operation: "stop", origin, outcome, requestedAtMs: T0 } })), `${origin} ${outcome}`).toEqual({ ok: true });
      }
    }
    for (const runState of ["queued", "running", "waiting", "paused", "blocked"] as const) {
      expect(abandonAvailability(facts({ runState })), runState).toEqual({ ok: true });
    }
  });

  it("is refused one millisecond too early, and a terminal run, a settled stop, another operation or no control never qualify", () => {
    const early = abandonAvailability(facts({ nowMs: T0 + ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS - 1 }));
    expect(early).toMatchObject({ ok: false, code: ORCHESTRATION_ERROR_CODES.notAbandonable });
    for (const runState of ["completed", "failed", "cancelled"] as const) {
      expect(abandonAvailability(facts({ runState })), runState).toMatchObject({ ok: false, code: ORCHESTRATION_ERROR_CODES.notAbandonable });
    }
    for (const outcome of ["confirmed", "rejected"] as const) {
      expect(abandonAvailability(facts({ latest: { operation: "stop", origin: "user", outcome, requestedAtMs: T0 } })), outcome).toMatchObject({ ok: false });
    }
    for (const operation of ["pause", "resume"] as const) {
      expect(abandonAvailability(facts({ latest: { operation, origin: "user", outcome: "unknown", requestedAtMs: T0 } })), operation).toMatchObject({ ok: false });
    }
    expect(abandonAvailability(facts({ latest: undefined }))).toMatchObject({ ok: false });
  });

  it("is refused when nothing is alive and nothing is lost: the stop settles by itself, and cancel is the way for a run that has nothing alive", () => {
    expect(abandonAvailability(facts({ liveAttempts: 0 }))).toMatchObject({ ok: false, code: ORCHESTRATION_ERROR_CODES.notAbandonable });
  });

  it("is available for a stop past the wait when an attempt is only lost on a restart (nothing alive), and still waits for the whole wait", () => {
    expect(abandonAvailability(facts({ liveAttempts: 0, lostAttempts: 1 }))).toEqual({ ok: true });
    expect(abandonAvailability(facts({ liveAttempts: 0, lostAttempts: 1, nowMs: T0 + ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS - 1 }))).toMatchObject({ ok: false });
  });

  it("is available at once, without the wait, for a lost attempt when no stop waits and nothing is alive; any other newest control or none", () => {
    const lost = { liveAttempts: 0, lostAttempts: 1, nowMs: T0 };
    expect(abandonAvailability(facts({ ...lost, latest: undefined }))).toEqual({ ok: true });
    for (const operation of ["pause", "resume"] as const) {
      expect(abandonAvailability(facts({ ...lost, latest: { operation, origin: "user", outcome: "unknown", requestedAtMs: T0 } })), operation).toEqual({ ok: true });
    }
    for (const outcome of ["confirmed", "rejected"] as const) {
      expect(abandonAvailability(facts({ ...lost, latest: { operation: "stop", origin: "user", outcome, requestedAtMs: T0 } })), outcome).toEqual({ ok: true });
    }
  });

  it("refuses a run with nothing alive and nothing lost whatever the newest control is: there is nothing to abandon", () => {
    for (const latest of [undefined, { operation: "pause" as const, origin: "user" as const, outcome: "unknown" as const, requestedAtMs: T0 }]) {
      expect(abandonAvailability(facts({ liveAttempts: 0, lostAttempts: 0, latest })), String(latest?.operation)).toMatchObject({ ok: false, code: ORCHESTRATION_ERROR_CODES.notAbandonable });
    }
  });

  it("refuses a live attempt with no stop waiting, even beside a lost one: stop the run first", () => {
    expect(abandonAvailability(facts({ liveAttempts: 1, lostAttempts: 1, latest: undefined }))).toMatchObject({ ok: false, code: ORCHESTRATION_ERROR_CODES.notAbandonable });
    expect(abandonAvailability(facts({ liveAttempts: 1, lostAttempts: 0, latest: undefined }))).toMatchObject({ ok: false });
    expect(abandonAvailability(facts({ liveAttempts: 1, lostAttempts: 1, runState: "completed", latest: undefined }))).toMatchObject({ ok: false });
  });

  it("needs BOTH the confirmation and the acknowledgement, checked before anything else", () => {
    expect(checkAbandon(facts(), true, true)).toEqual({ ok: true });
    for (const [confirmed, acknowledged] of [[false, true], [true, false], [false, false]] as const) {
      expect(checkAbandon(facts({ runState: "completed" }), confirmed, acknowledged)).toMatchObject({ ok: false, code: ORCHESTRATION_ERROR_CODES.confirmationRequired });
    }
    expect(checkAbandon(facts({ runState: "completed" }), true, true)).toMatchObject({ code: ORCHESTRATION_ERROR_CODES.notAbandonable });
  });

  it("tells from when a run can be abandoned, and never for a run that cannot be", () => {
    const base = { runState: "running" as const, latest: { operation: "stop" as const, origin: "user" as const, outcome: "pending" as const, requestedAtMs: T0 }, liveAttempts: 2, lostAttempts: 0 };
    expect(abandonableAtMs(base)).toBe(T0 + ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS);
    expect(abandonableAtMs({ ...base, liveAttempts: 0 })).toBeUndefined();
    expect(abandonableAtMs({ ...base, runState: "cancelled" })).toBeUndefined();
    expect(abandonableAtMs({ ...base, latest: { ...base.latest, outcome: "confirmed" } })).toBeUndefined();
    expect(abandonableAtMs({ ...base, latest: { ...base.latest, operation: "pause" } })).toBeUndefined();
    expect(abandonableAtMs({ ...base, liveAttempts: 0, lostAttempts: 1 })).toBe(T0 + ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS);
    expect(abandonableAtMs({ ...base, latest: undefined, liveAttempts: 0, lostAttempts: 1, lostSinceMs: T0 + 5 })).toBe(T0 + 5);
    expect(abandonableAtMs({ ...base, latest: undefined, liveAttempts: 1, lostAttempts: 1, lostSinceMs: T0 + 5 })).toBeUndefined();
    expect(abandonableAtMs({ ...base, latest: undefined, liveAttempts: 0, lostAttempts: 0 })).toBeUndefined();
  });
});

describe("the recovery view of a run", () => {
  const lost = { key: "a", attempt: { state: "failed", reasonCode: RESTARTED, attemptNumber: 3 } };
  const base = { nodes: [], hold: undefined, abandoned: false, hasStop: false };

  it("is empty for a run that needs nothing", () => {
    expect(recoveryOf(base)).toEqual({ reasons: [], lostOnRestart: [], dispatchHeld: false, abandoned: false, earlierProcessUnverified: [], processStopUnverified: false });
  });

  it("names a lost attempt by node and number, holds dispatch, and does not call the process stop unverified without a stop", () => {
    const view = recoveryOf({ ...base, nodes: [lost], hold: "lost_on_restart" });
    expect(view.lostOnRestart).toEqual([{ nodeKey: "a", attemptNumber: 3 }]);
    expect(view.reasons.map((reason) => reason.code)).toEqual(["session_lost_on_restart"]);
    expect(view).toMatchObject({ dispatchHeld: true, abandoned: false, processStopUnverified: false });
  });

  it("flags a stop asked after the process was lost as unverified; abandonment flags it and says so with its own reason", () => {
    const stopped = recoveryOf({ ...base, nodes: [lost], hasStop: true });
    expect(stopped.processStopUnverified).toBe(true);
    expect(stopped.reasons.map((reason) => reason.code)).toEqual(["session_lost_on_restart", "stop_unverified"]);
    const abandoned = recoveryOf({ ...base, abandoned: true, hasStop: true, abandonableAt: "2026-12-12T00:00:00.000Z" });
    expect(abandoned).toMatchObject({ abandoned: true, processStopUnverified: true, abandonableAt: "2026-12-12T00:00:00.000Z" });
    expect(abandoned.reasons.map((reason) => reason.code)).toEqual(["abandoned_unverified"]);
  });

  it("says control_unsettled while a control has no verdict, and keeps labels free of ids, paths and pids", () => {
    const view = recoveryOf({ ...base, nodes: [lost], hold: "control_unsettled", hasStop: true, abandoned: false });
    expect(view.reasons.map((reason) => reason.code)).toEqual(["session_lost_on_restart", "control_unsettled", "stop_unverified"]);
    expect(runRecoverySchema.safeParse(view).success).toBe(true);
    for (const reason of view.reasons) expect(reason.label).not.toMatch(/[\\/]|\bpid\b|[0-9a-f]{8}-[0-9a-f]{4}/i);
  });
});
