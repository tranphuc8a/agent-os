import { describe, expect, it } from "vitest";
import { RUN_STATES, RUN_TERMINAL_STATES } from "../../../src/shared/contracts/index.js";
import {
  checkInstruction,
  checkRetry,
  checkRunStop,
  decideStopSettlement,
  stopEnd,
  timeLimitDue,
  type RetryFacts,
} from "../../../src/server/domain/orchestration/controls.js";

const LIVE_STATES = RUN_STATES.filter((state) => !(RUN_TERMINAL_STATES as readonly string[]).includes(state));

describe("checkRunStop", () => {
  it("needs the user's confirmation before anything else", () => {
    expect(checkRunStop("running", false, undefined)).toMatchObject({ ok: false, code: "RUN_CONFIRMATION_REQUIRED" });
    expect(checkRunStop("completed", false, undefined)).toMatchObject({ ok: false, code: "RUN_CONFIRMATION_REQUIRED" });
  });

  it("stops any live run and refuses every ended one", () => {
    for (const state of LIVE_STATES) expect(checkRunStop(state, true, undefined), state).toEqual({ ok: true, redrive: false });
    for (const state of RUN_TERMINAL_STATES) expect(checkRunStop(state, true, undefined), state).toMatchObject({ ok: false, code: "RUN_NOT_STOPPABLE" });
  });

  it("a stop that did not reach a verdict is asked again (redrive); another unsettled control refuses; a settled one does not matter", () => {
    for (const outcome of ["pending", "unknown"] as const) {
      expect(checkRunStop("running", true, { operation: "stop", origin: "user", outcome })).toEqual({ ok: true, redrive: true });
      expect(checkRunStop("paused", true, { operation: "stop", origin: "time_limit", outcome })).toEqual({ ok: true, redrive: true });
      expect(checkRunStop("running", true, { operation: "pause", origin: "user", outcome })).toMatchObject({ ok: false, code: "RUN_NOT_STOPPABLE" });
      expect(checkRunStop("running", true, { operation: "resume", origin: "user", outcome })).toMatchObject({ ok: false, code: "RUN_NOT_STOPPABLE" });
    }
    for (const outcome of ["confirmed", "rejected"] as const) {
      expect(checkRunStop("running", true, { operation: "pause", origin: "user", outcome })).toEqual({ ok: true, redrive: false });
      expect(checkRunStop("running", true, { operation: "stop", origin: "user", outcome })).toEqual({ ok: true, redrive: false });
    }
  });
});

describe("stopEnd and timeLimitDue", () => {
  it("the user's stop cancels the run; the time limit fails it with its own cause", () => {
    expect(stopEnd("user")).toEqual({ to: "cancelled", cause: { kind: "stopped_by_user" } });
    expect(stopEnd("time_limit")).toEqual({ to: "failed", cause: { kind: "time_limit" } });
  });

  it("the limit counts from the confirmed start, includes the boundary and never expires without a limit", () => {
    expect(timeLimitDue(1000, null, 10 ** 12)).toBe(false);
    expect(timeLimitDue(1000, 500, 1499)).toBe(false);
    expect(timeLimitDue(1000, 500, 1500)).toBe(true);
    expect(timeLimitDue(1000, 500, 9999)).toBe(true);
  });
});

describe("decideStopSettlement", () => {
  const closed = { state: "closed", step: 2 } as never;
  const open = { state: "open", step: 1 } as never;
  it("confirms only with the gate observed closed and no live attempt", () => {
    expect(decideStopSettlement(closed, 0)).toEqual({ kind: "confirm" });
    expect(decideStopSettlement(closed, 2)).toEqual({ kind: "wait", liveAttempts: 2 });
    expect(decideStopSettlement(open, 0)).toEqual({ kind: "unverified" });
    expect(decideStopSettlement(open, 3)).toEqual({ kind: "unverified" });
    expect(decideStopSettlement("unknown", 0)).toEqual({ kind: "unverified" });
  });
});

describe("checkRetry (WO-010)", () => {
  const base: RetryFacts = { runState: "running", nodeState: "waiting", maxRetriesPerNode: 1, attempts: ["failed"], alreadyAuthorized: false, stopping: false };
  const code = (facts: Partial<RetryFacts>, confirmed = true): string | undefined => {
    const verdict = checkRetry({ ...base, ...facts }, confirmed);
    return verdict.ok ? undefined : verdict.code;
  };

  it("allows a confirmed retry of a failed or cancelled latest attempt within the policy", () => {
    expect(code({})).toBeUndefined();
    expect(code({ attempts: ["cancelled"] })).toBeUndefined();
    expect(code({ nodeState: "blocked" })).toBeUndefined();
    expect(code({ attempts: ["failed", "failed"], maxRetriesPerNode: 2 })).toBeUndefined();
  });

  it("needs confirmation", () => {
    expect(code({}, false)).toBe("RUN_CONFIRMATION_REQUIRED");
  });

  it("the policy counts retries after the first attempt; 0 allows none", () => {
    expect(code({ maxRetriesPerNode: 0 })).toBe("NODE_RETRY_LIMIT_REACHED");
    expect(code({ attempts: ["failed", "failed"], maxRetriesPerNode: 1 })).toBe("NODE_RETRY_LIMIT_REACHED");
    expect(code({ attempts: ["failed", "failed"], maxRetriesPerNode: 2 })).toBeUndefined();
  });

  it("refuses an ended run, a stopping run, a node that is not waiting or blocked, no attempt and an attempt that did not end badly", () => {
    for (const runState of RUN_TERMINAL_STATES) expect(code({ runState: runState }), runState).toBe("NODE_RETRY_NOT_AVAILABLE");
    expect(code({ stopping: true })).toBe("NODE_RETRY_NOT_AVAILABLE");
    for (const nodeState of ["pending", "queued", "running", "completed", "failed", "cancelled", "awaiting_approval", "paused"] as const) {
      expect(code({ nodeState }), nodeState).toBe("NODE_RETRY_NOT_AVAILABLE");
    }
    expect(code({ attempts: [] })).toBe("NODE_RETRY_NOT_AVAILABLE");
    for (const latest of ["pending", "running", "completed"] as const) expect(code({ attempts: [latest] }), latest).toBe("NODE_RETRY_NOT_AVAILABLE");
    expect(code({ alreadyAuthorized: true })).toBe("NODE_RETRY_NOT_AVAILABLE");
  });

  it("a retry already confirmed is reported before the limit", () => {
    expect(code({ alreadyAuthorized: true, maxRetriesPerNode: 0 })).toBe("NODE_RETRY_NOT_AVAILABLE");
  });
});

describe("checkInstruction (WO-014)", () => {
  it("needs a run that has not ended and a live attempt", () => {
    for (const runState of LIVE_STATES) expect(checkInstruction({ runState, nodeState: "running", attemptLive: true }), runState).toEqual({ ok: true });
    for (const runState of RUN_TERMINAL_STATES) {
      expect(checkInstruction({ runState: runState, nodeState: "running", attemptLive: true }), runState).toMatchObject({ ok: false, code: "NODE_INSTRUCTION_NOT_ACCEPTED" });
    }
    expect(checkInstruction({ runState: "running", nodeState: "waiting", attemptLive: false })).toMatchObject({ ok: false, code: "NODE_INSTRUCTION_NOT_ACCEPTED" });
  });
});
