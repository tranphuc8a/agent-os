import type { SessionLifecycle } from "../../../shared/contracts/index.js";

/**
 * contracts.md "Shared lifecycle state and transition map" for Session. `disconnected` and
 * `unknown` are MOD-16 recovery projections, never lifecycle values.
 */
const SESSION_TRANSITIONS: Readonly<Record<SessionLifecycle, readonly SessionLifecycle[]>> = {
  creating: ["running", "waiting", "failed", "cancelled", "stopped"],
  running: ["waiting", "stopped", "failed", "cancelled"],
  waiting: ["running", "stopped", "failed", "cancelled"],
  stopped: ["archived"],
  failed: ["archived"],
  cancelled: ["archived"],
  archived: [],
};

export function canTransitionSession(from: SessionLifecycle, to: SessionLifecycle): boolean {
  return SESSION_TRANSITIONS[from].includes(to);
}

/** A session with (or about to have) a runtime process: the only lifecycles that can be stopped. */
export function isLiveLifecycle(lifecycle: SessionLifecycle): boolean {
  return lifecycle === "running" || lifecycle === "waiting";
}

/** Lifecycles where a runtime process may still exist or be starting (restart recovery must settle them). */
export function isUnsettledLifecycle(lifecycle: SessionLifecycle): boolean {
  return lifecycle === "creating" || isLiveLifecycle(lifecycle);
}

export function isArchivableLifecycle(lifecycle: SessionLifecycle): boolean {
  return canTransitionSession(lifecycle, "archived");
}

/** The lifecycles a runtime `state` output event may request; `creating` and `archived` are owner-only. */
const RUNTIME_REPORTABLE: readonly SessionLifecycle[] = ["running", "waiting", "stopped", "failed", "cancelled"];

export function isRuntimeReportableState(state: SessionLifecycle): boolean {
  return RUNTIME_REPORTABLE.includes(state);
}
