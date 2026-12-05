import { CAPABILITY_NAMES, RUNTIME_EVENT_TYPES, type CapabilityName } from "../../../shared/contracts/index.js";
import {
  insertCapabilityEvidence,
  latestCapabilities,
  type StoredRuntime,
} from "../../infrastructure/sqlite/runtimeRepository.js";
import type { Tx } from "../unitOfWork.js";
import { appendRuntimeEvent, type RuntimeEventContext } from "./runtimeSupport.js";

const LEGACY_PIN_FIELDS = 4;

/**
 * Whether `next` is a different file from the one `previous` pinned. No previous pin proves nothing (the first
 * probe); a pin from before the change time joined the identity (four fields) is compared on those four, so
 * upgrading the pin format is not mistaken for a replaced file.
 */
export function executableChanged(previous: string | null, next: string): boolean {
  if (previous === null || previous === next) return false;
  const before = previous.split(":");
  if (before.length === LEGACY_PIN_FIELDS) return before.join(":") !== next.split(":").slice(0, LEGACY_PIN_FIELDS).join(":");
  return true;
}

export const EXECUTABLE_CHANGED_NOTE = "Tệp thực thi đã thay đổi; bằng chứng đã ghi cho tệp cũ không còn áp dụng.";

/**
 * A runtime whose executable was replaced keeps none of the evidence recorded for the old file: for each
 * capability that read `supported` or `unsupported`, an `unknown` observation is appended (the old rows stay,
 * the table is append-only) and one `RuntimeExecutableChanged` event says which capabilities were dropped.
 * Nothing changes when the pin is new, equal or only a format upgrade. Runs in the caller's transaction, before
 * the lifecycle is resolved against the capability states.
 */
export function dropEvidenceOfChangedExecutable(
  tx: Tx,
  ctx: RuntimeEventContext,
  runtime: StoredRuntime,
  nextIdentity: string,
): CapabilityName[] {
  if (!executableChanged(runtime.executableIdentity, nextIdentity)) return [];
  const { states } = latestCapabilities(tx.db, runtime.runtimeId);
  const dropped = CAPABILITY_NAMES.filter((capability) => states[capability] !== "unknown");
  if (dropped.length === 0) return [];
  const event = appendRuntimeEvent(tx, ctx, runtime.runtimeId, RUNTIME_EVENT_TYPES.executableChanged, {
    capabilities: dropped,
  });
  const newest = tx.db
    .prepare("SELECT MAX(observed_at) AS at FROM capability_evidence WHERE runtime_id = ?")
    .get(runtime.runtimeId) as { at: string | null };
  const now = ctx.now();
  const observedAt = newest.at !== null && newest.at > now ? newest.at : now;
  for (const capability of dropped) {
    insertCapabilityEvidence(tx.db, {
      runtimeId: runtime.runtimeId,
      capability,
      state: "unknown",
      evidence: [],
      note: EXECUTABLE_CHANGED_NOTE,
      observedAt,
      eventId: event.eventId,
      correlationId: ctx.correlationId,
    });
  }
  return dropped;
}
