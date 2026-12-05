import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";

/** Named, allow-listed operations of MOD-04 (keys of POST /api/commands/:operation). */
export const TASK_CREATE = "task.create";
export const TASK_UPDATE = "task.update";
export const TASK_SET_STATUS = "task.setStatus";
export const TASK_ADD_DEPENDENCY = "task.addDependency";
export const TASK_ADD_ACCEPTANCE_EVIDENCE = "task.addAcceptanceEvidence";

/** `task.list` is a read: `GET /api/tasks?projectId=&lifecycle=&q=&limit=`; detail: `GET /api/tasks/:taskId?projectId=`. */
export const TASKS_PATH = "/api/tasks";

export const TASK_TITLE_MAX_LENGTH = 200;
export const TASK_DESCRIPTION_MAX_LENGTH = 10000;
export const CRITERION_DESCRIPTION_MAX_LENGTH = 1000;
export const TASK_MAX_CRITERIA = 50;
export const TASK_MAX_ROLE_AGENTS = 20;
export const TASK_REASON_MAX_LENGTH = 500;
export const TASK_EVIDENCE_MAX_PER_CALL = 20;
export const TASK_EVIDENCE_MAX_PER_CRITERION = 200;
export const TASK_SEARCH_MAX_LENGTH = 200;
export const TASK_LIST_DEFAULT_LIMIT = 500;
export const TASK_LIST_MAX_LIMIT = 1000;

/** Owner `source` of MOD-04 domain events. */
export const TASK_EVENT_SOURCE = "task-management";
/**
 * `source` of every EvidenceRef that arrived from the browser. The browser is never an owner of
 * acceptance evidence, so such evidence is stored `pending` and cannot verify a criterion.
 */
export const BROWSER_EVIDENCE_SOURCE = "user.claimed";

export const TASK_EVENT_TYPES = {
  created: "TaskCreated",
  updated: "TaskUpdated",
  statusChanged: "TaskStatusChanged",
  dependencyAdded: "TaskDependencyAdded",
  evidenceAdded: "AcceptanceEvidenceAdded",
  criterionVerified: "AcceptanceCriterionVerified",
  criterionChanged: "AcceptanceCriterionChanged",
} as const;

/** Stable outcome codes (design MOD-04 §6) plus the lookup/concurrency/validation codes of the module. */
export const TASK_ERROR_CODES = {
  dependencyCycle: "TASK_DEPENDENCY_CYCLE",
  prerequisiteFailed: "TASK_PREREQUISITE_FAILED",
  prerequisiteUnsatisfied: "TASK_PREREQUISITE_UNSATISFIED",
  acceptanceMissing: "TASK_ACCEPTANCE_MISSING",
  acceptanceUnavailable: "TASK_ACCEPTANCE_UNAVAILABLE",
  terminalImmutable: "TASK_TERMINAL_IMMUTABLE",
  ownerInvalid: "TASK_OWNER_INVALID",
  projectInvalid: "TASK_PROJECT_INVALID",
  notFound: "TASK_NOT_FOUND",
  updateConflict: "TASK_UPDATE_CONFLICT",
  invalidTransition: "TASK_INVALID_TRANSITION",
  rolesInvalid: "TASK_ROLES_INVALID",
  dependencySelf: "TASK_DEPENDENCY_SELF",
  dependencyCrossProject: "TASK_DEPENDENCY_CROSS_PROJECT",
  dependencyExists: "TASK_DEPENDENCY_EXISTS",
  criterionNotFound: "TASK_CRITERION_NOT_FOUND",
  criterionFinal: "TASK_CRITERION_FINAL",
  evidenceLimit: "TASK_EVIDENCE_LIMIT",
  evidenceNotOwnerVerified: "TASK_EVIDENCE_NOT_OWNER_VERIFIED",
} as const;

export type TaskErrorCode = (typeof TASK_ERROR_CODES)[keyof typeof TASK_ERROR_CODES];

/**
 * Design MOD-04 §3 / contracts.md. `docs/modules/04-task-management.md` §6 also lists
 * `awaiting approval` and `paused`; the approved design and the shared transition map do not have
 * them (they belong to Run/Node), so they are intentionally not task states here.
 */
export const TASK_LIFECYCLES = [
  "pending",
  "blocked",
  "running",
  "waiting",
  "failed",
  "completed",
  "cancelled",
] as const;
export const taskLifecycleSchema = z.enum(TASK_LIFECYCLES);
export type TaskLifecycle = z.infer<typeof taskLifecycleSchema>;

export const TASK_TERMINAL_LIFECYCLES: readonly TaskLifecycle[] = ["failed", "completed", "cancelled"];

export const taskPrioritySchema = z.enum(["low", "medium", "high"]);
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

export const dependencyLifecycleSchema = z.enum(["unsatisfied", "satisfied", "failed", "blocked"]);
export type DependencyLifecycle = z.infer<typeof dependencyLifecycleSchema>;

export const criterionLifecycleSchema = z.enum(["pending", "verified", "failed", "unavailable"]);
export type CriterionLifecycle = z.infer<typeof criterionLifecycleSchema>;

/** Who caused a status transition (TK-007). Only `user` can come from the browser. */
export const TASK_STATUS_SOURCES = ["user", "dependency", "execution", "recovery"] as const;
export const taskStatusSourceSchema = z.enum(TASK_STATUS_SOURCES);
export type TaskStatusSource = z.infer<typeof taskStatusSourceSchema>;

function hasForbiddenControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) return true;
  }
  return false;
}

const noControls = (value: string) => !hasForbiddenControl(value);

export const taskIdSchema = z.uuid();

export const taskTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(TASK_TITLE_MAX_LENGTH)
  .refine((value) => !/[\p{Cc}]/u.test(value), { message: "title contains control characters" });

export const taskDescriptionSchema = z
  .string()
  .max(TASK_DESCRIPTION_MAX_LENGTH)
  .refine(noControls, { message: "description contains control characters" });

export const criterionDescriptionSchema = z
  .string()
  .trim()
  .min(1)
  .max(CRITERION_DESCRIPTION_MAX_LENGTH)
  .refine(noControls, { message: "description contains control characters" });

export const taskReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(TASK_REASON_MAX_LENGTH)
  .refine(noControls, { message: "reason contains control characters" });

const roleAgentListSchema = z
  .array(z.uuid())
  .max(TASK_MAX_ROLE_AGENTS)
  .refine((ids) => new Set(ids).size === ids.length, { message: "duplicate agent in role list" });

export const taskSchema = z.object({
  taskId: taskIdSchema,
  projectId: z.uuid(),
  title: z.string(),
  description: z.string().optional(),
  priority: taskPrioritySchema,
  lifecycle: taskLifecycleSchema,
  ownerAgentId: z.uuid().optional(),
  contributorAgentIds: z.array(z.uuid()),
  reviewerAgentIds: z.array(z.uuid()),
  sessionIds: z.array(z.string()),
  runIds: z.array(z.string()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Task = z.infer<typeof taskSchema>;

/** A task as read: adds the computed dispatch gate (never stored). */
export const taskViewSchema = taskSchema.extend({
  /** True only when the task is `pending` and every prerequisite is `satisfied`. */
  dispatchEligible: z.boolean(),
});
export type TaskView = z.infer<typeof taskViewSchema>;

export const dependencySchema = z.object({
  dependencyId: z.uuid(),
  projectId: z.uuid(),
  predecessorTaskId: taskIdSchema,
  successorTaskId: taskIdSchema,
  /** Evaluated from the predecessor's committed state on every read; never stored. */
  lifecycle: dependencyLifecycleSchema,
  evidence: z.array(evidenceRefSchema),
  predecessorTitle: z.string(),
  predecessorLifecycle: taskLifecycleSchema,
  /** Why the dependency is not satisfied (absent when satisfied). Names the prerequisite and its state. */
  reason: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Dependency = z.infer<typeof dependencySchema>;

export const acceptanceCriterionSchema = z.object({
  acceptanceCriterionId: z.uuid(),
  taskId: taskIdSchema,
  description: z.string(),
  required: z.boolean(),
  lifecycle: criterionLifecycleSchema,
  evidence: z.array(evidenceRefSchema),
  verifiedAt: z.iso.datetime().optional(),
});
export type AcceptanceCriterion = z.infer<typeof acceptanceCriterionSchema>;

export const taskStatusRecordSchema = z.object({
  historyId: z.uuid(),
  taskId: taskIdSchema,
  from: taskLifecycleSchema.nullable(),
  to: taskLifecycleSchema,
  occurredAt: z.iso.datetime(),
  source: taskStatusSourceSchema,
  eventId: z.string().min(1),
  reason: z.string().optional(),
  agentId: z.string().optional(),
  runId: z.string().optional(),
  sessionId: z.string().optional(),
  /** The prerequisite whose change caused a `dependency`-sourced transition. */
  relatedTaskId: taskIdSchema.optional(),
});
export type TaskStatusRecord = z.infer<typeof taskStatusRecordSchema>;

export const createCriterionInputSchema = z.strictObject({
  description: criterionDescriptionSchema,
  required: z.boolean(),
});
export type CreateCriterionInput = z.infer<typeof createCriterionInputSchema>;

function rolesAreExclusive(input: {
  ownerAgentId?: string | null | undefined;
  contributorAgentIds?: string[] | undefined;
  reviewerAgentIds?: string[] | undefined;
}): boolean {
  if (input.ownerAgentId === undefined || input.ownerAgentId === null) return true;
  return (
    !(input.contributorAgentIds ?? []).includes(input.ownerAgentId) &&
    !(input.reviewerAgentIds ?? []).includes(input.ownerAgentId)
  );
}

const OWNER_EXCLUSIVE = { message: "the owner must not be listed as contributor or reviewer" };

export const createTaskInputSchema = z
  .strictObject({
    projectId: z.uuid(),
    title: taskTitleSchema,
    description: taskDescriptionSchema.optional(),
    priority: taskPrioritySchema,
    ownerAgentId: z.uuid().optional(),
    contributorAgentIds: roleAgentListSchema.optional(),
    reviewerAgentIds: roleAgentListSchema.optional(),
    acceptanceCriteria: z.array(createCriterionInputSchema).max(TASK_MAX_CRITERIA).optional(),
  })
  .refine(rolesAreExclusive, OWNER_EXCLUSIVE);
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;

const updateTaskFieldsSchema = z.strictObject({
  taskId: taskIdSchema,
  /** Optimistic concurrency: must equal the stored `updatedAt`, else TASK_UPDATE_CONFLICT. */
  expectedUpdatedAt: z.iso.datetime(),
  title: taskTitleSchema.optional(),
  /** `null` clears the description. */
  description: taskDescriptionSchema.nullable().optional(),
  priority: taskPrioritySchema.optional(),
  /** `null` clears the owner. */
  ownerAgentId: z.uuid().nullable().optional(),
  contributorAgentIds: roleAgentListSchema.optional(),
  reviewerAgentIds: roleAgentListSchema.optional(),
});

export const TASK_UPDATE_REQUIRES_A_FIELD =
  "at least one of title, description, priority, ownerAgentId, contributorAgentIds, reviewerAgentIds is required";

function hasUpdateField(input: Omit<z.infer<typeof updateTaskFieldsSchema>, "taskId" | "expectedUpdatedAt">): boolean {
  return (
    input.title !== undefined ||
    input.description !== undefined ||
    input.priority !== undefined ||
    input.ownerAgentId !== undefined ||
    input.contributorAgentIds !== undefined ||
    input.reviewerAgentIds !== undefined
  );
}

/** Lifecycle never changes through `task.update`; use `task.setStatus`. */
export const updateTaskInputSchema = updateTaskFieldsSchema
  .refine(hasUpdateField, { message: TASK_UPDATE_REQUIRES_A_FIELD })
  .refine(rolesAreExclusive, OWNER_EXCLUSIVE);
export type UpdateTaskInput = z.infer<typeof updateTaskInputSchema>;

export const setTaskStatusInputSchema = z.strictObject({
  taskId: taskIdSchema,
  status: taskLifecycleSchema,
  expectedUpdatedAt: z.iso.datetime().optional(),
  reason: taskReasonSchema.optional(),
});
export type SetTaskStatusInput = z.infer<typeof setTaskStatusInputSchema>;

export const addDependencyInputSchema = z.strictObject({
  predecessorTaskId: taskIdSchema,
  successorTaskId: taskIdSchema,
});
export type AddDependencyInput = z.infer<typeof addDependencyInputSchema>;

/**
 * Browser-supplied evidence. The `status` and `source` a browser claims are NOT trusted: the server
 * stores every item as `pending` with source `user.claimed` (it can never verify a criterion).
 */
export const acceptanceEvidenceInputSchema = z.strictObject({
  taskId: taskIdSchema,
  acceptanceCriterionId: z.uuid(),
  evidence: z.array(evidenceRefSchema).min(1).max(TASK_EVIDENCE_MAX_PER_CALL),
});
export type AcceptanceEvidenceInput = z.infer<typeof acceptanceEvidenceInputSchema>;

export const taskDetailSchema = z.object({
  task: taskViewSchema,
  acceptanceCriteria: z.array(acceptanceCriterionSchema),
  prerequisites: z.array(dependencySchema),
  dependents: z.array(dependencySchema),
  /** Oldest first; append-only (TK-007). */
  history: z.array(taskStatusRecordSchema),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const addDependencyDataSchema = z.object({
  dependency: dependencySchema,
  successor: taskDetailSchema,
  /** True when the successor was already running/waiting: its run is not silently changed (design §6). */
  activeTaskUnchanged: z.boolean(),
});
export type AddDependencyData = z.infer<typeof addDependencyDataSchema>;

export const addEvidenceDataSchema = z.object({
  task: taskDetailSchema,
  acceptanceCriterionId: z.uuid(),
  /** How many submitted items were altered (claimed `verified` or another source) and stored as pending user claims. */
  downgraded: z.number().int().nonnegative(),
});
export type AddEvidenceData = z.infer<typeof addEvidenceDataSchema>;

export const taskListSchema = z.object({
  tasks: z.array(taskViewSchema),
  /** Criteria of the returned tasks. */
  acceptanceCriteria: z.array(acceptanceCriterionSchema),
  /** Every dependency with at least one endpoint among the returned tasks (same project). */
  dependencies: z.array(dependencySchema),
});
export type TaskList = z.infer<typeof taskListSchema>;

export const listTasksQuerySchema = z.strictObject({
  projectId: z.uuid(),
  lifecycle: taskLifecycleSchema.optional(),
  q: z.string().trim().max(TASK_SEARCH_MAX_LENGTH).optional(),
  limit: z
    .string()
    .regex(/^\d{1,4}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(TASK_LIST_MAX_LIMIT))
    .optional(),
});
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;

export const taskDetailQuerySchema = z.strictObject({ projectId: z.uuid() });
