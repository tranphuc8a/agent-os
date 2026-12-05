import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";

/** MOD-05 owns these fields (docs/design/modules/05-session-terminal.md §3). */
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

export type SessionLifecycle = z.infer<typeof sessionLifecycleSchema>;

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

/** Named operations of MOD-05 (keys of POST /api/commands/:operation). Reads are GET /api/sessions[...]. */
export const SESSION_START = "session.start";
export const SESSION_STOP = "session.stop";
export const SESSION_CONTINUE = "session.continue";
export const SESSION_RENAME = "session.rename";
export const SESSION_ARCHIVE = "session.archive";

export const SESSIONS_PATH = "/api/sessions";

/** Owner `source` of MOD-05 domain events and of evidence the session owner itself observed. */
export const SESSION_EVENT_SOURCE = "session-terminal";
/** `source` of evidence that came from a runtime (state output, start handle, stop result). */
export const SESSION_RUNTIME_EVIDENCE_SOURCE = "runtime.session";
/** `source` of the evidence written by the restart recovery (status `unknown`: nothing was verified). */
export const SESSION_RECOVERY_EVIDENCE_SOURCE = "session.recovery";

export const SESSION_PROMPT_MAX_LENGTH = 20_000;
export const SESSION_NAME_MAX_LENGTH = 120;

export const SESSION_LIST_DEFAULT_LIMIT = 50;
export const SESSION_LIST_MAX_LIMIT = 200;
export const SESSION_OUTPUT_PAGE_DEFAULT_LIMIT = 100;
export const SESSION_OUTPUT_PAGE_MAX_LIMIT = 500;
/** Text bytes (UTF-8) one output page may carry; at least one line is always returned. */
export const SESSION_OUTPUT_PAGE_MAX_BYTES = 256 * 1024;

/** Persisted output budget per session; later output is dropped after one `truncated` marker line. */
export const SESSION_OUTPUT_MAX_BYTES = 5 * 1024 * 1024;
/** One output line longer than this is cut and flagged `truncated`. */
export const SESSION_OUTPUT_LINE_MAX_BYTES = 32 * 1024;
export const SESSION_OUTPUT_TRUNCATED_NOTICE = "Output đã vượt giới hạn 5 MiB; phần sau không được lưu.";

/** SessionOutputAppended carries at most this many leading lines / text bytes; the rest is read through the API. */
export const SESSION_EVENT_PREVIEW_MAX_LINES = 20;
export const SESSION_EVENT_PREVIEW_MAX_BYTES = 16 * 1024;

export const SESSION_EVENT_TYPES = {
  created: "SessionCreated",
  lifecycleChanged: "SessionLifecycleChanged",
  outputAppended: "SessionOutputAppended",
  inputSent: "SessionInputSent",
  renamed: "SessionRenamed",
  archived: "SessionArchived",
} as const;

/** Stable ErrorEnvelope.code values owned by MOD-05 (design §6 plus the lookup/state codes). */
export const SESSION_ERROR_CODES = {
  startCapabilityUnknown: "SESSION_START_CAPABILITY_UNKNOWN",
  startCapabilityUnsupported: "SESSION_START_CAPABILITY_UNSUPPORTED",
  runtimeNotReady: "SESSION_RUNTIME_NOT_READY",
  startFailed: "SESSION_START_FAILED",
  stopFailed: "SESSION_STOP_FAILED",
  stopUnknown: "SESSION_STOP_UNKNOWN",
  resumeUnavailable: "SESSION_RESUME_UNAVAILABLE",
  archiveFailed: "SESSION_ARCHIVE_FAILED",
  linkInvalid: "SESSION_LINK_INVALID",
  workspaceBlocked: "SESSION_WORKSPACE_BLOCKED",
  notFound: "SESSION_NOT_FOUND",
  invalidTransition: "SESSION_INVALID_TRANSITION",
  notLive: "SESSION_NOT_LIVE",
  projectRequired: "SESSION_PROJECT_REQUIRED",
  streamEnded: "SESSION_STREAM_ENDED",
  backendRestarted: "SESSION_BACKEND_RESTARTED",
  runtimeFailed: "SESSION_RUNTIME_FAILED",
} as const;

export type SessionErrorCode = (typeof SESSION_ERROR_CODES)[keyof typeof SESSION_ERROR_CODES];

const entityIdSchema = z.uuid();

export const createSessionInputSchema = z.strictObject({
  runtimeId: z.string().min(1).max(200),
  agentId: entityIdSchema.optional(),
  projectId: entityIdSchema.optional(),
  taskId: entityIdSchema.optional(),
  runId: entityIdSchema.optional(),
});

export type CreateSessionInput = z.infer<typeof createSessionInputSchema>;

const promptSchema = z.string().min(1).max(SESSION_PROMPT_MAX_LENGTH);

/** `session.start` payload: CreateSessionInput plus the optional first prompt. */
export const startSessionPayloadSchema = createSessionInputSchema.extend({
  initialPrompt: promptSchema.optional(),
});

export type StartSessionPayload = z.infer<typeof startSessionPayloadSchema>;

export const stopSessionPayloadSchema = z.strictObject({ sessionId: sessionIdSchema });
export type StopSessionPayload = z.infer<typeof stopSessionPayloadSchema>;

export const continueSessionPayloadSchema = z.strictObject({
  sessionId: sessionIdSchema,
  message: promptSchema,
});
export type ContinueSessionPayload = z.infer<typeof continueSessionPayloadSchema>;

export const sessionNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(SESSION_NAME_MAX_LENGTH)
  .regex(/^[^\p{Cc}]+$/u);

export const renameSessionPayloadSchema = z.strictObject({
  sessionId: sessionIdSchema,
  name: sessionNameSchema,
});
export type RenameSessionPayload = z.infer<typeof renameSessionPayloadSchema>;

export const archiveSessionPayloadSchema = z.strictObject({ sessionId: sessionIdSchema });
export type ArchiveSessionPayload = z.infer<typeof archiveSessionPayloadSchema>;

/**
 * Session DTO (design §3). The native process id and every absolute path stay server-side:
 * nothing in this schema can carry them.
 */
export const sessionSchema = z.strictObject({
  sessionId: sessionIdSchema,
  lifecycle: sessionLifecycleSchema,
  runtimeId: z.string(),
  agentId: z.string().optional(),
  agentSnapshotId: z.string().optional(),
  projectId: z.string().optional(),
  taskId: z.string().optional(),
  runId: z.string().optional(),
  name: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  lastActivityAt: z.iso.datetime().optional(),
  /** Sequence of the newest stored output line (decimal string); absent while there is no output. */
  outputCursor: z.string().optional(),
  failureCode: z.string().optional(),
  evidence: z.array(evidenceRefSchema),
});

export type Session = z.infer<typeof sessionSchema>;

export const sessionListSchema = z.object({
  sessions: z.array(sessionSchema),
  nextCursor: z.string().optional(),
});

export type SessionList = z.infer<typeof sessionListSchema>;

export const sessionOutputLineSchema = z.strictObject({
  sequence: z.number().int().positive(),
  outputType: z.enum(RUNTIME_OUTPUT_TYPES),
  text: z.string(),
  occurredAt: z.iso.datetime(),
  truncated: z.boolean().optional(),
});

export type SessionOutputLine = z.infer<typeof sessionOutputLineSchema>;

export const sessionOutputPageSchema = z.object({
  lines: z.array(sessionOutputLineSchema),
  /** Present when more lines follow; pass it as `after`. */
  nextCursor: z.string().optional(),
});

export type SessionOutputPage = z.infer<typeof sessionOutputPageSchema>;

const decimal = (max: number) =>
  z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(max));

export const listSessionsQuerySchema = z.strictObject({
  projectId: entityIdSchema.optional(),
  taskId: entityIdSchema.optional(),
  lifecycle: sessionLifecycleSchema.optional(),
  limit: decimal(SESSION_LIST_MAX_LIMIT).pipe(z.number().min(1)).optional(),
  cursor: decimal(Number.MAX_SAFE_INTEGER).optional(),
});

export type ListSessionsQuery = z.infer<typeof listSessionsQuerySchema>;

export const sessionOutputQuerySchema = z.strictObject({
  after: decimal(Number.MAX_SAFE_INTEGER).optional(),
  limit: decimal(SESSION_OUTPUT_PAGE_MAX_LIMIT).pipe(z.number().min(1)).optional(),
});

export type SessionOutputQuery = z.infer<typeof sessionOutputQuerySchema>;

export const sessionOutputAppendedPayloadSchema = z.object({
  sessionId: sessionIdSchema,
  fromSequence: z.number().int().positive(),
  toSequence: z.number().int().positive(),
  lineCount: z.number().int().positive(),
  lines: z.array(sessionOutputLineSchema),
  /** True when `lines` holds fewer than `lineCount` lines; read the rest with GET .../output?after=. */
  linesOmitted: z.boolean(),
});

export type SessionOutputAppendedPayload = z.infer<typeof sessionOutputAppendedPayloadSchema>;
