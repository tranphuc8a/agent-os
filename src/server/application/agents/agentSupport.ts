import type { CommandFailure } from "../commands.js";
import type { Tx } from "../unitOfWork.js";

export const AGENT_EVENT_SOURCE = "agents.registry";

export type AgentOutcome<D> = { ok: true; data: D } | CommandFailure;

export function agentFailure(code: string, message: string, entityId?: string): CommandFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      source: AGENT_EVENT_SOURCE,
      retryable: false,
      ...(entityId === undefined ? {} : { entityId }),
    },
  };
}

export type AgentEventContext = { now(): string; correlationId: string };

/** Appends an owner event inside the open transaction. Payloads carry ids/names only, never instructions. */
export function appendAgentEvent(
  tx: Tx,
  ctx: AgentEventContext,
  entityType: "agent" | "agentSnapshot",
  entityId: string,
  eventType: string,
  payload: Record<string, string | string[]>,
): void {
  tx.appendEvent({
    entityType,
    entityId,
    eventType,
    occurredAt: ctx.now(),
    source: AGENT_EVENT_SOURCE,
    correlationId: ctx.correlationId,
    payload,
  });
}
