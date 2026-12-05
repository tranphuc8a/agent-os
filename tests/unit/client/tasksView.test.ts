import { describe, expect, it } from "vitest";
import {
  TASK_LIFECYCLES,
  TASK_TERMINAL_LIFECYCLES,
  type TaskLifecycle,
} from "../../../src/shared/contracts/index.js";
import {
  agentOptions,
  browserTargets,
  buildCreateInput,
  buildEvidenceInput,
  buildStatusInput,
  buildUpdateInput,
  criteriaCount,
  criteriaText,
  cycleText,
  dependencyForest,
  dependencyReason,
  dependencySummary,
  describeCriterion,
  describeDependencyLifecycle,
  describeEvidence,
  describeTaskLifecycle,
  EMPTY_FORM,
  findCyclePath,
  firstErrorKey,
  formFromTask,
  isDirty,
  latestAgentEventSeq,
  latestProjectEventSeq,
  latestTaskEventSeq,
  needsConfirmation,
  projectChoices,
  resolveAgent,
  agentIndex,
  roleGroups,
  titleLookup,
  USER_CLAIM_LABEL,
} from "../../../src/client/features/tasks/tasksView.js";
import { makeAgent } from "./agentsTestKit.js";
import {
  AGENT_CONTRIBUTOR,
  AGENT_GONE,
  AGENT_OWNER,
  AGENT_REVIEWER,
  claim,
  CRITERION_ID,
  makeCriterion,
  makeDependency,
  makeTask,
  PROJECT_ID,
  STAMP,
  TASK_A,
  TASK_B,
  TASK_C,
} from "./tasksTestKit.js";

describe("status labels", () => {
  it("gives every lifecycle a Vietnamese text label and a distinct icon shape", () => {
    const views = TASK_LIFECYCLES.map(describeTaskLifecycle);
    for (const view of views) {
      expect(view.label.length).toBeGreaterThan(2);
      expect(view.label).toMatch(/[ạăâđêôơưáàảãéèíìóòúùýỳ]|^[A-Za-zÀ-ỹ ]+$/);
    }
    expect(new Set(views.map((view) => view.icon)).size).toBe(TASK_LIFECYCLES.length);
    expect(new Set(views.map((view) => view.label)).size).toBe(TASK_LIFECYCLES.length);
    expect(describeTaskLifecycle("blocked").label).toBe("Bị chặn");
    expect(describeDependencyLifecycle("failed").label).toContain("thất bại");
    expect(describeCriterion("pending").label).toBe("Chưa xác minh");
  });
});

describe("browser transitions", () => {
  it("never offers failed or blocked, and nothing from a terminal task", () => {
    for (const from of TASK_LIFECYCLES) {
      const targets = browserTargets(from);
      expect(targets).not.toContain("failed");
      expect(targets).not.toContain("blocked");
      expect(targets).not.toContain(from);
      if (TASK_TERMINAL_LIFECYCLES.includes(from)) expect(targets).toEqual([]);
    }
    expect(browserTargets("pending")).toEqual(["running", "waiting", "cancelled"]);
    expect(browserTargets("running")).toContain("completed");
    expect(browserTargets("waiting")).not.toContain("completed");
  });

  it("asks confirmation only for terminal targets", () => {
    const confirmed = TASK_LIFECYCLES.filter(needsConfirmation);
    expect(confirmed.sort()).toEqual(["cancelled", "completed", "failed"]);
  });

  it("builds a status payload with the optimistic stamp and an optional trimmed reason", () => {
    const task = makeTask({ lifecycle: "running" });
    expect(buildStatusInput(task, "waiting", "  chờ duyệt  ")).toEqual({
      ok: true,
      value: { taskId: TASK_A, status: "waiting", expectedUpdatedAt: STAMP, reason: "chờ duyệt" },
    });
    expect(buildStatusInput(task, "waiting", "")).toEqual({
      ok: true,
      value: { taskId: TASK_A, status: "waiting", expectedUpdatedAt: STAMP },
    });
  });

  it("refuses reserved, terminal and over-long requests before any call", () => {
    expect(buildStatusInput(makeTask({ lifecycle: "running" }), "failed", "")).toMatchObject({ ok: false });
    expect(buildStatusInput(makeTask({ lifecycle: "pending" }), "blocked", "")).toMatchObject({ ok: false });
    expect(buildStatusInput(makeTask({ lifecycle: "completed" }), "running", "")).toMatchObject({ ok: false });
    expect(buildStatusInput(makeTask({ lifecycle: "running" }), "waiting", "x".repeat(501))).toMatchObject({ ok: false });
    expect(buildStatusInput(makeTask({ lifecycle: "running" }), "waiting", "bad\u0007char")).toMatchObject({ ok: false });
  });
});

describe("roles", () => {
  const agents = agentIndex([
    makeAgent({ agentId: AGENT_OWNER, name: "Chủ" }),
    makeAgent({ agentId: AGENT_CONTRIBUTOR, name: "Cộng tác", lifecycle: "deleted" }),
  ]);

  it("keeps owner, contributors and reviewers in three separate groups", () => {
    const groups = roleGroups(
      makeTask({ ownerAgentId: AGENT_OWNER, contributorAgentIds: [AGENT_CONTRIBUTOR], reviewerAgentIds: [AGENT_GONE] }),
      agents,
    );
    expect(groups.map((group) => group.role)).toEqual(["owner", "contributor", "reviewer"]);
    expect(groups[0]?.agents.map((agent) => agent.label)).toEqual(["Chủ"]);
    expect(groups[1]?.agents.map((agent) => agent.label)).toEqual(["Cộng tác (đã xóa)"]);
    expect(groups[2]?.agents[0]).toMatchObject({ known: false });
    expect(groups[2]?.agents[0]?.label).toContain(AGENT_GONE);
  });

  it("falls back to the id for an agent that no longer exists", () => {
    expect(resolveAgent(AGENT_GONE, agents)).toEqual({
      id: AGENT_GONE,
      label: expect.stringContaining(AGENT_GONE) as string,
      known: false,
    });
  });

  it("does not let a deleted agent be newly picked but keeps an assigned one", () => {
    const list = [makeAgent({ agentId: AGENT_OWNER, name: "A" }), makeAgent({ agentId: AGENT_REVIEWER, name: "B", lifecycle: "deleted" })];
    expect(agentOptions(list, []).find((option) => option.agentId === AGENT_REVIEWER)?.disabled).toBe(true);
    expect(agentOptions(list, [AGENT_REVIEWER]).find((option) => option.agentId === AGENT_REVIEWER)?.disabled).toBe(false);
    expect(agentOptions(list, [AGENT_GONE])[0]?.agentId).toBe(AGENT_GONE);
  });
});

describe("criteria and dependencies", () => {
  it("counts verified criteria of one task", () => {
    const criteria = [
      makeCriterion({ lifecycle: "verified" }),
      makeCriterion({ acceptanceCriterionId: "e0000000-0000-4000-8000-000000000002" }),
      makeCriterion({ acceptanceCriterionId: "e0000000-0000-4000-8000-000000000003", taskId: TASK_B, lifecycle: "verified" }),
    ];
    const count = criteriaCount(criteria, TASK_A);
    expect(count).toEqual({ verified: 1, total: 2, requiredPending: 1 });
    expect(criteriaText(count)).toBe("1/2 tiêu chí đã xác minh");
    expect(criteriaText({ verified: 0, total: 0, requiredPending: 0 })).toBe("Chưa có tiêu chí");
  });

  it("writes the dependency reason in Vietnamese from structured fields, ignoring server text", () => {
    for (const lifecycle of ["unsatisfied", "satisfied", "failed", "blocked"] as const) {
      const text = dependencyReason(makeDependency({ lifecycle }));
      expect(text).toContain("«Thu thập dữ liệu»");
      expect(text).not.toContain("RAW SERVER");
    }
    expect(dependencyReason(makeDependency({ lifecycle: "unsatisfied" }))).toContain("đang chạy");
  });

  it("summarises prerequisites of a task", () => {
    const summary = dependencySummary(TASK_A, [
      makeDependency({ lifecycle: "satisfied" }),
      makeDependency({ dependencyId: "f0000000-0000-4000-8000-000000000002", predecessorTaskId: TASK_C, lifecycle: "failed" }),
      makeDependency({ dependencyId: "f0000000-0000-4000-8000-000000000003", successorTaskId: TASK_B, predecessorTaskId: TASK_C }),
    ]);
    expect(summary.total).toBe(2);
    expect(summary.satisfied).toBe(1);
    expect(summary.open).toHaveLength(1);
  });
});

describe("evidence labels", () => {
  it("never presents a browser claim as verified, whatever status it carries", () => {
    for (const status of ["pending", "verified", "unknown"] as const) {
      const view = describeEvidence(claim({ status }));
      expect(view.label).toBe(USER_CLAIM_LABEL);
      expect(view.label).toContain("chưa xác minh");
      expect(view.tone).toBe("todo");
    }
  });

  it("shows owner evidence by its own status", () => {
    expect(describeEvidence({ source: "run.verifier", occurredAt: STAMP, status: "verified" }).label).toBe("Đã xác minh");
    expect(describeEvidence({ source: "run.verifier", occurredAt: STAMP, status: "pending" }).label).toBe("Đang chờ xác minh");
    expect(describeEvidence({ source: "x", occurredAt: STAMP, status: "unknown" }).label).toBe("Chưa rõ");
  });

  it("builds evidence input as a pending user claim", () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    expect(buildEvidenceInput(TASK_A, CRITERION_ID, "  ref-1 ", now)).toEqual({
      ok: true,
      value: {
        taskId: TASK_A,
        acceptanceCriterionId: CRITERION_ID,
        evidence: [{ source: "user.claimed", occurredAt: "2026-12-05T10:00:00.000Z", status: "pending", eventId: "ref-1" }],
      },
    });
    const bare = buildEvidenceInput(TASK_A, CRITERION_ID, "", now);
    expect(bare.ok && bare.value.evidence[0]).not.toHaveProperty("eventId");
    expect(buildEvidenceInput(TASK_A, CRITERION_ID, "x".repeat(201), now)).toMatchObject({ ok: false });
  });
});

describe("cycle path", () => {
  const edge = (predecessorTaskId: string, successorTaskId: string) => ({ predecessorTaskId, successorTaskId });

  it("finds A -> B -> A when B already waits for A", () => {
    // existing: A must finish before B. New dependency: B must finish before A.
    expect(findCyclePath([edge(TASK_A, TASK_B)], TASK_B, TASK_A)).toEqual([TASK_B, TASK_A, TASK_B]);
  });

  it("finds a longer cycle along the dependency direction", () => {
    // A -> B -> C exist; new C -> A closes A -> B -> C -> A.
    const path = findCyclePath([edge(TASK_A, TASK_B), edge(TASK_B, TASK_C)], TASK_C, TASK_A);
    expect(path).toEqual([TASK_C, TASK_A, TASK_B, TASK_C]);
  });

  it("returns null when there is no cycle and a self loop for the same task", () => {
    expect(findCyclePath([edge(TASK_A, TASK_B)], TASK_A, TASK_C)).toBeNull();
    expect(findCyclePath([edge(TASK_A, TASK_B)], TASK_A, TASK_B)).toBeNull();
    expect(findCyclePath([], TASK_A, TASK_A)).toEqual([TASK_A, TASK_A]);
  });

  it("renders the path with task titles", () => {
    const titleOf = titleLookup([makeTask({ taskId: TASK_A, title: "A" }), makeTask({ taskId: TASK_B, title: "B" })]);
    expect(cycleText([TASK_B, TASK_A, TASK_B], titleOf)).toBe("«B» → «A» → «B»");
    expect(titleOf(TASK_C)).toContain("task ");
  });
});

describe("dependency forest", () => {
  const tasks = [TASK_A, TASK_B, TASK_C].map((taskId) => ({ taskId }));
  const dep = (id: string, predecessorTaskId: string, successorTaskId: string) =>
    makeDependency({ dependencyId: `f0000000-0000-4000-8000-00000000000${id}`, predecessorTaskId, successorTaskId });

  it("nests followers under their prerequisite and expands a shared task once", () => {
    const forest = dependencyForest(tasks, [dep("1", TASK_A, TASK_B), dep("2", TASK_A, TASK_C), dep("3", TASK_B, TASK_C)]);
    expect(forest).toHaveLength(1);
    const root = forest[0];
    expect(root?.taskId).toBe(TASK_A);
    expect(root?.children.map((child) => child.taskId)).toEqual([TASK_B, TASK_C]);
    const expandedC = [root?.children[1], root?.children[0]?.children[0]].filter((node) => node?.repeated === false);
    expect(expandedC).toHaveLength(1);
  });

  it("is empty when nothing depends on anything and ignores edges to unknown tasks", () => {
    expect(dependencyForest(tasks, [])).toEqual([]);
    expect(dependencyForest(tasks, [dep("1", "zzz", TASK_B)])).toEqual([]);
  });
});

describe("create payload", () => {
  const values = { ...EMPTY_FORM, title: "  Tạo trang  " };

  it("trims and omits empty optional fields", () => {
    const built = buildCreateInput(PROJECT_ID, values);
    expect(built).toEqual({ ok: true, value: { projectId: PROJECT_ID, title: "Tạo trang", priority: "medium" } });
  });

  it("carries roles and criteria with their required flag", () => {
    const built = buildCreateInput(PROJECT_ID, {
      ...values,
      description: "mô tả",
      priority: "high",
      ownerAgentId: AGENT_OWNER,
      contributorAgentIds: [AGENT_CONTRIBUTOR],
      reviewerAgentIds: [AGENT_REVIEWER],
      criteria: [
        { key: 0, description: "Có test", required: true },
        { key: 1, description: "Có tài liệu", required: false },
      ],
    });
    expect(built).toEqual({
      ok: true,
      value: {
        projectId: PROJECT_ID,
        title: "Tạo trang",
        description: "mô tả",
        priority: "high",
        ownerAgentId: AGENT_OWNER,
        contributorAgentIds: [AGENT_CONTRIBUTOR],
        reviewerAgentIds: [AGENT_REVIEWER],
        acceptanceCriteria: [
          { description: "Có test", required: true },
          { description: "Có tài liệu", required: false },
        ],
      },
    });
  });

  it("reports errors per field and per criterion row, and finds the first one", () => {
    const built = buildCreateInput(PROJECT_ID, {
      ...EMPTY_FORM,
      title: "   ",
      ownerAgentId: AGENT_OWNER,
      reviewerAgentIds: [AGENT_OWNER],
      criteria: [
        { key: 0, description: "ok", required: true },
        { key: 1, description: "  ", required: true },
      ],
    });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.errors["title"]).toBe("Không được để trống.");
    expect(built.errors["criterion-1"]).toBe("Không được để trống.");
    expect(built.errors["criterion-0"]).toBeUndefined();
    expect(firstErrorKey(built.errors, 2)).toBe("title");
    expect(firstErrorKey({ "criterion-1": "x" }, 2)).toBe("criterion-1");
    expect(firstErrorKey({}, 2)).toBeUndefined();
  });

  it("rejects the owner listed as contributor or reviewer on the owner field", () => {
    const built = buildCreateInput(PROJECT_ID, {
      ...values,
      ownerAgentId: AGENT_OWNER,
      contributorAgentIds: [AGENT_OWNER],
    });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.errors["ownerAgentId"]).toContain("Owner");
  });

  it("limits title length with the contract maximum", () => {
    const built = buildCreateInput(PROJECT_ID, { ...EMPTY_FORM, title: "x".repeat(201) });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.errors["title"]).toBe("Tối đa 200 ký tự.");
  });
});

describe("update payload", () => {
  const task = makeTask({ description: "cũ", ownerAgentId: AGENT_OWNER, contributorAgentIds: [AGENT_CONTRIBUTOR] });

  it("sends only the changed fields plus the stamp", () => {
    const values = { ...formFromTask(task), title: "Tiêu đề mới" };
    expect(buildUpdateInput(task, values)).toEqual({
      ok: true,
      value: { taskId: TASK_A, expectedUpdatedAt: STAMP, title: "Tiêu đề mới" },
    });
  });

  it("clears optional fields with null and compares role lists as sets", () => {
    const values = {
      ...formFromTask(task),
      description: "",
      ownerAgentId: "",
      contributorAgentIds: [],
      reviewerAgentIds: [AGENT_REVIEWER],
    };
    expect(buildUpdateInput(task, values)).toEqual({
      ok: true,
      value: {
        taskId: TASK_A,
        expectedUpdatedAt: STAMP,
        description: null,
        ownerAgentId: null,
        contributorAgentIds: [],
        reviewerAgentIds: [AGENT_REVIEWER],
      },
    });
  });

  it("reports unchanged instead of sending an empty update", () => {
    expect(buildUpdateInput(task, formFromTask(task))).toEqual({ ok: false, errors: {}, unchanged: true });
    expect(isDirty(task, formFromTask(task))).toBe(false);
    expect(isDirty(task, { ...formFromTask(task), priority: "high" })).toBe(true);
  });

  it("uses the stamp the user saw, not a fresher one", () => {
    const built = buildUpdateInput(task, { ...formFromTask(task), priority: "low" }, "2026-12-05T07:00:00.000Z");
    expect(built.ok && built.value.expectedUpdatedAt).toBe("2026-12-05T07:00:00.000Z");
  });

  it("maps a field error of the update schema", () => {
    const built = buildUpdateInput(task, { ...formFromTask(task), title: "" });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.errors["title"]).toBe("Không được để trống.");
  });
});

describe("events and projects", () => {
  const events = [
    { eventType: "TaskCreated", source: "task-management", seq: 4, payload: { projectId: PROJECT_ID } },
    { eventType: "TaskStatusChanged", source: "task-management", seq: 7, payload: { projectId: "other" } },
    { eventType: "AcceptanceEvidenceAdded", source: "task-management", seq: 9, payload: {} },
    { eventType: "TaskCreated", source: "someone-else", seq: 20, payload: { projectId: PROJECT_ID } },
    { eventType: "AgentUpdated", source: "agent-registry", seq: 11 },
    { eventType: "ProjectUpdated", source: "project-management", seq: 13 },
  ];

  it("tracks task events of the chosen project (and events that name no project)", () => {
    expect(latestTaskEventSeq(events, PROJECT_ID)).toBe(9);
    expect(latestTaskEventSeq(events.slice(0, 2), PROJECT_ID)).toBe(4);
    expect(latestTaskEventSeq(events)).toBe(9);
    expect(latestTaskEventSeq([], PROJECT_ID)).toBe(0);
  });

  it("tracks agent and project events for the lookups", () => {
    expect(latestAgentEventSeq(events)).toBe(11);
    expect(latestProjectEventSeq(events)).toBe(13);
  });

  it("marks archived projects", () => {
    const choices = projectChoices([
      { projectId: "1", name: "A", lifecycle: "active" },
      { projectId: "2", name: "B", lifecycle: "archived" },
    ]);
    expect(choices.map((choice) => choice.archived)).toEqual([false, true]);
    expect(choices[1]?.label).toContain("đã lưu trữ");
  });
});

describe("all lifecycles stay covered", () => {
  it("has a browser target list for every lifecycle", () => {
    const lifecycles: TaskLifecycle[] = [...TASK_LIFECYCLES];
    expect(lifecycles.map((lifecycle) => browserTargets(lifecycle).length)).toHaveLength(7);
  });
});
