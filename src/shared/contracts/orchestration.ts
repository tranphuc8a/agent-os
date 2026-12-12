import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";
import { workspaceActionSchema } from "./projects.js";
import { dependencyLifecycleSchema, taskLifecycleSchema } from "./tasks.js";

/**
 * MOD-07 (Workflow & Orchestration), step 7a: definitions with versions, the plan preview, the user's confirmation, the
 * immutable snapshot and a queued run. Writes are named commands on POST /api/commands/:operation; reads are GET
 * routes; the plan is a computation (POST body, nothing is stored). The browser never sends a run id, snapshot id,
 * state, timestamp or evidence: the server assigns them (ADR 0015).
 */
export const WORKFLOW_CREATE = "workflow.create";
export const WORKFLOW_UPDATE = "workflow.update";
export const WORKFLOW_ARCHIVE = "workflow.archive";
export const WORKFLOW_RUN_START = "workflow.run.start";
export const WORKFLOW_RUN_CANCEL = "workflow.run.cancel";
export const WORKFLOW_RUN_PAUSE = "workflow.run.pause";
export const WORKFLOW_RUN_RESUME = "workflow.run.resume";
export const WORKFLOW_RUN_STOP = "workflow.run.stop";
export const WORKFLOW_RUN_ABANDON = "workflow.run.abandon";
export const WORKFLOW_NODE_RETRY = "workflow.node.retry";
export const WORKFLOW_NODE_INSTRUCT = "workflow.node.instruct";
/** Name of the read-only plan computation (`POST WORKFLOW_PLAN_PATH`); it is not a command and stores nothing. */
export const WORKFLOW_RUN_PLAN = "workflow.run.plan";

export const WORKFLOWS_PATH = "/api/workflows";
export const WORKFLOW_PLAN_PATH = "/api/workflow-plans";
export const RUNS_PATH = "/api/runs";

/** Owner `source` of MOD-07 domain events and of the evidence the orchestration owner recorded. */
export const ORCHESTRATION_EVENT_SOURCE = "orchestration";

export const WORKFLOW_NAME_MAX_LENGTH = 200;
export const WORKFLOW_DESCRIPTION_MAX_LENGTH = 2000;
export const WORKFLOW_GOAL_MAX_LENGTH = 2000;
export const WORKFLOW_NODE_TITLE_MAX_LENGTH = 200;
export const WORKFLOW_MAX_NODES = 100;
export const WORKFLOW_MAX_EDGES = 500;
export const WORKFLOW_MAX_AGENTS = 50;
export const WORKFLOW_NODE_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

/**
 * Hard safety ceiling for `concurrencyLimit`: the most live sessions one run may ever be allowed on a single-user local
 * machine. It is a CAP, not a default: no value is ever chosen for the user, and a value above it is rejected.
 */
export const RUN_CONCURRENCY_HARD_CEILING = 16;
/** Cap for `retryPolicy.maxRetriesPerNode` (0 = the user chose "no retry"; it is never filled in). */
export const RUN_MAX_RETRIES_CEILING = 10;
/** Bounds of the optional run time limit. Absent = the user configured none (stored as null). */
export const RUN_TIME_LIMIT_MIN_MS = 60_000;
export const RUN_TIME_LIMIT_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const RUN_GOAL_MAX_LENGTH = 2000;
export const ORCHESTRATION_LIST_DEFAULT_LIMIT = 50;
export const ORCHESTRATION_LIST_MAX_LIMIT = 200;
export const RUN_REASON_MAX_LENGTH = 500;
/** Longest additional instruction one `workflow.node.instruct` carries (characters). */
export const NODE_INSTRUCTION_MAX_LENGTH = 4000;
/** The safety sweep of the scheduler: it also wakes on events, so this only catches what no event announced. */
export const ORCHESTRATION_SCHEDULER_SWEEP_INTERVAL_MS = 5_000;
/**
 * A node the scheduler could not dispatch is not asked again until a change that can matter is announced (approval,
 * task, agent, runtime or workspace-grant events) or its backoff passes: the first backoff, doubled after every
 * further refusal, up to the maximum.
 */
export const ORCHESTRATION_RETRY_BACKOFF_BASE_MS = 5_000;
export const ORCHESTRATION_RETRY_BACKOFF_MAX_MS = 600_000;

/**
 * How long the sessions of a stop that has no verdict are left alone before the scheduler asks them again by itself:
 * the first wait, doubled after every attempt that proved nothing, up to the maximum. A session event, or the user's
 * next stop request, ends the wait at once.
 */
export const ORCHESTRATION_STOP_RETRY_BACKOFF_BASE_MS = 5_000;
export const ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS = 60_000;
/**
 * How long a stop must have gone without a verdict before the user may abandon the run without proof that its process
 * stopped (`workflow.run.abandon`). Twice the longest wait between the scheduler's own tries to stop the sessions, so the
 * automatic tries have had every chance before the user is asked to take the responsibility.
 */
export const ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS = 2 * ORCHESTRATION_STOP_RETRY_BACKOFF_MAX_MS;
/**
 * After an abandonment the scheduler keeps asking the sessions the abandoned attempts ran in to stop (best effort, nothing
 * is recorded on the run): this many tries that were not confirmed, per session and per process, then it stops asking.
 * A start that had not concluded is waited for, not counted.
 */
export const ORCHESTRATION_ABANDONED_STOP_MAX_TRIES = 5;
/** Attempt `reason` of an attempt the user abandoned: the attempt is `cancelled` but nothing proved its process ended. */
export const ABANDONED_UNVERIFIED_REASON = "abandoned_unverified";
/** Controls shown inline in a run's detail (newest first); `GET /api/runs/:id/controls` pages through all of them. */
export const RUN_DETAIL_CONTROLS_SHOWN = 20;

/** Run states (docs/spec.md §8.1, contracts.md); codes use snake_case like the other enums. */
export const RUN_STATES = [
  "queued",
  "planning",
  "running",
  "waiting",
  "awaiting_approval",
  "blocked",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;
export const runStateSchema = z.enum(RUN_STATES);
export type RunState = z.infer<typeof runStateSchema>;
export const RUN_TERMINAL_STATES: readonly RunState[] = ["completed", "failed", "cancelled"];

/** Node states (contracts.md); a node's state is separate from its task's, its agent's and its session's. */
export const NODE_STATES = [
  "pending",
  "queued",
  "running",
  "awaiting_approval",
  "waiting",
  "blocked",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;
export const nodeStateSchema = z.enum(NODE_STATES);
export type NodeState = z.infer<typeof nodeStateSchema>;
export const NODE_TERMINAL_STATES: readonly NodeState[] = ["completed", "failed", "cancelled"];

/**
 * An attempt is one dispatch of a node: `pending` while its session is being created, `running` while the session
 * lives, `completed` when the session ended without error (NOT a verdict on the node: that needs acceptance
 * evidence), `failed` and `cancelled` as the session reported.
 */
export const ATTEMPT_STATES = ["pending", "running", "completed", "failed", "cancelled"] as const;
export const attemptStateSchema = z.enum(ATTEMPT_STATES);
export type AttemptState = z.infer<typeof attemptStateSchema>;

/** Who caused a state transition. Only the server writes it; `user` is the confirmed start. */
export const RUN_STATE_SOURCES = ["user", "scheduler", "approval", "runtime", "recovery"] as const;
export const runStateSourceSchema = z.enum(RUN_STATE_SOURCES);
export type RunStateSource = z.infer<typeof runStateSourceSchema>;

export const WORKFLOW_LIFECYCLES = ["active", "archived"] as const;
export const workflowLifecycleSchema = z.enum(WORKFLOW_LIFECYCLES);
export type WorkflowLifecycle = z.infer<typeof workflowLifecycleSchema>;

export const AGENT_ROLES = ["owner", "contributor", "reviewer"] as const;
export const agentRoleSchema = z.enum(AGENT_ROLES);
export type AgentRole = z.infer<typeof agentRoleSchema>;

export const ORCHESTRATION_EVENT_TYPES = {
  workflowCreated: "WorkflowCreated",
  workflowVersionCreated: "WorkflowVersionCreated",
  workflowArchived: "WorkflowArchived",
  runStarted: "RunStarted",
  runCancelled: "RunCancelled",
  runStateChanged: "RunStateChanged",
  nodeStateChanged: "NodeStateChanged",
  nodeBlockerChanged: "NodeBlockerChanged",
  attemptDispatched: "AttemptDispatched",
  attemptStateChanged: "AttemptStateChanged",
  runControlRecorded: "RunControlRecorded",
  runGateChanged: "RunDispatchGateChanged",
  nodeRetryAuthorized: "NodeRetryAuthorized",
  nodeInstructionRecorded: "NodeInstructionRecorded",
  runAbandoned: "RunAbandoned",
  runRecoveryObserved: "RunRecoveryObserved",
} as const;

export const ORCHESTRATION_ERROR_CODES = {
  workflowNotFound: "WORKFLOW_NOT_FOUND",
  versionNotFound: "WORKFLOW_VERSION_NOT_FOUND",
  versionConflict: "WORKFLOW_VERSION_CONFLICT",
  archived: "WORKFLOW_ARCHIVED",
  definitionInvalid: "WORKFLOW_DEFINITION_INVALID",
  graphCycle: "WORKFLOW_GRAPH_CYCLE",
  projectInvalid: "WORKFLOW_PROJECT_INVALID",
  projectMismatch: "WORKFLOW_PROJECT_MISMATCH",
  taskInvalid: "WORKFLOW_TASK_INVALID",
  agentInvalid: "WORKFLOW_AGENT_INVALID",
  runNotFound: "RUN_NOT_FOUND",
  confirmationRequired: "RUN_CONFIRMATION_REQUIRED",
  scopeMismatch: "RUN_SCOPE_MISMATCH",
  planChanged: "PLAN_CHANGED",
  planNotStartable: "PLAN_NOT_STARTABLE",
  taskAlreadyActive: "RUN_TASK_ALREADY_ACTIVE",
  notCancellable: "RUN_NOT_CANCELLABLE",
  hasActiveAttempt: "RUN_HAS_ACTIVE_ATTEMPT",
  notPausable: "RUN_NOT_PAUSABLE",
  notResumable: "RUN_NOT_RESUMABLE",
  notStoppable: "RUN_NOT_STOPPABLE",
  nodeNotFound: "NODE_NOT_FOUND",
  retryNotAvailable: "NODE_RETRY_NOT_AVAILABLE",
  retryLimitReached: "NODE_RETRY_LIMIT_REACHED",
  instructionNotAccepted: "NODE_INSTRUCTION_NOT_ACCEPTED",
  capabilityUnverified: "CAPABILITY_UNVERIFIED",
  notAbandonable: "RUN_NOT_ABANDONABLE",
  /** `workflow.run.cancel` of a run with an attempt lost on a restart: its process may still run, only `abandon` closes it. */
  hasUnverifiedProcess: "RUN_HAS_UNVERIFIED_PROCESS",
} as const;
export type OrchestrationErrorCode = (typeof ORCHESTRATION_ERROR_CODES)[keyof typeof ORCHESTRATION_ERROR_CODES];

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) return true;
  }
  return false;
}

const noControls = (value: string) => !hasControlCharacters(value);

export const workflowIdSchema = z.uuid();
export const runIdSchema = z.uuid();
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const workflowNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(WORKFLOW_NAME_MAX_LENGTH)
  .refine((value) => !/[\p{Cc}]/u.test(value), { message: "name contains control characters" });
export const workflowDescriptionSchema = z
  .string()
  .max(WORKFLOW_DESCRIPTION_MAX_LENGTH)
  .refine(noControls, { message: "description contains control characters" });
export const goalSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(noControls, { message: "goal contains control characters" });

export const nodeKeySchema = z.string().regex(WORKFLOW_NODE_KEY_PATTERN);

/**
 * One step of a workflow: it runs the task `taskId` with the agent `agentId`, who must hold `agentRole` on that task.
 * Sequential or parallel is not a flag: it follows from the edges (a chain is sequential; nodes without a path between
 * them may run in parallel). `required` is explicit: every required node must be verified for the run to complete.
 */
export const workflowNodeSchema = z.strictObject({
  key: nodeKeySchema,
  title: z
    .string()
    .trim()
    .min(1)
    .max(WORKFLOW_NODE_TITLE_MAX_LENGTH)
    .refine((value) => !/[\p{Cc}]/u.test(value), { message: "title contains control characters" }),
  taskId: z.uuid(),
  agentId: z.uuid(),
  agentRole: agentRoleSchema,
  required: z.boolean(),
});
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;

/** `from` must finish before `to` may start. */
export const workflowEdgeSchema = z.strictObject({ from: nodeKeySchema, to: nodeKeySchema });
export type WorkflowEdge = z.infer<typeof workflowEdgeSchema>;

const contentShape = {
  name: workflowNameSchema,
  description: workflowDescriptionSchema.optional(),
  goal: goalSchema(WORKFLOW_GOAL_MAX_LENGTH),
  nodes: z
    .array(workflowNodeSchema)
    .min(1)
    .max(WORKFLOW_MAX_NODES)
    .refine((nodes) => new Set(nodes.map((node) => node.agentId)).size <= WORKFLOW_MAX_AGENTS, {
      message: `a workflow has at most ${WORKFLOW_MAX_AGENTS} distinct agents`,
    }),
  edges: z.array(workflowEdgeSchema).max(WORKFLOW_MAX_EDGES),
};

export const workflowContentSchema = z.strictObject(contentShape);
export type WorkflowContent = z.infer<typeof workflowContentSchema>;

export const createWorkflowInputSchema = z.strictObject({ projectId: z.uuid(), ...contentShape });
export type CreateWorkflowInput = z.infer<typeof createWorkflowInputSchema>;

/** A new version replaces the whole content; `expectedVersion` must be the latest, otherwise nothing is written. */
export const updateWorkflowInputSchema = z.strictObject({
  workflowId: workflowIdSchema,
  expectedVersion: z.number().int().min(1),
  ...contentShape,
});
export type UpdateWorkflowInput = z.infer<typeof updateWorkflowInputSchema>;

export const archiveWorkflowInputSchema = z.strictObject({ workflowId: workflowIdSchema });
export type ArchiveWorkflowInput = z.infer<typeof archiveWorkflowInputSchema>;

export const workflowVersionSchema = z.object({
  workflowId: workflowIdSchema,
  version: z.number().int().min(1),
  name: z.string(),
  description: z.string().optional(),
  goal: z.string(),
  nodes: z.array(workflowNodeSchema),
  edges: z.array(workflowEdgeSchema),
  contentHash: sha256Schema,
  createdAt: z.iso.datetime(),
});
export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;

export const workflowSchema = z.object({
  workflowId: workflowIdSchema,
  projectId: z.uuid(),
  name: z.string(),
  lifecycle: workflowLifecycleSchema,
  latestVersion: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  /** When the latest version was written. */
  updatedAt: z.iso.datetime(),
  archivedAt: z.iso.datetime().optional(),
});
export type Workflow = z.infer<typeof workflowSchema>;

export const workflowVersionSummarySchema = z.object({
  version: z.number().int().min(1),
  contentHash: sha256Schema,
  createdAt: z.iso.datetime(),
});

export const workflowDetailSchema = z.object({
  workflow: workflowSchema,
  latest: workflowVersionSchema,
  versions: z.array(workflowVersionSummarySchema),
});
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;

export const workflowListSchema = z.object({ workflows: z.array(workflowSchema), nextCursor: z.string().optional() });
export type WorkflowList = z.infer<typeof workflowListSchema>;

/** The run configuration the user types and confirms for ONE run. Nothing here has a default at any layer. */
export const retryPolicySchema = z.strictObject({
  maxRetriesPerNode: z.number().int().min(0).max(RUN_MAX_RETRIES_CEILING),
});
export type RetryPolicy = z.infer<typeof retryPolicySchema>;

const planRequestShape = {
  workflowId: workflowIdSchema,
  version: z.number().int().min(1),
  projectId: z.uuid(),
  goal: goalSchema(RUN_GOAL_MAX_LENGTH),
  /** The agents the user confirms as participants; they must be exactly the agents of the definition's nodes. */
  agentIds: z
    .array(z.uuid())
    .min(1)
    .max(WORKFLOW_MAX_AGENTS)
    .refine((ids) => new Set(ids).size === ids.length, { message: "duplicate agent" }),
  concurrencyLimit: z.number().int().min(1).max(RUN_CONCURRENCY_HARD_CEILING),
  retryPolicy: retryPolicySchema,
  timeLimitMs: z.number().int().min(RUN_TIME_LIMIT_MIN_MS).max(RUN_TIME_LIMIT_MAX_MS).optional(),
};

export const planRequestSchema = z.strictObject(planRequestShape);
export type PlanRequest = z.infer<typeof planRequestSchema>;

/**
 * `workflow.run.start`. `confirmed` must be sent explicitly and be `true`; `planHash` must equal the hash of the plan
 * the server recomputes now (including these exact policy values). The server assigns runId, snapshotId, confirmedAt,
 * the state and the evidence: there is no field for any of them.
 */
export const startRunInputSchema = z.strictObject({
  ...planRequestShape,
  planHash: sha256Schema,
  confirmed: z.boolean(),
});
export type StartRunInput = z.infer<typeof startRunInputSchema>;

/** `workflow.run.cancel`: only a run that is still `queued` can be cancelled in 7a (no session exists yet). */
export const cancelRunInputSchema = z.strictObject({
  runId: runIdSchema,
  reason: z
    .string()
    .trim()
    .min(1)
    .max(RUN_REASON_MAX_LENGTH)
    .refine(noControls, { message: "reason contains control characters" })
    .optional(),
});
export type CancelRunInput = z.infer<typeof cancelRunInputSchema>;

const controlReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(RUN_REASON_MAX_LENGTH)
  .refine(noControls, { message: "reason contains control characters" });

/**
 * `workflow.run.pause` / `workflow.run.resume`: scheduler-level control (WO-009). Only the run and an optional reason
 * come from the browser; the control id, the dispatch gate and the outcome are the server's.
 */
export const pauseRunInputSchema = z.strictObject({ runId: runIdSchema, reason: controlReasonSchema.optional() });
export type PauseRunInput = z.infer<typeof pauseRunInputSchema>;
export const resumeRunInputSchema = z.strictObject({ runId: runIdSchema, reason: controlReasonSchema.optional() });
export type ResumeRunInput = z.infer<typeof resumeRunInputSchema>;

/**
 * `workflow.run.stop` (WO-009/WO-010): closes the dispatch gate, stops the live sessions of the run through MOD-05 and
 * ends the run only once every attempt has ended with evidence. `confirmed` must be sent explicitly and be `true`.
 */
export const stopRunInputSchema = z.strictObject({ runId: runIdSchema, confirmed: z.boolean(), reason: controlReasonSchema.optional() });
export type StopRunInput = z.infer<typeof stopRunInputSchema>;

/**
 * `workflow.run.abandon`: the way out of a run whose process nothing proves ended: a stop that never got proof, or an
 * attempt lost on a restart. The user must say twice
 * that they understand: `confirmed` and `acknowledgeUnverifiedStop`, both literally `true`. Only the run and an optional
 * reason come from the browser; the evidence, the states and the time are the server's.
 */
export const abandonRunInputSchema = z.strictObject({
  runId: runIdSchema,
  confirmed: z.boolean(),
  acknowledgeUnverifiedStop: z.boolean(),
  reason: controlReasonSchema.optional(),
});
export type AbandonRunInput = z.infer<typeof abandonRunInputSchema>;

/**
 * `workflow.node.retry` (WO-010): the user confirms one more attempt of a node whose latest attempt failed or was
 * cancelled, within the run's confirmed `retryPolicy`. The attempt itself is dispatched by the scheduler.
 */
export const retryNodeInputSchema = z.strictObject({
  runId: runIdSchema,
  nodeKey: nodeKeySchema,
  confirmed: z.boolean(),
  reason: controlReasonSchema.optional(),
});
export type RetryNodeInput = z.infer<typeof retryNodeInputSchema>;

/** `workflow.node.instruct` (WO-014): an additional instruction for the live session of a node. */
export const instructNodeInputSchema = z.strictObject({
  runId: runIdSchema,
  nodeKey: nodeKeySchema,
  message: z
    .string()
    .min(1)
    .max(NODE_INSTRUCTION_MAX_LENGTH)
    .refine((value) => value.trim().length > 0, { message: "the instruction is empty" })
    .refine(noControls, { message: "the instruction contains control characters" }),
});
export type InstructNodeInput = z.infer<typeof instructNodeInputSchema>;

/**
 * A blocker refuses the start (PLAN_NOT_STARTABLE). The baseline a run cannot do without is a blocker: a workspace
 * grant in state `granted`, a registered runtime for every agent and verified evidence for `start`, `output` and
 * `stop` of that runtime (ADR 0015, P2-C6 D1).
 */
export const PLAN_BLOCKER_CODES = [
  "definition_archived",
  "project_archived",
  "graph_cycle",
  "task_missing",
  "task_other_project",
  "task_terminal",
  "task_in_active_run",
  "agent_missing",
  "agent_not_active",
  "agent_role_missing",
  "runtime_not_found",
  "runtime_capability_unsupported",
  "runtime_capability_unknown",
  "workspace_not_granted",
] as const;
export const planBlockerCodeSchema = z.enum(PLAN_BLOCKER_CODES);

export const PLAN_RISK_CODES = [
  "node_blocked_by_prerequisite",
  "node_waits_for_prerequisite",
  "runtime_not_ready",
  /** An earlier run of the task was abandoned and a process of it was never proven stopped (a risk, never a blocker). */
  "task_process_unverified",
] as const;
export const planRiskCodeSchema = z.enum(PLAN_RISK_CODES);

export const planIssueSchema = z.object({
  code: z.union([planBlockerCodeSchema, planRiskCodeSchema]),
  nodeKey: nodeKeySchema.optional(),
  entityId: z.string().optional(),
  message: z.string(),
});
export type PlanIssue = z.infer<typeof planIssueSchema>;

export const capabilityVerdictSchema = z.enum(["verified", "unsupported", "unknown"]);

export const planPrerequisiteSchema = z.object({
  taskId: z.uuid(),
  title: z.string(),
  lifecycle: dependencyLifecycleSchema,
  reason: z.string().optional(),
});

export const planNodeSchema = z.object({
  key: nodeKeySchema,
  title: z.string(),
  taskId: z.uuid(),
  taskTitle: z.string().optional(),
  taskLifecycle: taskLifecycleSchema.optional(),
  agentId: z.uuid(),
  agentRole: agentRoleSchema,
  required: z.boolean(),
  /** 0-based layer of the longest path from a start node; nodes in one layer may run in parallel. */
  stage: z.number().int().min(0),
  dependsOn: z.array(nodeKeySchema),
  /** sha256 of what the node's task says (description, priority, criteria, roles, prerequisites); absent when the task does not exist. */
  taskContentHash: sha256Schema.optional(),
  /** MOD-04 prerequisites of the node's task that are not part of this workflow and stay as they are. */
  externalPrerequisites: z.array(planPrerequisiteSchema),
  readiness: z.enum(["ready", "waiting", "blocked"]),
  readinessReasons: z.array(z.string()),
});
export type PlanNode = z.infer<typeof planNodeSchema>;

export const planEdgeSchema = z.object({
  from: nodeKeySchema,
  to: nodeKeySchema,
  source: z.enum(["workflow", "task_dependency", "both"]),
});
export type PlanEdge = z.infer<typeof planEdgeSchema>;

export const planRuntimeSchema = z.object({
  runtimeId: z.string(),
  found: z.boolean(),
  lifecycle: z.string().optional(),
  capabilities: z.strictObject({
    start: capabilityVerdictSchema,
    output: capabilityVerdictSchema,
    stop: capabilityVerdictSchema,
  }),
  evidence: z.array(evidenceRefSchema),
  /** sha256 of the runtime's registration (kind, executable, identity, version, authentication); absent when not found. */
  configHash: sha256Schema.optional(),
});
export type PlanRuntime = z.infer<typeof planRuntimeSchema>;

export const planAgentSchema = z.object({
  agentId: z.uuid(),
  name: z.string().optional(),
  lifecycle: z.string().optional(),
  runtimeId: z.string().optional(),
  /** sha256 of the whole configuration the run will capture (instructions, model, role, limits, default project). */
  configHash: sha256Schema.optional(),
});
export type PlanAgent = z.infer<typeof planAgentSchema>;

export const planPermissionsSchema = z.object({
  workspace: z.strictObject({
    state: z.enum(["granted", "pending", "missing"]),
    grantId: z.string().optional(),
  }),
  /** What each agent's session will ask MOD-09 for. A requirement is a question at dispatch time, never a grant. */
  requirements: z.array(
    z.strictObject({
      agentId: z.uuid(),
      action: workspaceActionSchema,
      target: z.literal("."),
      actionClass: z.enum(["normal", "destructive", "external"]),
    }),
  ),
  approvalRequiredActions: z.array(workspaceActionSchema),
});
export type PlanPermissions = z.infer<typeof planPermissionsSchema>;

export const planPolicySchema = z.object({
  concurrencyLimit: z.number().int().min(1).max(RUN_CONCURRENCY_HARD_CEILING),
  retryPolicy: retryPolicySchema,
  timeLimitMs: z.number().int().nullable(),
});

export const planPreviewSchema = z.object({
  planHash: sha256Schema,
  workflow: z.object({
    workflowId: workflowIdSchema,
    version: z.number().int().min(1),
    name: z.string(),
    contentHash: sha256Schema,
  }),
  projectId: z.uuid(),
  goal: z.string(),
  policy: planPolicySchema,
  /** False when at least one blocker exists; start is refused then. Risks never block. */
  startable: z.boolean(),
  nodes: z.array(planNodeSchema),
  edges: z.array(planEdgeSchema),
  agents: z.array(planAgentSchema),
  runtimes: z.array(planRuntimeSchema),
  permissions: planPermissionsSchema,
  blockers: z.array(planIssueSchema),
  risks: z.array(planIssueSchema),
});
export type PlanPreview = z.infer<typeof planPreviewSchema>;

/** What a run captured at start. Stored once, never updated (database triggers). */
export const runSnapshotContentSchema = z.object({
  definition: z.object({
    workflowId: workflowIdSchema,
    version: z.number().int().min(1),
    name: z.string(),
    description: z.string().optional(),
    goal: z.string(),
    nodes: z.array(workflowNodeSchema),
    edges: z.array(workflowEdgeSchema),
    contentHash: sha256Schema,
  }),
  runGoal: z.string(),
  dependencyGraph: z.object({
    nodes: z.array(
      z.object({ key: nodeKeySchema, taskId: z.uuid(), stage: z.number().int().min(0), taskContentHash: sha256Schema }),
    ),
    edges: z.array(planEdgeSchema),
    externalPrerequisites: z.array(
      z.object({ nodeKey: nodeKeySchema, taskId: z.uuid(), title: z.string(), lifecycle: dependencyLifecycleSchema }),
    ),
  }),
  agents: z.array(
    z.object({
      agentId: z.uuid(),
      agentSnapshotId: z.uuid(),
      name: z.string(),
      runtimeId: z.string(),
      model: z.string().optional(),
      configHash: sha256Schema,
    }),
  ),
  capabilityEvidence: z.array(planRuntimeSchema),
  permissions: planPermissionsSchema,
  policy: planPolicySchema,
  confirmation: z.object({
    confirmed: z.literal(true),
    confirmedAt: z.iso.datetime(),
    planHash: sha256Schema,
  }),
});
export type RunSnapshotContent = z.infer<typeof runSnapshotContentSchema>;

export const runSnapshotSchema = z.object({
  snapshotId: z.uuid(),
  workflowId: workflowIdSchema,
  workflowVersion: z.number().int().min(1),
  projectId: z.uuid(),
  createdAt: z.iso.datetime(),
  contentHash: sha256Schema,
  planHash: sha256Schema,
  content: runSnapshotContentSchema,
});
export type RunSnapshot = z.infer<typeof runSnapshotSchema>;

export const runSnapshotSummarySchema = z.object({
  snapshotId: z.uuid(),
  workflowId: workflowIdSchema,
  workflowVersion: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  contentHash: sha256Schema,
  planHash: sha256Schema,
  agentSnapshotIds: z.array(z.uuid()),
  policy: planPolicySchema,
  capabilityEvidence: z.array(
    z.object({
      runtimeId: z.string(),
      found: z.boolean(),
      lifecycle: z.string().optional(),
      capabilities: planRuntimeSchema.shape.capabilities,
    }),
  ),
});
export type RunSnapshotSummary = z.infer<typeof runSnapshotSummarySchema>;

export const runSchema = z.object({
  runId: runIdSchema,
  workflowId: workflowIdSchema,
  workflowVersion: z.number().int().min(1),
  projectId: z.uuid(),
  snapshotId: z.uuid(),
  goal: z.string(),
  /** Derived from the last row of the run's state history; there is no status column to overwrite. */
  status: runStateSchema,
  concurrencyLimit: z.number().int().min(1).max(RUN_CONCURRENCY_HARD_CEILING),
  retryPolicy: retryPolicySchema,
  timeLimitMs: z.number().int().nullable(),
  confirmedAt: z.iso.datetime(),
  planHash: sha256Schema,
  createdAt: z.iso.datetime(),
  /** When the current state was entered. */
  updatedAt: z.iso.datetime(),
  /** Evidence of the transition into the current state. */
  evidence: z.array(evidenceRefSchema),
});
export type Run = z.infer<typeof runSchema>;

/**
 * Why a node is in a state that needs an explanation (blocked, waiting). Ids and codes only, never free text:
 * `nodeKey`/`taskId` name the prerequisite or the task concerned, `code` is a stable code (MOD-09's or ours).
 */
export const NODE_CAUSE_KINDS = [
  "prerequisite_failed",
  "prerequisite_blocked",
  "prerequisite_cancelled",
  "external_prerequisite",
  "dispatch_refused",
  "approval_pending",
  "attempt_failed",
  "attempt_cancelled",
  "session_waiting_input",
  "session_stopped_by_user",
  "session_lost_on_restart",
  "awaiting_acceptance_evidence",
  "not_needed",
  "bridge",
] as const;
export const nodeCauseSchema = z.strictObject({
  kind: z.enum(NODE_CAUSE_KINDS),
  nodeKey: nodeKeySchema.optional(),
  taskId: z.uuid().optional(),
  attemptNumber: z.number().int().min(1).optional(),
  code: z.string().min(1).max(64).optional(),
  approvalId: z.uuid().optional(),
  /** For `bridge`: the intermediate state the transition table forces between two states. */
  via: nodeStateSchema.optional(),
});
export type NodeCause = z.infer<typeof nodeCauseSchema>;

export const RUN_CAUSE_KINDS = [
  "bridge",
  "no_progress_possible",
  "work_available",
  "completed_required_nodes",
  "stopped_by_user",
  "time_limit",
  "abandoned_unverified",
] as const;
export const runCauseSchema = z.strictObject({
  kind: z.enum(RUN_CAUSE_KINDS),
  via: runStateSchema.optional(),
});
export type RunCause = z.infer<typeof runCauseSchema>;

export const nodeAttemptSchema = z.object({
  attemptId: z.uuid(),
  nodeId: z.uuid(),
  attemptNumber: z.number().int().min(1),
  retryOfAttemptId: z.uuid().nullable(),
  /** The one session this attempt started (a session belongs to exactly one attempt). */
  sessionId: z.uuid(),
  state: attemptStateSchema,
  createdAt: z.iso.datetime(),
  /** When the attempt entered its current state. */
  updatedAt: z.iso.datetime(),
  /** Evidence of the transition into the current state. */
  evidence: z.array(evidenceRefSchema),
});
export type NodeAttempt = z.infer<typeof nodeAttemptSchema>;

export const runNodeSchema = z.object({
  nodeId: z.uuid(),
  runId: runIdSchema,
  key: nodeKeySchema,
  position: z.number().int().min(0),
  title: z.string(),
  taskId: z.uuid(),
  agentId: z.uuid(),
  agentSnapshotId: z.uuid(),
  agentRole: agentRoleSchema,
  required: z.boolean(),
  dependsOn: z.array(nodeKeySchema),
  /** Derived, never stored: the predecessor nodes (ids) a `pending` node still waits for to complete. */
  waitingOn: z.array(z.uuid()),
  state: nodeStateSchema,
  updatedAt: z.iso.datetime(),
  /** Why the node is blocked or waiting: recorded with the transition into its state, or the latest refusal noted since. */
  cause: nodeCauseSchema.optional(),
  attempts: z.array(nodeAttemptSchema),
  /** The latest attempt, and the session it started. */
  currentAttemptId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  /** Attempts beyond the first (each one was a confirmed retry); never more than the run's `retryPolicy` allows. */
  retriesUsed: z.number().int().min(0),
  /** The user confirmed a retry of the latest attempt that the scheduler has not dispatched yet. */
  retryAuthorized: z.boolean(),
});
export type RunNode = z.infer<typeof runNodeSchema>;

export const runStateRecordSchema = z.object({
  step: z.number().int().min(1),
  from: runStateSchema.nullable(),
  to: runStateSchema,
  source: runStateSourceSchema,
  evidence: z.array(evidenceRefSchema).min(1),
  reason: z.string().optional(),
  cause: runCauseSchema.optional(),
  eventId: z.string().min(1),
  occurredAt: z.iso.datetime(),
});
export type RunStateRecord = z.infer<typeof runStateRecordSchema>;

/** Scheduler-level controls (design RunControlOutcome). */
export const RUN_CONTROL_OPERATIONS = ["pause", "resume", "stop"] as const;
export const runControlOperationSchema = z.enum(RUN_CONTROL_OPERATIONS);
export type RunControlOperation = z.infer<typeof runControlOperationSchema>;
export const RUN_CONTROL_OUTCOMES = ["pending", "confirmed", "unknown", "rejected"] as const;
export const runControlOutcomeSchema = z.enum(RUN_CONTROL_OUTCOMES);
export type RunControlOutcomeState = z.infer<typeof runControlOutcomeSchema>;
export const DISPATCH_GATE_STATES = ["open", "closed"] as const;
export const dispatchGateStateSchema = z.enum(DISPATCH_GATE_STATES);
export type DispatchGateState = z.infer<typeof dispatchGateStateSchema>;

/** Who set a control off: the user's own request, or the time limit the user confirmed for the run (a `stop`). */
export const RUN_CONTROL_ORIGINS = ["user", "time_limit"] as const;
export const runControlOriginSchema = z.enum(RUN_CONTROL_ORIGINS);
export type RunControlOrigin = z.infer<typeof runControlOriginSchema>;

export const runControlSchema = z.object({
  controlId: z.uuid(),
  runId: runIdSchema,
  operation: runControlOperationSchema,
  origin: runControlOriginSchema,
  /** `confirmed` only after the dispatch gate was evidenced in the state the operation asks for. */
  outcome: runControlOutcomeSchema,
  /** The state of the gate this control evidenced; absent while the outcome is not `confirmed`. */
  gateState: dispatchGateStateSchema.optional(),
  requestedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  reason: z.string().optional(),
  evidence: z.array(evidenceRefSchema),
});
export type RunControl = z.infer<typeof runControlSchema>;

export const runGateSchema = z.object({
  /** Derived from the last row of the gate history; `open` when the gate was never closed. */
  state: dispatchGateStateSchema,
  /** When the current state was evidenced; absent when the gate was never closed. */
  since: z.iso.datetime().optional(),
  evidence: z.array(evidenceRefSchema),
});
export type RunGate = z.infer<typeof runGateSchema>;

/** A node whose session may still be running: shown apart from the run's own state (a paused run still has them). */
export const runActiveWorkSchema = z.object({
  nodeId: z.uuid(),
  nodeKey: nodeKeySchema,
  nodeState: nodeStateSchema,
  attemptId: z.uuid(),
  attemptState: attemptStateSchema,
  sessionId: z.uuid(),
});
export type RunActiveWork = z.infer<typeof runActiveWorkSchema>;

/**
 * Why a run needs the user's attention after a restart or a stop that was never proven: stable codes with a text label
 * each (the interface shows the label, never a pid, a path or output).
 */
export const RUN_RECOVERY_REASONS = [
  "session_lost_on_restart",
  "control_unsettled",
  "stop_unverified",
  "abandoned_unverified",
  "earlier_process_unverified",
] as const;
export const runRecoveryReasonSchema = z.enum(RUN_RECOVERY_REASONS);
export type RunRecoveryReason = z.infer<typeof runRecoveryReasonSchema>;

export const runRecoverySchema = z.object({
  reasons: z.array(z.object({ code: runRecoveryReasonSchema, label: z.string() })),
  /** Attempts whose session MOD-05 could no longer verify after the backend restarted (the process may still run). */
  lostOnRestart: z.array(z.object({ nodeKey: nodeKeySchema, attemptNumber: z.number().int().min(1) })),
  /** The scheduler dispatches nothing new for this run on its own (an unsettled control, or an attempt lost on restart). */
  dispatchHeld: z.boolean(),
  /** The user closed the run knowing nothing proved its process stopped (`workflow.run.abandon`). */
  abandoned: z.boolean(),
  /** Nodes whose task had an earlier run abandoned with a process never proven stopped: that process may still touch the task's work. */
  earlierProcessUnverified: z.array(nodeKeySchema),
  /** Nothing proves that the process of the run's work stopped: abandoned, or stopped after the process was lost. */
  processStopUnverified: z.boolean(),
  /**
   * When `workflow.run.abandon` becomes available: a stop has no verdict and an attempt is alive or lost on a restart (the
   * wait the server enforces ends at this time), or an attempt is lost on a restart and no stop is waiting (available since
   * it was lost). Absent when the run cannot be abandoned (the server decides at the command).
   */
  abandonableAt: z.iso.datetime().optional(),
});
export type RunRecovery = z.infer<typeof runRecoverySchema>;

export const runDetailSchema = z.object({
  run: runSchema,
  snapshot: runSnapshotSummarySchema,
  nodes: z.array(runNodeSchema),
  history: z.array(runStateRecordSchema),
  gate: runGateSchema,
  /** The latest controls, newest first (see RUN_DETAIL_CONTROLS_SHOWN); the rest is paged at `/controls`. */
  controls: z.array(runControlSchema),
  activeWork: z.array(runActiveWorkSchema),
  recovery: runRecoverySchema,
});
export type RunDetail = z.infer<typeof runDetailSchema>;

/** What `workflow.run.pause` / `workflow.run.resume` answer. */
export const runControlResultSchema = z.object({ control: runControlSchema, run: runSchema, gate: runGateSchema });
export type RunControlResult = z.infer<typeof runControlResultSchema>;

/** What `workflow.run.abandon` answers: the run is `cancelled` with the cause `abandoned_unverified`, flagged as not proven stopped. */
export const abandonOutcomeSchema = z.object({
  run: runSchema,
  abandonmentId: z.uuid(),
  abandonedAttempts: z.array(z.object({ nodeKey: nodeKeySchema, attemptId: z.uuid(), attemptNumber: z.number().int().min(1) })),
  /** Attempts lost on a restart that the abandonment closed with the run (they stay `failed`: nothing proved their end). */
  lostAttempts: z.array(z.object({ nodeKey: nodeKeySchema, attemptNumber: z.number().int().min(1) })),
  processStopUnverified: z.literal(true),
  abandonedAt: z.iso.datetime(),
  evidence: z.array(evidenceRefSchema).min(1),
});
export type AbandonOutcome = z.infer<typeof abandonOutcomeSchema>;

/** What `workflow.node.retry` answers: the retry is authorized; the scheduler creates the linked attempt. */
export const retryOutcomeSchema = z.object({
  runId: runIdSchema,
  nodeKey: nodeKeySchema,
  previousAttemptId: z.uuid(),
  decision: z.literal("authorized"),
  retriesUsed: z.number().int().min(0),
  retriesAllowed: z.number().int().min(0),
  authorizedAt: z.iso.datetime(),
  evidence: z.array(evidenceRefSchema).min(1),
});
export type RetryOutcome = z.infer<typeof retryOutcomeSchema>;

/**
 * What `workflow.node.instruct` answers. `sent` means the runtime accepted the message (never that the agent read it);
 * `unknown` means there is no evidence either way. The text is never part of any answer, event or log.
 */
export const INSTRUCTION_DELIVERIES = ["sent", "failed", "unknown"] as const;
export const instructionDeliverySchema = z.enum(INSTRUCTION_DELIVERIES);
export const instructionOutcomeSchema = z.object({
  instructionId: z.uuid(),
  runId: runIdSchema,
  nodeKey: nodeKeySchema,
  attemptId: z.uuid(),
  sessionId: z.uuid(),
  delivery: instructionDeliverySchema,
  length: z.number().int().min(1).max(NODE_INSTRUCTION_MAX_LENGTH),
  recordedAt: z.iso.datetime(),
  evidence: z.array(evidenceRefSchema).min(1),
});
export type InstructionOutcome = z.infer<typeof instructionOutcomeSchema>;

export const runControlListSchema = z.object({ controls: z.array(runControlSchema), nextCursor: z.string().optional() });
export type RunControlList = z.infer<typeof runControlListSchema>;

export const runListSchema = z.object({ runs: z.array(runSchema), nextCursor: z.string().optional() });
export type RunList = z.infer<typeof runListSchema>;

const cursorSchema = z.string().regex(/^\d{1,15}$/);
const limitSchema = z
  .string()
  .regex(/^\d{1,3}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(ORCHESTRATION_LIST_MAX_LIMIT));

export const listWorkflowsQuerySchema = z.strictObject({
  projectId: z.uuid().optional(),
  lifecycle: workflowLifecycleSchema.optional(),
  limit: limitSchema.optional(),
  cursor: cursorSchema.optional(),
});
export type ListWorkflowsQuery = z.infer<typeof listWorkflowsQuerySchema>;

export const listRunsQuerySchema = z.strictObject({
  projectId: z.uuid().optional(),
  workflowId: workflowIdSchema.optional(),
  status: runStateSchema.optional(),
  limit: limitSchema.optional(),
  cursor: cursorSchema.optional(),
});
export type ListRunsQuery = z.infer<typeof listRunsQuerySchema>;

export const listRunControlsQuerySchema = z.strictObject({ limit: limitSchema.optional(), cursor: cursorSchema.optional() });
export type ListRunControlsQuery = z.infer<typeof listRunControlsQuerySchema>;
