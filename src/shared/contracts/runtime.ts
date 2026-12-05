import { z } from "zod";
import { evidenceRefSchema } from "./envelope.js";

export const RUNTIME_DISCOVER = "runtime.discover";
export const RUNTIME_REGISTER = "runtime.register";
export const RUNTIME_PROBE = "runtime.probe";
/** User-triggered, costs real model usage: runs one minimal session and records what the backend observed. */
export const RUNTIME_VERIFY_CAPABILITIES = "runtime.verifyCapabilities";
/** Read operation: served by GET /api/runtimes/:runtimeId/capabilities (no side effect, no commandId). */
export const RUNTIME_CAPABILITIES = "runtime.capabilities";

export const RUNTIMES_PATH = "/api/runtimes";

export const RUNTIME_EVENT_SOURCE = "runtime.manager";
/** `source` of the verified evidence that `runtime.verifyCapabilities` records for what its session observed. */
export const RUNTIME_VERIFY_EVIDENCE_SOURCE = "runtime.verify";

export const RUNTIME_KINDS = ["claude-code", "gemini-cli", "antigravity-cli"] as const;
export const runtimeKindSchema = z.enum(RUNTIME_KINDS);

export type RuntimeKind = z.infer<typeof runtimeKindSchema>;

export const RUNTIME_LIFECYCLES = [
  "unregistered",
  "registered",
  "discovered",
  "ready",
  "unready",
  "not_installed",
  "authentication_required",
  "unknown",
  "error",
  "disabled",
] as const;

export const runtimeLifecycleSchema = z.enum(RUNTIME_LIFECYCLES);

export type RuntimeLifecycle = z.infer<typeof runtimeLifecycleSchema>;

export const CAPABILITY_NAMES = ["start", "output", "stop"] as const;
export const capabilityNameSchema = z.enum(CAPABILITY_NAMES);

export type CapabilityName = z.infer<typeof capabilityNameSchema>;

export const capabilityStateSchema = z.enum(["supported", "unsupported", "unknown"]);

export type CapabilityState = z.infer<typeof capabilityStateSchema>;

/** Stable ErrorEnvelope.code / reason code values owned by MOD-01. Payload shape errors are VALIDATION_FAILED (400). */
export const RUNTIME_ERROR_CODES = {
  notFound: "RUNTIME_NOT_FOUND",
  notInstalled: "RUNTIME_NOT_INSTALLED",
  pathNotFound: "RUNTIME_PATH_NOT_FOUND",
  pathNotAbsolute: "RUNTIME_PATH_NOT_ABSOLUTE",
  pathNotFile: "RUNTIME_PATH_NOT_FILE",
  pathNotAllowed: "RUNTIME_PATH_NOT_ALLOWED",
  shimUnsupported: "RUNTIME_SHIM_UNSUPPORTED",
  accessDenied: "RUNTIME_ACCESS_DENIED",
  authRequired: "RUNTIME_AUTH_REQUIRED",
  probeFailed: "RUNTIME_PROBE_FAILED",
  capabilityUnknown: "RUNTIME_CAPABILITY_UNKNOWN",
  capabilityUnsupported: "RUNTIME_CAPABILITY_UNSUPPORTED",
  eventConflict: "RUNTIME_EVENT_CONFLICT",
  evidenceRequired: "RUNTIME_EVIDENCE_REQUIRED",
  reprobeRequired: "RUNTIME_REPROBE_REQUIRED",
  verificationInProgress: "RUNTIME_VERIFICATION_IN_PROGRESS",
  verificationFailed: "RUNTIME_VERIFICATION_FAILED",
} as const;

export const RUNTIME_EVENT_TYPES = {
  discovered: "RuntimeDiscovered",
  registered: "RuntimeRegistered",
  probed: "RuntimeProbed",
  lifecycleChanged: "RuntimeLifecycleChanged",
  capabilityRecorded: "RuntimeCapabilityRecorded",
  executableChanged: "RuntimeExecutableChanged",
} as const;

export const RUNTIME_PATH_MAX_LENGTH = 4096;

export const runtimeIdSchema = z.uuid();

/** Why a runtime is not `ready`, with the next step for the user (RM-006). */
export const runtimeReasonSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  nextAction: z.string().optional(),
});

export type RuntimeReason = z.infer<typeof runtimeReasonSchema>;

export const authenticationStateSchema = z.enum(["valid", "required", "expired", "unknown"]);

export type AuthenticationState = z.infer<typeof authenticationStateSchema>;

export const runtimeDescriptorSchema = z.strictObject({
  runtimeId: runtimeIdSchema,
  kind: runtimeKindSchema,
  name: z.string(),
  executablePath: z.string().optional(),
  installedVersion: z.string().optional(),
  lifecycle: runtimeLifecycleSchema,
  source: z.enum(["discovered", "manual"]),
  checkedAt: z.iso.datetime(),
  reason: runtimeReasonSchema.optional(),
  evidence: z.array(evidenceRefSchema),
});

export type RuntimeDescriptor = z.infer<typeof runtimeDescriptorSchema>;

export const runtimeProbeSchema = z.strictObject({
  runtimeId: runtimeIdSchema,
  lifecycle: runtimeLifecycleSchema,
  executablePath: z.string().optional(),
  installedVersion: z.string().optional(),
  authenticationState: authenticationStateSchema,
  checkedAt: z.iso.datetime(),
  reason: runtimeReasonSchema.optional(),
  evidence: z.array(evidenceRefSchema),
});

export type RuntimeProbe = z.infer<typeof runtimeProbeSchema>;

export const capabilityReportSchema = z.strictObject({
  runtimeId: runtimeIdSchema,
  checkedAt: z.iso.datetime(),
  capabilities: z.strictObject({
    start: capabilityStateSchema,
    output: capabilityStateSchema,
    stop: capabilityStateSchema,
  }),
  evidence: z.array(evidenceRefSchema),
});

export type CapabilityReport = z.infer<typeof capabilityReportSchema>;

/** `runtime.discover`: scan the host PATH for the given kinds (all kinds when omitted). */
export const discoverRuntimesInputSchema = z.strictObject({
  kinds: z.array(runtimeKindSchema).min(1).max(RUNTIME_KINDS.length).optional(),
});

export type DiscoverRuntimesInput = z.infer<typeof discoverRuntimesInputSchema>;

/**
 * `runtime.register`: the browser names a kind and an absolute path. The path is checked against
 * the kind's executable-name allow-list before anything touches the filesystem; it is never run
 * unless it passes (and only with fixed arguments chosen by the backend).
 */
export const registerRuntimeInputSchema = z.strictObject({
  kind: runtimeKindSchema,
  executablePath: z
    .string()
    .min(1)
    .max(RUNTIME_PATH_MAX_LENGTH)
    .refine((value) => !value.includes("\0"), { message: "path must not contain NUL" }),
});

export type RegisterRuntimeInput = z.infer<typeof registerRuntimeInputSchema>;

export const probeRuntimeInputSchema = z.strictObject({ runtimeId: runtimeIdSchema });

export type ProbeRuntimeInput = z.infer<typeof probeRuntimeInputSchema>;

/**
 * `runtime.verifyCapabilities`: the browser must explicitly accept that a real (paid) model session
 * will run; `acknowledgeCost` is the literal `true`, so a missing or false value is VALIDATION_FAILED.
 */
export const verifyRuntimeCapabilitiesInputSchema = z.strictObject({
  runtimeId: runtimeIdSchema,
  acknowledgeCost: z.literal(true),
});

export type VerifyRuntimeCapabilitiesInput = z.infer<typeof verifyRuntimeCapabilitiesInputSchema>;

export const runtimeVerificationSchema = z.strictObject({
  runtimeId: runtimeIdSchema,
  lifecycle: runtimeLifecycleSchema,
  checkedAt: z.iso.datetime(),
  /** State of every capability after this run (a capability that was not observed keeps its earlier state). */
  capabilities: z.strictObject({
    start: capabilityStateSchema,
    output: capabilityStateSchema,
    stop: capabilityStateSchema,
  }),
  /** The capabilities this run observed and recorded as `supported`. */
  observed: z.array(capabilityNameSchema),
  /** Estimated cost of the verification session (`total_cost_usd` reported by the runtime), when it reported one. */
  costUsd: z.number().nonnegative().optional(),
  reason: runtimeReasonSchema.optional(),
});

export type RuntimeVerification = z.infer<typeof runtimeVerificationSchema>;

export const runtimeListSchema = z.object({ runtimes: z.array(runtimeDescriptorSchema) });

export type RuntimeList = z.infer<typeof runtimeListSchema>;

export const runtimeDiscoveryResultSchema = runtimeListSchema;

export type RuntimeDiscoveryResult = RuntimeList;

/**
 * Internal input of recordCapabilityEvidence (no browser command): `supported` and `unsupported`
 * need at least one verified EvidenceRef; `unknown` may carry none.
 */
export const capabilityEvidenceInputSchema = z.strictObject({
  runtimeId: runtimeIdSchema,
  capability: capabilityNameSchema,
  state: capabilityStateSchema,
  observedAt: z.iso.datetime(),
  evidence: z.array(evidenceRefSchema).max(20),
  note: z.string().max(500).optional(),
});

export type CapabilityEvidenceInput = z.infer<typeof capabilityEvidenceInputSchema>;
