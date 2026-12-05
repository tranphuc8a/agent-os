import { describe, expect, it } from "vitest";
import type { AcceptanceCriterion, TaskLifecycle } from "../../../src/shared/contracts/index.js";
import { checkCompletion } from "../../../src/server/domain/tasks/acceptance.js";
import { findCycleThroughNewEdge, hasCycle, type Edge } from "../../../src/server/domain/tasks/dag.js";
import { evaluateDependency, judgePrerequisites } from "../../../src/server/domain/tasks/dependencyEvaluation.js";
import {
  canTransitionCriterion,
  canTransitionTask,
  isTerminalTask,
  needsSatisfiedPrerequisites,
} from "../../../src/server/domain/tasks/taskRules.js";

const edge = (predecessorTaskId: string, successorTaskId: string): Edge => ({ predecessorTaskId, successorTaskId });

describe("findCycleThroughNewEdge", () => {
  it("accepts edges that keep the graph acyclic, including diamonds and disjoint graphs", () => {
    const edges = [edge("a", "b"), edge("a", "c"), edge("b", "d")];
    expect(findCycleThroughNewEdge(edges, "c", "d")).toBeUndefined();
    expect(findCycleThroughNewEdge(edges, "x", "y")).toBeUndefined();
    expect(findCycleThroughNewEdge([], "a", "b")).toBeUndefined();
  });

  it("reports A->B->A with both nodes", () => {
    expect(findCycleThroughNewEdge([edge("a", "b")], "b", "a")).toEqual(["a", "b"]);
  });

  it("reports the whole path of a long cycle in order", () => {
    const edges = [edge("a", "b"), edge("b", "c"), edge("c", "d")];
    expect(findCycleThroughNewEdge(edges, "d", "a")).toEqual(["a", "b", "c", "d"]);
  });

  it("reports the shortest cycle, deterministically, when several exist", () => {
    const edges = [edge("a", "b"), edge("b", "z"), edge("a", "c"), edge("c", "d"), edge("d", "z")];
    expect(findCycleThroughNewEdge(edges, "z", "a")).toEqual(["a", "b", "z"]);
  });

  it("detects a self edge as a cycle of one node", () => {
    expect(findCycleThroughNewEdge([], "a", "a")).toEqual(["a"]);
  });

  it("agrees with a whole-graph check", () => {
    const edges = [edge("a", "b"), edge("b", "c")];
    expect(hasCycle(edges)).toBe(false);
    expect(hasCycle([...edges, edge("c", "a")])).toBe(true);
    expect(findCycleThroughNewEdge(edges, "c", "a")).toBeDefined();
  });
});

describe("evaluateDependency", () => {
  const facts = (lifecycle: TaskLifecycle, withReference = true) => ({
    taskId: "t1",
    title: "Prereq",
    lifecycle,
    ...(withReference ? { terminalTransition: { eventId: "ev-1", occurredAt: "2026-12-01T10:00:00.000Z" } } : {}),
  });

  it("is satisfied only by a completed predecessor with a committed completion event", () => {
    const done = evaluateDependency(facts("completed"));
    expect(done).toMatchObject({ lifecycle: "satisfied" });
    expect(done.evidence).toEqual([
      { source: "task-management", occurredAt: "2026-12-01T10:00:00.000Z", eventId: "ev-1", status: "verified" },
    ]);
    expect(done.reason).toBeUndefined();
    expect(evaluateDependency(facts("completed", false)).lifecycle).toBe("unsatisfied");
  });

  it("is failed for a failed predecessor and names it with the failure reference", () => {
    const result = evaluateDependency(facts("failed"));
    expect(result.lifecycle).toBe("failed");
    expect(result.reason).toContain("Prereq");
    expect(result.reason).toContain("ev-1");
  });

  it("is blocked for a cancelled or blocked predecessor and unsatisfied otherwise", () => {
    expect(evaluateDependency(facts("cancelled")).lifecycle).toBe("blocked");
    expect(evaluateDependency(facts("blocked", false)).lifecycle).toBe("blocked");
    for (const state of ["pending", "running", "waiting"] as const) {
      const result = evaluateDependency(facts(state, false));
      expect(result.lifecycle).toBe("unsatisfied");
      expect(result.reason).toContain(state);
    }
  });

  it("judges prerequisites: failed outranks unsatisfied; empty is ok", () => {
    expect(judgePrerequisites([])).toEqual({ ok: true });
    const failed = { evaluation: evaluateDependency(facts("failed")) };
    const pending = { evaluation: evaluateDependency(facts("pending", false)) };
    const satisfied = { evaluation: evaluateDependency(facts("completed")) };
    expect(judgePrerequisites([satisfied])).toEqual({ ok: true });
    expect(judgePrerequisites([pending, satisfied])).toMatchObject({ ok: false, kind: "unsatisfied" });
    const mixed = judgePrerequisites([pending, failed]);
    expect(mixed).toMatchObject({ ok: false, kind: "failed" });
    expect(!mixed.ok && mixed.reasons).toHaveLength(2);
  });
});

describe("checkCompletion", () => {
  const criterion = (
    id: string,
    lifecycle: AcceptanceCriterion["lifecycle"],
    required = true,
  ): AcceptanceCriterion => ({
    acceptanceCriterionId: id,
    taskId: "t",
    description: id,
    required,
    lifecycle,
    evidence: [],
  });

  it("passes only when every required criterion is verified", () => {
    expect(checkCompletion([criterion("a", "verified"), criterion("b", "verified"), criterion("c", "pending", false)])).toEqual({ ok: true });
  });

  it("lists the required criteria that are not verified", () => {
    const verdict = checkCompletion([criterion("a", "verified"), criterion("b", "pending"), criterion("c", "failed")]);
    expect(verdict).toMatchObject({ ok: false, kind: "missing", criterionIds: ["b", "c"] });
  });

  it("reports unavailable evidence separately", () => {
    const verdict = checkCompletion([criterion("a", "unavailable"), criterion("b", "pending")]);
    expect(verdict).toMatchObject({ ok: false, kind: "unavailable", criterionIds: ["a"] });
  });

  it("refuses a task without a required criterion", () => {
    expect(checkCompletion([])).toMatchObject({ ok: false, kind: "missing", criterionIds: [] });
    expect(checkCompletion([criterion("a", "verified", false)])).toMatchObject({ ok: false });
  });
});

describe("task and criterion state machines", () => {
  it("never leaves a terminal state", () => {
    const all: TaskLifecycle[] = ["pending", "blocked", "running", "waiting", "failed", "completed", "cancelled"];
    for (const from of ["failed", "completed", "cancelled"] as const) {
      expect(isTerminalTask(from)).toBe(true);
      for (const to of all) expect(canTransitionTask(from, to)).toBe(false);
    }
  });

  it("allows exactly the transitions of contracts.md", () => {
    expect(canTransitionTask("pending", "running")).toBe(true);
    expect(canTransitionTask("pending", "completed")).toBe(false);
    expect(canTransitionTask("blocked", "running")).toBe(false);
    expect(canTransitionTask("blocked", "pending")).toBe(true);
    expect(canTransitionTask("running", "completed")).toBe(true);
    expect(canTransitionTask("waiting", "completed")).toBe(false);
    expect(canTransitionTask("waiting", "blocked")).toBe(true);
  });

  it("lets a criterion leave pending exactly once", () => {
    expect(canTransitionCriterion("pending", "verified")).toBe(true);
    expect(canTransitionCriterion("verified", "failed")).toBe(false);
    expect(canTransitionCriterion("unavailable", "verified")).toBe(false);
  });

  it("does not stop a running task from waiting because a prerequisite was added later", () => {
    expect(needsSatisfiedPrerequisites("running", "waiting")).toBe(false);
    expect(needsSatisfiedPrerequisites("pending", "waiting")).toBe(true);
    expect(needsSatisfiedPrerequisites("waiting", "running")).toBe(true);
    expect(needsSatisfiedPrerequisites("running", "completed")).toBe(true);
    expect(needsSatisfiedPrerequisites("running", "cancelled")).toBe(false);
  });
});
