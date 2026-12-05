import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";

export const AGENT_CREATE = "agent.create";
export const AGENT_UPDATE = "agent.update";
export const AGENT_COPY = "agent.copy";
export const AGENT_ENABLE = "agent.enable";
export const AGENT_DISABLE = "agent.disable";
export const AGENT_DELETE = "agent.delete";

export const AGENTS_PATH = "/api/agents";

export const AGENT_LIFECYCLES = ["draft", "active", "disabled", "deleted"] as const;
export const AGENT_CREATE_LIFECYCLES = ["draft", "active"] as const;

export const AGENT_NAME_MAX_LENGTH = 100;
export const AGENT_ROLE_MAX_LENGTH = 2000;
export const AGENT_INSTRUCTIONS_MAX_LENGTH = 20000;
export const AGENT_RUNTIME_ID_MAX_LENGTH = 100;
export const AGENT_MODEL_MAX_LENGTH = 200;
export const AGENT_OUTPUT_FORMAT_MAX_LENGTH = 200;
export const AGENT_SEARCH_MAX_LENGTH = 100;

/** Stable ErrorEnvelope.code values owned by MOD-02. Payload shape errors are VALIDATION_FAILED (400). */
export const AGENT_ERROR_CODES = {
  notFound: "AGENT_NOT_FOUND",
  deleted: "AGENT_DELETED",
  nameTaken: "AGENT_NAME_TAKEN",
  updateConflict: "AGENT_UPDATE_CONFLICT",
  invalidTransition: "AGENT_INVALID_TRANSITION",
  roleRequired: "AGENT_ROLE_REQUIRED",
  instructionsRequired: "AGENT_INSTRUCTIONS_REQUIRED",
  inUseConfirmationRequired: "AGENT_IN_USE_CONFIRMATION_REQUIRED",
  notRunnable: "AGENT_NOT_RUNNABLE",
  projectUnavailable: "AGENT_PROJECT_UNAVAILABLE",
} as const;

export const AGENT_EVENT_TYPES = {
  created: "AgentCreated",
  updated: "AgentUpdated",
  copied: "AgentCopied",
  enabled: "AgentEnabled",
  disabled: "AgentDisabled",
  deleted: "AgentDeleted",
  snapshotCreated: "AgentSnapshotCreated",
} as const;

export const agentIdSchema = z.uuid();
export const agentLifecycleSchema = z.enum(AGENT_LIFECYCLES);

export type AgentLifecycle = z.infer<typeof agentLifecycleSchema>;

const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(AGENT_NAME_MAX_LENGTH)
  .regex(/^[^\p{Cc}]+$/u);
const roleDescriptionSchema = z.string().max(AGENT_ROLE_MAX_LENGTH);
const instructionsSchema = z.string().max(AGENT_INSTRUCTIONS_MAX_LENGTH);
const runtimeIdSchema = z.string().trim().min(1).max(AGENT_RUNTIME_ID_MAX_LENGTH);
const modelSchema = z.string().trim().min(1).max(AGENT_MODEL_MAX_LENGTH);
const outputFormatSchema = z.string().trim().min(1).max(AGENT_OUTPUT_FORMAT_MAX_LENGTH);

export const agentLimitsSchema = z.strictObject({ outputFormat: outputFormatSchema.optional() });

export type AgentLimits = z.infer<typeof agentLimitsSchema>;

export const agentConfigSchema = z.strictObject({
  agentId: agentIdSchema,
  name: nameSchema,
  roleDescription: roleDescriptionSchema,
  instructions: instructionsSchema,
  runtimeId: runtimeIdSchema,
  model: modelSchema.optional(),
  defaultProjectId: z.uuid().optional(),
  limits: agentLimitsSchema.optional(),
  lifecycle: agentLifecycleSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type AgentConfig = z.infer<typeof agentConfigSchema>;

export const agentSnapshotSchema = z.strictObject({
  snapshotId: z.uuid(),
  agentId: agentIdSchema,
  createdAt: z.iso.datetime(),
  lifecycle: z.enum(["created", "immutable"]),
  name: nameSchema,
  roleDescription: roleDescriptionSchema,
  instructions: instructionsSchema,
  runtimeId: runtimeIdSchema,
  model: modelSchema.optional(),
  defaultProjectId: z.uuid().optional(),
  limits: agentLimitsSchema.optional(),
  runtimeEvidence: z.array(evidenceRefSchema),
});

export type AgentSnapshot = z.infer<typeof agentSnapshotSchema>;

/** `agent.create` payload (CreateAgentInput). A new agent is saved as `draft` or `active`. */
export const createAgentInputSchema = z.strictObject({
  name: nameSchema,
  roleDescription: roleDescriptionSchema,
  instructions: instructionsSchema,
  runtimeId: runtimeIdSchema,
  model: modelSchema.optional(),
  defaultProjectId: z.uuid().optional(),
  limits: agentLimitsSchema.optional(),
  lifecycle: z.enum(AGENT_CREATE_LIFECYCLES),
});

export type CreateAgentInput = z.infer<typeof createAgentInputSchema>;

/**
 * Editable fields. `null` clears an optional field. Lifecycle is not editable here: it changes
 * only through agent.enable / agent.disable / agent.delete.
 */
export const agentChangesSchema = z
  .strictObject({
    name: nameSchema,
    roleDescription: roleDescriptionSchema,
    instructions: instructionsSchema,
    runtimeId: runtimeIdSchema,
    model: modelSchema.nullable(),
    defaultProjectId: z.uuid().nullable(),
    limits: agentLimitsSchema.nullable(),
  })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, { message: "changes must not be empty" });

export type AgentChanges = z.infer<typeof agentChangesSchema>;

/** `agent.update` payload (UpdateAgentInput); a stale `expectedUpdatedAt` is a conflict, nothing is written. */
export const updateAgentInputSchema = z.strictObject({
  agentId: agentIdSchema,
  expectedUpdatedAt: z.iso.datetime(),
  changes: agentChangesSchema,
});

export type UpdateAgentInput = z.infer<typeof updateAgentInputSchema>;

/** `agent.copy`: the copy is a new `draft`; without `name` a "(bản sao)" suffix is generated. */
export const copyAgentInputSchema = z.strictObject({
  agentId: agentIdSchema,
  name: nameSchema.optional(),
});

export type CopyAgentInput = z.infer<typeof copyAgentInputSchema>;

/** Payload of `agent.enable` and `agent.disable`. */
export const agentTargetInputSchema = z.strictObject({ agentId: agentIdSchema });

export type AgentTargetInput = z.infer<typeof agentTargetInputSchema>;

/** `agent.delete` (logical). Deleting an `active` agent needs `confirm: true` (AG-006). */
export const deleteAgentInputSchema = z.strictObject({
  agentId: agentIdSchema,
  confirm: z.boolean().optional(),
});

export type DeleteAgentInput = z.infer<typeof deleteAgentInputSchema>;

export const agentCompatibilityRequestSchema = z.strictObject({
  agentId: agentIdSchema,
  runtimeId: runtimeIdSchema,
  requiredCapabilities: z
    .strictObject({
      start: z.boolean().optional(),
      output: z.boolean().optional(),
      stop: z.boolean().optional(),
    })
    .refine((required) => Object.values(required).some((value) => value === true), {
      message: "at least one capability must be required",
    }),
});

export type AgentCompatibilityRequest = z.infer<typeof agentCompatibilityRequestSchema>;

export const agentCompatibilityResultSchema = z.strictObject({
  compatible: z.enum(["compatible", "incompatible", "unknown"]),
  runtimeId: runtimeIdSchema,
  evidence: z.array(evidenceRefSchema),
  /** Human-readable explanation of the verdict (what is unsupported or unverified). */
  reason: z.string(),
});

export type AgentCompatibilityResult = z.infer<typeof agentCompatibilityResultSchema>;

export const agentListQuerySchema = z.strictObject({
  lifecycle: agentLifecycleSchema.optional(),
  q: z.string().trim().min(1).max(AGENT_SEARCH_MAX_LENGTH).optional(),
});

export type AgentListQuery = z.infer<typeof agentListQuerySchema>;

export const agentListSchema = z.object({ agents: z.array(agentConfigSchema) });

export type AgentList = z.infer<typeof agentListSchema>;

export const agentSnapshotListSchema = z.object({ snapshots: z.array(agentSnapshotSchema) });

export type AgentSnapshotList = z.infer<typeof agentSnapshotListSchema>;
