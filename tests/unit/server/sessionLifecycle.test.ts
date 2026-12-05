import { describe, expect, it } from "vitest";
import { SESSION_LIFECYCLES, type SessionLifecycle } from "../../../src/shared/contracts/index.js";
import {
  canTransitionSession,
  isArchivableLifecycle,
  isLiveLifecycle,
  isRuntimeReportableState,
  isUnsettledLifecycle,
} from "../../../src/server/domain/sessions/lifecycle.js";

const ALLOWED: Record<SessionLifecycle, SessionLifecycle[]> = {
  creating: ["running", "waiting", "failed", "cancelled", "stopped"],
  running: ["waiting", "stopped", "failed", "cancelled"],
  waiting: ["running", "stopped", "failed", "cancelled"],
  stopped: ["archived"],
  failed: ["archived"],
  cancelled: ["archived"],
  archived: [],
};

describe("session transition table (design MOD-05 §4)", () => {
  for (const from of SESSION_LIFECYCLES) {
    for (const to of SESSION_LIFECYCLES) {
      const expected = ALLOWED[from].includes(to);
      it(`${from} -> ${to} is ${expected ? "allowed" : "refused"}`, () => {
        expect(canTransitionSession(from, to)).toBe(expected);
      });
    }
  }

  it("archived is terminal and nothing re-enters creating", () => {
    for (const lifecycle of SESSION_LIFECYCLES) {
      expect(canTransitionSession("archived", lifecycle)).toBe(false);
      expect(canTransitionSession(lifecycle, "creating")).toBe(false);
    }
  });

  it("disconnected and unknown are not lifecycle values", () => {
    expect(SESSION_LIFECYCLES).not.toContain("disconnected");
    expect(SESSION_LIFECYCLES).not.toContain("unknown");
  });
});

describe("lifecycle predicates", () => {
  it("only running/waiting are live; creating is unsettled but not live", () => {
    expect(SESSION_LIFECYCLES.filter(isLiveLifecycle)).toEqual(["running", "waiting"]);
    expect(SESSION_LIFECYCLES.filter(isUnsettledLifecycle)).toEqual(["creating", "running", "waiting"]);
  });

  it("only stopped/failed/cancelled can be archived", () => {
    expect(SESSION_LIFECYCLES.filter(isArchivableLifecycle)).toEqual(["stopped", "failed", "cancelled"]);
  });

  it("a runtime may report running/waiting/stopped/failed/cancelled, never creating or archived", () => {
    expect(SESSION_LIFECYCLES.filter(isRuntimeReportableState)).toEqual([
      "running",
      "waiting",
      "stopped",
      "failed",
      "cancelled",
    ]);
  });
});
