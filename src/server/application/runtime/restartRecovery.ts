import { randomUUID } from "node:crypto";
import { RUNTIME_ERROR_CODES, RUNTIME_EVENT_TYPES } from "../../../shared/contracts/index.js";
import { listRuntimes, type StoredRuntime } from "../../infrastructure/sqlite/runtimeRepository.js";
import { withTransaction, type UnitOfWorkDeps } from "../unitOfWork.js";
import { commitRuntimeChange } from "./runtimeSupport.js";

/**
 * After a restart no runtime may keep claiming `ready` (design §6: re-probe before claiming
 * ready). This only rewrites state; it never runs a CLI. The user's next runtime.probe decides again.
 */
export function demoteReadyRuntimesAfterRestart(deps: UnitOfWorkDeps, clock: () => number = Date.now): number {
  const ready = listRuntimes(deps.db).filter((runtime) => runtime.lifecycle === "ready");
  if (ready.length === 0) return 0;
  const correlationId = randomUUID();
  const now = () => new Date(clock()).toISOString();
  withTransaction(deps, (tx) => {
    for (const before of ready) {
      const after: Omit<StoredRuntime, "evidence"> = {
        ...before,
        lifecycle: "unknown",
        probeState: null,
        reason: {
          code: RUNTIME_ERROR_CODES.reprobeRequired,
          message: "The application restarted; the runtime has not been checked since.",
          nextAction: "Run the check again.",
        },
        checkedAt: now(),
      };
      commitRuntimeChange(tx, { now, correlationId }, {
        before,
        after,
        checkType: "restart",
        eventType: RUNTIME_EVENT_TYPES.lifecycleChanged,
        eventPayload: { from: before.lifecycle, to: "unknown", reasonCode: RUNTIME_ERROR_CODES.reprobeRequired },
      });
    }
  });
  return ready.length;
}
