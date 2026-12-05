import { randomUUID } from "node:crypto";
import {
  capabilityEvidenceInputSchema,
  RUNTIME_ERROR_CODES,
  RUNTIME_EVENT_TYPES,
  type RuntimeLifecycle,
} from "../../../shared/contracts/index.js";
import { resolveLifecycle } from "../../domain/runtime/lifecycle.js";
import {
  findRuntime,
  insertCapabilityEvidence,
  insertRuntimeCheck,
  latestCapabilities,
  updateRuntime,
} from "../../infrastructure/sqlite/runtimeRepository.js";
import type { CommandOutcome } from "../commands.js";
import type { Tx } from "../unitOfWork.js";
import {
  appendRuntimeEvent,
  evidenceOf,
  runtimeFailure,
  type RuntimeEventContext,
} from "./runtimeSupport.js";

export type RecordedCapabilityEvidence = {
  evidenceId: number;
  runtimeId: string;
  lifecycle: RuntimeLifecycle;
};

/**
 * INTERNAL entry point for the modules that produce capability evidence (the MOD-05 session
 * runner, a smoke prober). There is deliberately no browser command for it: a browser must never
 * be able to claim a capability. Runs inside the caller's transaction.
 *
 * - `supported`/`unsupported` need at least one verified EvidenceRef (RM-003/004).
 * - An observation older than the newest one for that capability is refused, so late data never
 *   rolls the state backward.
 * - The lifecycle is re-resolved only when the last probe found a valid login; `ready` then needs
 *   start, output and stop all `supported`.
 */
export function recordCapabilityEvidence(
  tx: Tx,
  ctx: RuntimeEventContext,
  rawInput: unknown,
): CommandOutcome<RecordedCapabilityEvidence> {
  const parsed = capabilityEvidenceInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return runtimeFailure("VALIDATION_FAILED", "Invalid capability evidence input");
  }
  const input = parsed.data;
  const runtime = findRuntime(tx.db, input.runtimeId);
  if (runtime === undefined) {
    return runtimeFailure(RUNTIME_ERROR_CODES.notFound, "Runtime not found", input.runtimeId);
  }
  if (input.state !== "unknown" && !input.evidence.some((ref) => ref.status === "verified")) {
    return runtimeFailure(
      RUNTIME_ERROR_CODES.evidenceRequired,
      `A "${input.state}" result needs at least one verified evidence reference.`,
      input.runtimeId,
    );
  }
  const observedAt = new Date(input.observedAt).toISOString();
  const newest = tx.db
    .prepare("SELECT MAX(observed_at) AS at FROM capability_evidence WHERE runtime_id = ? AND capability = ?")
    .get(input.runtimeId, input.capability) as { at: string | null };
  if (newest.at !== null && newest.at > observedAt) {
    return runtimeFailure(
      RUNTIME_ERROR_CODES.eventConflict,
      "A newer observation already exists for this capability.",
      input.runtimeId,
    );
  }

  const event = appendRuntimeEvent(tx, ctx, input.runtimeId, RUNTIME_EVENT_TYPES.capabilityRecorded, {
    capability: input.capability,
    state: input.state,
    observedAt,
  });
  const evidenceId = insertCapabilityEvidence(tx.db, {
    runtimeId: input.runtimeId,
    capability: input.capability,
    state: input.state,
    evidence: input.evidence,
    note: input.note ?? null,
    observedAt,
    eventId: event.eventId,
    correlationId: ctx.correlationId,
  });

  let lifecycle = runtime.lifecycle;
  if (runtime.probeState === "authenticated") {
    const resolved = resolveLifecycle(
      { state: "authenticated", authenticationState: runtime.authenticationState },
      latestCapabilities(tx.db, input.runtimeId).states,
    );
    if (resolved.lifecycle !== runtime.lifecycle || resolved.reason?.code !== runtime.reason?.code) {
      lifecycle = resolved.lifecycle;
      const changed = { ...runtime, lifecycle, reason: resolved.reason ?? null, evidence: [evidenceOf(event)] };
      updateRuntime(tx.db, changed);
      insertRuntimeCheck(tx.db, {
        checkId: randomUUID(),
        runtimeId: runtime.runtimeId,
        checkType: "capability",
        fromLifecycle: runtime.lifecycle,
        toLifecycle: lifecycle,
        reason: changed.reason,
        installedVersion: runtime.installedVersion,
        authenticationState: runtime.authenticationState,
        eventId: event.eventId,
        correlationId: ctx.correlationId,
        checkedAt: ctx.now(),
      });
      if (lifecycle !== runtime.lifecycle) {
        appendRuntimeEvent(tx, ctx, runtime.runtimeId, RUNTIME_EVENT_TYPES.lifecycleChanged, {
          from: runtime.lifecycle,
          to: lifecycle,
          ...(resolved.reason === undefined ? {} : { reasonCode: resolved.reason.code }),
        });
      }
    }
  }
  return { data: { evidenceId, runtimeId: runtime.runtimeId, lifecycle } };
}
