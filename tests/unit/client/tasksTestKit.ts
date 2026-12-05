import type {
  AcceptanceCriterion,
  Dependency,
  EvidenceRef,
  TaskDetail,
  TaskList,
  TaskStatusRecord,
  TaskView,
} from "../../../src/shared/contracts/index.js";

export const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
export const TASK_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const TASK_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const TASK_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
export const AGENT_OWNER = "d0000000-0000-4000-8000-000000000001";
export const AGENT_CONTRIBUTOR = "d0000000-0000-4000-8000-000000000002";
export const AGENT_REVIEWER = "d0000000-0000-4000-8000-000000000003";
export const AGENT_GONE = "d0000000-0000-4000-8000-0000000000ff";
export const CRITERION_ID = "e0000000-0000-4000-8000-000000000001";
export const STAMP = "2026-12-05T08:00:00.000Z";

export function makeTask(overrides: Partial<TaskView> = {}): TaskView {
  return {
    taskId: TASK_A,
    projectId: PROJECT_ID,
    title: "Viết báo cáo",
    priority: "medium",
    lifecycle: "pending",
    contributorAgentIds: [],
    reviewerAgentIds: [],
    sessionIds: [],
    runIds: [],
    createdAt: STAMP,
    updatedAt: STAMP,
    dispatchEligible: true,
    ...overrides,
  };
}

export function makeCriterion(overrides: Partial<AcceptanceCriterion> = {}): AcceptanceCriterion {
  return {
    acceptanceCriterionId: CRITERION_ID,
    taskId: TASK_A,
    description: "Có bản báo cáo PDF",
    required: true,
    lifecycle: "pending",
    evidence: [],
    ...overrides,
  };
}

export function makeDependency(overrides: Partial<Dependency> = {}): Dependency {
  return {
    dependencyId: "f0000000-0000-4000-8000-000000000001",
    projectId: PROJECT_ID,
    predecessorTaskId: TASK_B,
    successorTaskId: TASK_A,
    lifecycle: "unsatisfied",
    evidence: [],
    predecessorTitle: "Thu thập dữ liệu",
    predecessorLifecycle: "running",
    reason: "RAW SERVER ENGLISH REASON",
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

export function makeRecord(overrides: Partial<TaskStatusRecord> = {}): TaskStatusRecord {
  return {
    historyId: "90000000-0000-4000-8000-000000000001",
    taskId: TASK_A,
    from: null,
    to: "pending",
    occurredAt: STAMP,
    source: "user",
    eventId: "evt-1",
    ...overrides,
  };
}

export function makeDetail(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    task: makeTask(),
    acceptanceCriteria: [makeCriterion()],
    prerequisites: [],
    dependents: [],
    history: [makeRecord()],
    ...overrides,
  };
}

export function makeList(overrides: Partial<TaskList> = {}): TaskList {
  return { tasks: [makeTask()], acceptanceCriteria: [], dependencies: [], ...overrides };
}

export const claim = (overrides: Partial<EvidenceRef> = {}): EvidenceRef => ({
  source: "user.claimed",
  occurredAt: STAMP,
  status: "pending",
  ...overrides,
});
