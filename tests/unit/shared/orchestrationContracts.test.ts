import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  archiveWorkflowInputSchema,
  createWorkflowInputSchema,
  listRunsQuerySchema,
  listWorkflowsQuerySchema,
  planRequestSchema,
  RUN_CONCURRENCY_HARD_CEILING,
  RUN_MAX_RETRIES_CEILING,
  RUN_STATES,
  NODE_STATES,
  startRunInputSchema,
  updateWorkflowInputSchema,
  OPERATION_NAME_PATTERN,
  WORKFLOW_ARCHIVE,
  WORKFLOW_CREATE,
  WORKFLOW_RUN_START,
  WORKFLOW_UPDATE,
} from "../../../src/shared/contracts/index.js";

const node = { key: "build", title: "Build", taskId: randomUUID(), agentId: randomUUID(), agentRole: "owner", required: true } as const;
const content = { name: "Flow", goal: "Ship", nodes: [node], edges: [] };
const run = {
  workflowId: randomUUID(),
  version: 1,
  projectId: randomUUID(),
  goal: "Ship it",
  agentIds: [randomUUID()],
  concurrencyLimit: 2,
  retryPolicy: { maxRetriesPerNode: 1 },
};
const start = { ...run, planHash: "a".repeat(64), confirmed: true };

describe("orchestration contracts", () => {
  it("names operations that fit the allow-list pattern", () => {
    for (const name of [WORKFLOW_CREATE, WORKFLOW_UPDATE, WORKFLOW_ARCHIVE, WORKFLOW_RUN_START]) {
      expect(OPERATION_NAME_PATTERN.test(name), name).toBe(true);
    }
  });

  it("keeps the run and node states of docs/spec.md and contracts.md", () => {
    expect([...RUN_STATES]).toEqual(["queued", "planning", "running", "waiting", "awaiting_approval", "blocked", "paused", "completed", "failed", "cancelled"]);
    expect([...NODE_STATES]).toContain("pending");
  });

  it("is strict: the browser cannot send ids, state, timestamps or evidence the server owns", () => {
    for (const extra of [
      { runId: randomUUID() },
      { snapshotId: randomUUID() },
      { confirmedAt: new Date().toISOString() },
      { status: "running" },
      { state: "running" },
      { createdAt: new Date().toISOString() },
      { evidence: [] },
      { source: "user" },
    ]) {
      expect(startRunInputSchema.safeParse({ ...start, ...extra }).success, JSON.stringify(extra)).toBe(false);
      expect(planRequestSchema.safeParse({ ...run, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
    expect(createWorkflowInputSchema.safeParse({ projectId: randomUUID(), ...content, lifecycle: "archived" }).success).toBe(false);
    expect(createWorkflowInputSchema.safeParse({ projectId: randomUUID(), ...content, workflowId: randomUUID() }).success).toBe(false);
    expect(updateWorkflowInputSchema.safeParse({ workflowId: randomUUID(), expectedVersion: 1, ...content, version: 5 }).success).toBe(false);
    expect(archiveWorkflowInputSchema.safeParse({ workflowId: randomUUID(), archived: true }).success).toBe(false);
    expect(createWorkflowInputSchema.safeParse({ projectId: randomUUID(), ...content, nodes: [{ ...node, state: "completed" }] }).success).toBe(false);
  });

  it("has no default for the policy or the confirmation: every one is required", () => {
    expect(startRunInputSchema.safeParse(start).success).toBe(true);
    for (const missing of ["concurrencyLimit", "retryPolicy", "confirmed", "planHash", "goal", "agentIds", "version"] as const) {
      const { [missing]: _removed, ...rest } = start;
      void _removed;
      expect(startRunInputSchema.safeParse(rest).success, missing).toBe(false);
    }
    expect(startRunInputSchema.safeParse({ ...start, retryPolicy: {} }).success).toBe(false);
    expect(startRunInputSchema.safeParse({ ...start, retryPolicy: { maxRetriesPerNode: 0 } }).success).toBe(true);
    expect(startRunInputSchema.safeParse({ ...start, confirmed: "true" }).success).toBe(false);
    expect(startRunInputSchema.safeParse({ ...start, confirmed: undefined }).success).toBe(false);
  });

  it("bounds the concurrency by a named hard ceiling and rejects non-integers", () => {
    expect(RUN_CONCURRENCY_HARD_CEILING).toBe(16);
    expect(planRequestSchema.safeParse({ ...run, concurrencyLimit: RUN_CONCURRENCY_HARD_CEILING }).success).toBe(true);
    for (const bad of [0, -1, 1.5, RUN_CONCURRENCY_HARD_CEILING + 1, 1e9, Number.NaN, "2", null]) {
      expect(planRequestSchema.safeParse({ ...run, concurrencyLimit: bad }).success, String(bad)).toBe(false);
    }
    for (const bad of [-1, 0.5, RUN_MAX_RETRIES_CEILING + 1, "1"]) {
      expect(planRequestSchema.safeParse({ ...run, retryPolicy: { maxRetriesPerNode: bad } }).success, String(bad)).toBe(false);
    }
  });

  it("accepts an optional time limit inside its bounds and rejects the rest", () => {
    expect(planRequestSchema.safeParse({ ...run, timeLimitMs: 60_000 }).success).toBe(true);
    for (const bad of [0, 59_999, 1.5, 8 * 24 * 60 * 60 * 1000, "60000"]) {
      expect(planRequestSchema.safeParse({ ...run, timeLimitMs: bad }).success, String(bad)).toBe(false);
    }
  });

  it("requires a well-formed planHash, unique agents and a non-empty trimmed goal", () => {
    for (const bad of ["", "A".repeat(64), "a".repeat(63), "g".repeat(64)]) {
      expect(startRunInputSchema.safeParse({ ...start, planHash: bad }).success, bad).toBe(false);
    }
    const agent = randomUUID();
    expect(planRequestSchema.safeParse({ ...run, agentIds: [agent, agent] }).success).toBe(false);
    expect(planRequestSchema.safeParse({ ...run, agentIds: [] }).success).toBe(false);
    expect(planRequestSchema.safeParse({ ...run, goal: "   " }).success).toBe(false);
    expect(planRequestSchema.parse({ ...run, goal: "  Ship  " }).goal).toBe("Ship");
  });

  it("limits a definition: key pattern, node and edge counts, control characters", () => {
    const create = (patch: Record<string, unknown>) => createWorkflowInputSchema.safeParse({ projectId: randomUUID(), ...content, ...patch });
    expect(create({}).success).toBe(true);
    expect(create({ nodes: [] }).success).toBe(false);
    expect(create({ nodes: [{ ...node, key: "Bad Key" }] }).success).toBe(false);
    expect(create({ nodes: [{ ...node, key: "1x" }] }).success).toBe(false);
    expect(create({ nodes: [{ ...node, agentRole: "boss" }] }).success).toBe(false);
    expect(create({ name: "bad\u0000name" }).success).toBe(false);
    expect(create({ goal: "x".repeat(2001) }).success).toBe(false);
    expect(create({ nodes: Array.from({ length: 101 }, (_v, i) => ({ ...node, key: `n${i}`, taskId: randomUUID() })) }).success).toBe(false);
    expect(create({ edges: Array.from({ length: 501 }, () => ({ from: "build", to: "build" })) }).success).toBe(false);
    expect(create({ nodes: [{ ...node, required: undefined }] }).success).toBe(false);
  });

  it("parses list queries with a limit of at most 200 and a numeric cursor", () => {
    expect(listWorkflowsQuerySchema.parse({ limit: "200" }).limit).toBe(200);
    expect(listRunsQuerySchema.parse({ limit: "5", cursor: "12", status: "queued" })).toEqual({ limit: 5, cursor: "12", status: "queued" });
    for (const bad of [{ limit: "201" }, { limit: "0" }, { limit: "-1" }, { limit: "abc" }, { cursor: "x" }, { status: "done" }, { extra: "1" }]) {
      expect(listRunsQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
