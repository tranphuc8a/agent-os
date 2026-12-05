import { z } from "zod";

export type EvidenceRef = {
  source: string;
  occurredAt: string;
  eventId?: string;
  status: "verified" | "pending" | "unknown";
  /** Counts and scope labels only (for example the stop coverage and survivors); never a path, command or secret. */
  detail?: string;
};

export type ErrorEnvelope = {
  code: string;
  message: string;
  source: string;
  entityId?: string;
  retryable: boolean;
  correlationId: string;
};

export type ApiRequest<T> = {
  commandId: string;
  correlationId: string;
  payload: T;
};

export type ApiResult<T> =
  | { ok: true; data: T; evidence: EvidenceRef[] }
  | { ok: false; error: ErrorEnvelope };

export const evidenceRefSchema = z.object({
  source: z.string(),
  occurredAt: z.iso.datetime(),
  eventId: z.string().min(1).optional(),
  status: z.enum(["verified", "pending", "unknown"]),
  detail: z.string().min(1).max(200).optional(),
}) satisfies z.ZodType<EvidenceRef>;

export const errorEnvelopeSchema = z.object({
  code: z.string(),
  message: z.string(),
  source: z.string(),
  entityId: z.uuid().optional(),
  retryable: z.boolean(),
  correlationId: z.uuid(),
}) satisfies z.ZodType<ErrorEnvelope>;

export function apiRequestSchema<P extends z.ZodType>(payload: P) {
  return z.strictObject({
    commandId: z.uuid(),
    correlationId: z.uuid(),
    payload,
  });
}

export function apiResultSchema<D extends z.ZodType>(data: D) {
  return z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      data,
      evidence: z.array(evidenceRefSchema),
    }),
    z.object({ ok: z.literal(false), error: errorEnvelopeSchema }),
  ]);
}

export function ok<T>(data: T, evidence: EvidenceRef[]): ApiResult<T> {
  return { ok: true, data, evidence };
}

export function fail(error: ErrorEnvelope): ApiResult<never> {
  return { ok: false, error };
}
