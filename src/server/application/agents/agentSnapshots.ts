import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AGENT_ERROR_CODES,
  AGENT_EVENT_TYPES,
  evidenceRefSchema,
  type AgentSnapshot,
  type EvidenceRef,
} from "../../../shared/contracts/index.js";
import { snapshotOf } from "../../domain/agents/agentRules.js";
import { findAgent, insertSnapshot } from "../../infrastructure/sqlite/agentRepository.js";
import type { Tx } from "../unitOfWork.js";
import {
  agentFailure,
  appendAgentEvent,
  type AgentEventContext,
  type AgentOutcome,
} from "./agentSupport.js";

const evidenceListSchema = z.array(evidenceRefSchema);

/**
 * Captures the agent's configuration as it is right now plus the runtime evidence that authorized
 * the start. For MOD-05/MOD-07: call it inside their own transaction (`tx`) when a session/run
 * starts, so snapshot, event and the start record commit together. Only an `active` agent can be
 * captured. The row is immutable (database triggers), so later edits never change it.
 * `runtimeEvidence` is stored as supplied: this module does not decide whether it is sufficient.
 */
export function createAgentSnapshot(
  tx: Tx,
  input: { agentId: string; runtimeEvidence: EvidenceRef[] },
  ctx: AgentEventContext,
): AgentOutcome<AgentSnapshot> {
  const runtimeEvidence = evidenceListSchema.parse(input.runtimeEvidence);
  const agent = findAgent(tx.db, input.agentId);
  if (agent === undefined) {
    return agentFailure(AGENT_ERROR_CODES.notFound, "Agent not found", input.agentId);
  }
  if (agent.lifecycle !== "active") {
    return agentFailure(
      AGENT_ERROR_CODES.notRunnable,
      `An agent that is ${agent.lifecycle} cannot start a new session or run`,
      agent.agentId,
    );
  }
  const snapshot = snapshotOf(agent, randomUUID(), ctx.now(), runtimeEvidence);
  insertSnapshot(tx.db, snapshot);
  appendAgentEvent(tx, ctx, "agentSnapshot", snapshot.snapshotId, AGENT_EVENT_TYPES.snapshotCreated, {
    snapshotId: snapshot.snapshotId,
    agentId: snapshot.agentId,
    name: snapshot.name,
  });
  return { ok: true, data: snapshot };
}
