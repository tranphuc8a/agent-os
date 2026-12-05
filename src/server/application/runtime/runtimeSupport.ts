import { randomUUID } from "node:crypto";
import {
  RUNTIME_EVENT_SOURCE,
  RUNTIME_EVENT_TYPES,
  type EvidenceRef,
  type RuntimeDescriptor,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";
import {
  insertRuntime,
  insertRuntimeCheck,
  updateRuntime,
  type NewRuntimeCheck,
  type StoredRuntime,
} from "../../infrastructure/sqlite/runtimeRepository.js";
import type { StoredEvent } from "../../infrastructure/sqlite/eventJournal.js";
import type { CommandFailure } from "../commands.js";
import type { Tx } from "../unitOfWork.js";

export type RuntimeEventContext = { now(): string; correlationId: string };

export function runtimeFailure(code: string, message: string, entityId?: string, retryable = false): CommandFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      source: RUNTIME_EVENT_SOURCE,
      retryable,
      ...(entityId === undefined ? {} : { entityId }),
    },
  };
}

export function reasonToMessage(reason: RuntimeReason): string {
  return reason.nextAction === undefined ? reason.message : `${reason.message} ${reason.nextAction}`;
}

export function toDescriptor(runtime: StoredRuntime): RuntimeDescriptor {
  return {
    runtimeId: runtime.runtimeId,
    kind: runtime.kind,
    name: runtime.name,
    ...(runtime.executablePath === null ? {} : { executablePath: runtime.executablePath }),
    ...(runtime.installedVersion === null ? {} : { installedVersion: runtime.installedVersion }),
    lifecycle: runtime.lifecycle,
    source: runtime.source,
    checkedAt: runtime.checkedAt,
    ...(runtime.reason === null ? {} : { reason: runtime.reason }),
    evidence: runtime.evidence,
  };
}

export function evidenceOf(event: StoredEvent): EvidenceRef {
  return { source: event.source, occurredAt: event.occurredAt, eventId: event.eventId, status: "verified" };
}

export function appendRuntimeEvent(
  tx: Tx,
  ctx: RuntimeEventContext,
  runtimeId: string,
  eventType: string,
  payload: Record<string, unknown>,
): StoredEvent {
  return tx.appendEvent({
    entityType: "runtime",
    entityId: runtimeId,
    eventType,
    occurredAt: ctx.now(),
    source: RUNTIME_EVENT_SOURCE,
    correlationId: ctx.correlationId,
    payload: { runtimeId, ...payload },
  });
}

export type RuntimeChange = {
  /** Previously stored state; undefined for a runtime that did not exist. */
  before: StoredRuntime | undefined;
  /** New state; `evidence` is filled in from the primary event. */
  after: Omit<StoredRuntime, "evidence">;
  checkType: NewRuntimeCheck["checkType"];
  eventType: string;
  eventPayload: Record<string, unknown>;
};

/**
 * Persists one runtime state change inside the open transaction: primary event, runtimes row,
 * append-only runtime_checks row, and RuntimeLifecycleChanged when the lifecycle moved.
 */
export function commitRuntimeChange(tx: Tx, ctx: RuntimeEventContext, change: RuntimeChange): StoredRuntime {
  const { before, after } = change;
  const event = appendRuntimeEvent(tx, ctx, after.runtimeId, change.eventType, change.eventPayload);
  const stored: StoredRuntime = { ...after, evidence: [evidenceOf(event)] };
  if (before === undefined) insertRuntime(tx.db, stored);
  else updateRuntime(tx.db, stored);
  insertRuntimeCheck(tx.db, {
    checkId: randomUUID(),
    runtimeId: stored.runtimeId,
    checkType: change.checkType,
    fromLifecycle: before?.lifecycle ?? null,
    toLifecycle: stored.lifecycle,
    reason: stored.reason,
    installedVersion: stored.installedVersion,
    authenticationState: stored.authenticationState,
    eventId: event.eventId,
    correlationId: ctx.correlationId,
    checkedAt: stored.checkedAt,
  });
  if (
    before !== undefined &&
    before.lifecycle !== stored.lifecycle &&
    change.eventType !== RUNTIME_EVENT_TYPES.lifecycleChanged
  ) {
    appendRuntimeEvent(tx, ctx, stored.runtimeId, RUNTIME_EVENT_TYPES.lifecycleChanged, {
      from: before.lifecycle,
      to: stored.lifecycle,
      ...(stored.reason === null ? {} : { reasonCode: stored.reason.code }),
    });
  }
  return stored;
}
