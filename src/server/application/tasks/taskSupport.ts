import { TASK_EVENT_SOURCE } from "../../../shared/contracts/index.js";
import type { CommandFailure } from "../commands.js";
import type { Tx } from "../unitOfWork.js";

export type TaskOutcome<D> = { ok: true; data: D } | CommandFailure;

export function taskFailure(code: string, message: string, entityId?: string): CommandFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      source: TASK_EVENT_SOURCE,
      retryable: false,
      ...(entityId === undefined ? {} : { entityId }),
    },
  };
}

/** What every use case needs from its caller: a clock and the correlation id of the user intent. */
export type TaskEventContext = { now(): string; correlationId: string };

export type TaskEventPayload = Record<string, string | number | boolean | string[] | null>;

/** Appends an owner event inside the open transaction. Payloads carry ids/titles/counts, never descriptions. */
export function appendTaskEvent(
  tx: Tx,
  ctx: TaskEventContext,
  taskId: string,
  eventType: string,
  payload: TaskEventPayload,
) {
  return tx.appendEvent({
    entityType: "task",
    entityId: taskId,
    eventType,
    occurredAt: ctx.now(),
    source: TASK_EVENT_SOURCE,
    correlationId: ctx.correlationId,
    payload,
  });
}
