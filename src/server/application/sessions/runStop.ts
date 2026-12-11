import type { Db } from "../../infrastructure/sqlite/database.js";
import { findSession } from "../../infrastructure/sqlite/sessionRepository.js";
import { isUnsettledLifecycle } from "../../domain/sessions/lifecycle.js";
import type { SessionStopPort, SessionStopResult } from "../orchestration/schedulerPorts.js";
import type { SessionSupervisor } from "./sessionSupervisor.js";

const unconfirmed = (code: string): SessionStopResult => ({ kind: "unconfirmed", code });

/**
 * MOD-05's implementation of the port a run stops a session through. It is the same supervisor stop and the same
 * `stopped` transition as `session.stop` (reason `run_stop` instead of `user_stop`): nothing is claimed unless the
 * runtime confirmed with verified evidence and the lifecycle was committed. A live session whose process the supervisor
 * does not hold (still starting, or lost) cannot be proven stopped, so it is `unconfirmed`.
 */
export function createRunSessionStop(deps: { db: Db; supervisor: SessionSupervisor }): SessionStopPort {
  return {
    stop: async (sessionId, correlationId) => {
      const session = findSession(deps.db, sessionId);
      if (session === undefined) return unconfirmed("SESSION_NOT_FOUND");
      if (!isUnsettledLifecycle(session.lifecycle)) return { kind: "ended" };
      if (session.lifecycle === "creating") return { kind: "waiting" };
      const result = await deps.supervisor.stopAndRecord(sessionId, "run_stop", correlationId);
      if (result === "stopped") return { kind: "stopped" };
      if (result === "not_live") {
        const again = findSession(deps.db, sessionId);
        return again !== undefined && !isUnsettledLifecycle(again.lifecycle) ? { kind: "ended" } : unconfirmed("SESSION_NOT_LIVE");
      }
      return unconfirmed("SESSION_STOP_UNCONFIRMED");
    },
  };
}
