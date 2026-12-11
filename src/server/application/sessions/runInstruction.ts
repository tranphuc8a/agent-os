import { SessionPortError } from "./runtimePort.js";
import type { Db } from "../../infrastructure/sqlite/database.js";
import { findSession } from "../../infrastructure/sqlite/sessionRepository.js";
import type { SessionInstructionPort } from "../orchestration/schedulerPorts.js";
import { ownerEvidence } from "./sessionSupport.js";
import type { SessionSupervisor } from "./sessionSupervisor.js";

/**
 * MOD-05's implementation of the port an instruction reaches a session through: the same `send` as `session.continue`
 * (only a `waiting` session with a live runtime handle takes input). `capability` reports what MOD-01 has verified
 * about the runtime's ability to take input; MOD-01 verifies `start`, `output` and `stop` only, so this is `unknown`
 * until a `send` capability exists there: fail-closed, nothing is ever sent on an assumption.
 */
export function createRunSessionInstruction(deps: { db: Db; supervisor: SessionSupervisor }): SessionInstructionPort {
  return {
    capability: () => "unknown",
    deliver: async (sessionId, message) => {
      const session = findSession(deps.db, sessionId);
      if (session === undefined) return { kind: "not_accepting", code: "SESSION_NOT_FOUND" };
      if (session.lifecycle !== "waiting" || !deps.supervisor.hasLive(sessionId)) {
        return { kind: "not_accepting", code: session.lifecycle === "waiting" ? "SESSION_NOT_LIVE" : "SESSION_NOT_WAITING" };
      }
      try {
        await deps.supervisor.send(sessionId, message);
        return { kind: "sent", evidence: [ownerEvidence(new Date().toISOString())] };
      } catch (error) {
        if (error instanceof SessionPortError) return { kind: "failed", code: error.code, evidence: [ownerEvidence(new Date().toISOString())] };
        return { kind: "unknown" };
      }
    },
  };
}
