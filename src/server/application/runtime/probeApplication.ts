import { RUNTIME_EVENT_TYPES } from "../../../shared/contracts/index.js";
import {
  deriveProbeBase,
  resolveLifecycle,
  type LifecycleResolution,
  type ProbeBase,
  type ProbeObservation,
} from "../../domain/runtime/lifecycle.js";
import { latestCapabilities, type StoredRuntime } from "../../infrastructure/sqlite/runtimeRepository.js";
import type { Tx } from "../unitOfWork.js";
import { dropEvidenceOfChangedExecutable } from "./executableChange.js";
import { commitRuntimeChange, type RuntimeEventContext } from "./runtimeSupport.js";

export type AppliedProbe = { stored: StoredRuntime; base: ProbeBase; resolved: LifecycleResolution };

/**
 * Commits one probe observation inside the caller's transaction: the new probe base (path, login,
 * version), the lifecycle resolved against the capability evidence already stored, the primary
 * RuntimeProbed event, the runtime_checks row and RuntimeLifecycleChanged when the lifecycle moved.
 */
export function applyProbeObservation(
  tx: Tx,
  ctx: RuntimeEventContext,
  runtime: StoredRuntime,
  observation: ProbeObservation,
  observedAt: string,
  /** `identity`: the file that was actually probed; it becomes the pin. Omit when the probe did not run a file. */
  pin: { identity?: string } = {},
): AppliedProbe {
  if (pin.identity !== undefined) dropEvidenceOfChangedExecutable(tx, ctx, runtime, pin.identity);
  const base = deriveProbeBase(runtime.source, observation);
  const resolved = resolveLifecycle(base, latestCapabilities(tx.db, runtime.runtimeId).states);
  const ran = observation.cli?.execution === "ok";
  const stored = commitRuntimeChange(tx, ctx, {
    before: runtime,
    after: {
      ...runtime,
      executableIdentity: pin.identity ?? runtime.executableIdentity,
      installedVersion: ran ? (observation.cli?.version ?? null) : runtime.installedVersion,
      lifecycle: resolved.lifecycle,
      authenticationState: base.authenticationState,
      probeState: base.state,
      reason: resolved.reason ?? null,
      checkedAt: observedAt,
    },
    checkType: "probe",
    eventType: RUNTIME_EVENT_TYPES.probed,
    eventPayload: {
      lifecycle: resolved.lifecycle,
      authenticationState: base.authenticationState,
      ...(ran && observation.cli?.version !== undefined ? { installedVersion: observation.cli.version } : {}),
      ...(resolved.reason === undefined ? {} : { reasonCode: resolved.reason.code }),
    },
  });
  return { stored, base, resolved };
}
