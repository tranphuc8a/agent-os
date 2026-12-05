import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  acceptanceEvidenceInputSchema,
  addDependencyInputSchema,
  createTaskInputSchema,
  listTasksQuerySchema,
  setTaskStatusInputSchema,
  TASK_ERROR_CODES,
  TASK_LIFECYCLES,
  updateTaskInputSchema,
} from "../../../src/shared/contracts/index.js";

const base = { projectId: randomUUID(), title: "Title", priority: "low" } as const;

describe("task contracts", () => {
  it("trims the title and keeps the design lifecycles (no awaiting approval / paused)", () => {
    expect(createTaskInputSchema.parse({ ...base, title: "  Hi  " }).title).toBe("Hi");
    expect([...TASK_LIFECYCLES]).toEqual(["pending", "blocked", "running", "waiting", "failed", "completed", "cancelled"]);
  });

  it("is strict everywhere", () => {
    expect(createTaskInputSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(createTaskInputSchema.safeParse({ ...base, lifecycle: "completed" }).success).toBe(false);
    expect(addDependencyInputSchema.safeParse({ predecessorTaskId: randomUUID(), successorTaskId: randomUUID(), x: 1 }).success).toBe(false);
    expect(setTaskStatusInputSchema.safeParse({ taskId: randomUUID(), status: "paused" }).success).toBe(false);
    expect(
      acceptanceEvidenceInputSchema.safeParse({
        taskId: randomUUID(),
        acceptanceCriterionId: randomUUID(),
        evidence: [{ source: "s", occurredAt: new Date().toISOString(), status: "pending" }],
        lifecycle: "verified",
      }).success,
    ).toBe(false);
    expect(listTasksQuerySchema.safeParse({ projectId: randomUUID(), other: "1" }).success).toBe(false);
  });

  it("enforces size limits", () => {
    expect(createTaskInputSchema.safeParse({ ...base, title: "x".repeat(200) }).success).toBe(true);
    expect(createTaskInputSchema.safeParse({ ...base, title: "x".repeat(201) }).success).toBe(false);
    expect(createTaskInputSchema.safeParse({ ...base, description: "x".repeat(10000) }).success).toBe(true);
    expect(createTaskInputSchema.safeParse({ ...base, description: "x".repeat(10001) }).success).toBe(false);
    const criteria = (n: number) => Array.from({ length: n }, () => ({ description: "d", required: true }));
    expect(createTaskInputSchema.safeParse({ ...base, acceptanceCriteria: criteria(50) }).success).toBe(true);
    expect(createTaskInputSchema.safeParse({ ...base, acceptanceCriteria: criteria(51) }).success).toBe(false);
    const ids = (n: number) => Array.from({ length: n }, () => randomUUID());
    expect(createTaskInputSchema.safeParse({ ...base, contributorAgentIds: ids(20) }).success).toBe(true);
    expect(createTaskInputSchema.safeParse({ ...base, reviewerAgentIds: ids(21) }).success).toBe(false);
  });

  it("requires an update field and keeps the owner out of the other roles", () => {
    const taskId = randomUUID();
    const expectedUpdatedAt = new Date().toISOString();
    expect(updateTaskInputSchema.safeParse({ taskId, expectedUpdatedAt }).success).toBe(false);
    expect(updateTaskInputSchema.safeParse({ taskId, expectedUpdatedAt, description: null }).success).toBe(true);
    const owner = randomUUID();
    expect(updateTaskInputSchema.safeParse({ taskId, expectedUpdatedAt, ownerAgentId: owner, reviewerAgentIds: [owner] }).success).toBe(false);
  });

  it("exposes the stable MOD-04 outcome codes of design §6", () => {
    for (const code of [
      "TASK_DEPENDENCY_CYCLE",
      "TASK_PREREQUISITE_FAILED",
      "TASK_PREREQUISITE_UNSATISFIED",
      "TASK_ACCEPTANCE_MISSING",
      "TASK_ACCEPTANCE_UNAVAILABLE",
      "TASK_TERMINAL_IMMUTABLE",
      "TASK_OWNER_INVALID",
      "TASK_PROJECT_INVALID",
    ]) {
      expect(Object.values(TASK_ERROR_CODES)).toContain(code);
    }
  });
});
