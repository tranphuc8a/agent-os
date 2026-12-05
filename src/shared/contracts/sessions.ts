import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";

/** MOD-05 owns these fields (docs/design/modules/05-session-terminal.md §3); types only, no commands or routes yet. */
export const sessionIdSchema = z.uuid();

export type SessionId = z.infer<typeof sessionIdSchema>;

export const SESSION_LIFECYCLES = [
  "creating",
  "running",
  "waiting",
  "stopped",
  "failed",
  "cancelled",
  "archived",
] as const;

export const sessionLifecycleSchema = z.enum(SESSION_LIFECYCLES);

export const startSessionInputSchema = z.strictObject({
  sessionId: sessionIdSchema,
  runtimeId: z.string().min(1),
  agentId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  runId: z.string().min(1).optional(),
  correlationId: z.uuid(),
});

export type StartSessionInput = z.infer<typeof startSessionInputSchema>;

export const runtimeSessionHandleSchema = z.strictObject({
  sessionId: sessionIdSchema,
  runtimeId: z.string().min(1),
  nativeHandleId: z.string().min(1),
  createdAt: z.iso.datetime(),
  evidence: z.array(evidenceRefSchema),
});

export type RuntimeSessionHandle = z.infer<typeof runtimeSessionHandleSchema>;

export const RUNTIME_OUTPUT_TYPES = ["stdout", "stderr", "state", "error"] as const;

export const runtimeOutputEventSchema = z.strictObject({
  sessionId: sessionIdSchema,
  eventId: z.string().min(1),
  occurredAt: z.iso.datetime(),
  outputType: z.enum(RUNTIME_OUTPUT_TYPES),
  sequence: z.number().int().nonnegative().optional(),
  payload: z.strictObject({
    text: z.string().optional(),
    state: sessionLifecycleSchema.optional(),
    errorCode: z.string().optional(),
  }),
});

export type RuntimeOutputEvent = z.infer<typeof runtimeOutputEventSchema>;

export const STOP_SESSION_REASONS = ["user_stop", "run_stop", "runtime_error", "shutdown"] as const;

export const stopSessionInputSchema = z.strictObject({
  handle: runtimeSessionHandleSchema,
  reason: z.enum(STOP_SESSION_REASONS),
  correlationId: z.uuid(),
});

export type StopSessionInput = z.infer<typeof stopSessionInputSchema>;

export const runtimeStopResultSchema = z.strictObject({
  handle: runtimeSessionHandleSchema,
  lifecycle: z.enum(["stopped", "failed", "unknown"]),
  stoppedAt: z.iso.datetime().optional(),
  evidence: z.array(evidenceRefSchema),
});

export type RuntimeStopResult = z.infer<typeof runtimeStopResultSchema>;
