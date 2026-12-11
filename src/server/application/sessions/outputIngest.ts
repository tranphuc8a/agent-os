import {
  SESSION_ERROR_CODES,
  SESSION_EVENT_TYPES,
  SESSION_OUTPUT_TRUNCATED_NOTICE,
  type RuntimeOutputEvent,
  type SessionOutputLine,
} from "../../../shared/contracts/index.js";
import { isRuntimeReportableState } from "../../domain/sessions/lifecycle.js";
import { planOutputLine, type OutputBudgetLimits, type OutputBudgetState } from "../../domain/sessions/outputBudget.js";
import { buildOutputPreview } from "../../domain/sessions/outputPreview.js";
import {
  findSession,
  hasOutputEvent,
  insertOutputLine,
  saveOutputCounters,
  type StoredSession,
} from "../../infrastructure/sqlite/sessionRepository.js";
import type { Tx } from "../unitOfWork.js";
import {
  appendSessionEvent,
  applySessionTransition,
  runtimeEvidence,
  type SessionEventContext,
} from "./sessionSupport.js";

/** Duplicate detection that lives as long as the session's stream (the database UNIQUE key is the backstop). */
export type IngestMemory = {
  seen: Set<string>;
  lastSequence: number | undefined;
  /** Why a stop was asked, while one is in flight: a `stopped` the runtime reports meanwhile carries it (it is not a natural end). */
  stopReason: string | undefined;
};

export const newIngestMemory = (): IngestMemory => ({ seen: new Set(), lastSequence: undefined, stopReason: undefined });

const MAX_REMEMBERED_EVENT_IDS = 50_000;

const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function lineText(event: RuntimeOutputEvent): string {
  const { text, state, errorCode } = event.payload;
  if (text !== undefined) return text;
  return (event.outputType === "state" ? state : errorCode) ?? "";
}

export type IngestResult = { session: StoredSession; linesStored: number; duplicates: number };

/**
 * Applies one batch of runtime output events inside the caller's transaction, in order:
 * duplicates (same eventId, or a non-increasing runtime sequence) are skipped; every other event becomes one
 * output line within the session's output budget; ONLY an event of type `state` whose payload names a state
 * the runtime may report moves the lifecycle (text is never read for meaning). Contiguous stored lines are
 * announced with one SessionOutputAppended event; lifecycle changes get their own event, in stream order.
 */
export function ingestRuntimeEvents(
  tx: Tx,
  ctx: SessionEventContext,
  sessionId: string,
  events: readonly RuntimeOutputEvent[],
  memory: IngestMemory,
  limits: OutputBudgetLimits,
): IngestResult | undefined {
  let session = findSession(tx.db, sessionId);
  if (session === undefined) return undefined;
  let budget: OutputBudgetState = { usedBytes: session.outputBytes, truncated: session.outputTruncated };
  let cursor = session.outputCursor;
  let run: SessionOutputLine[] = [];
  let stored = 0;
  let duplicates = 0;

  const flushRun = (): void => {
    if (run.length === 0) return;
    const payload = buildOutputPreview(sessionId, run);
    appendSessionEvent(tx, ctx, sessionId, SESSION_EVENT_TYPES.outputAppended, payload, payload.toSequence);
    run = [];
  };
  const store = (line: Omit<SessionOutputLine, "sequence"> & { eventId: string }): void => {
    cursor += 1;
    insertOutputLine(tx.db, {
      sessionId,
      sequence: cursor,
      eventId: line.eventId,
      outputType: line.outputType,
      text: line.text,
      occurredAt: line.occurredAt,
      truncated: line.truncated === true,
    });
    run.push({
      sequence: cursor,
      outputType: line.outputType,
      text: line.text,
      occurredAt: line.occurredAt,
      ...(line.truncated === true ? { truncated: true } : {}),
    });
    stored += 1;
  };

  for (const event of events) {
    const outOfOrder =
      event.sequence !== undefined && memory.lastSequence !== undefined && event.sequence <= memory.lastSequence;
    if (outOfOrder || memory.seen.has(event.eventId) || hasOutputEvent(tx.db, sessionId, event.eventId)) {
      duplicates += 1;
      continue;
    }
    memory.seen.add(event.eventId);
    if (event.sequence !== undefined) memory.lastSequence = event.sequence;

    const decision = planOutputLine(budget, lineText(event), limits);
    budget = decision.state;
    if (decision.kind === "store") {
      store({
        eventId: event.eventId,
        outputType: event.outputType,
        text: decision.text,
        occurredAt: event.occurredAt,
        truncated: decision.truncated,
      });
    } else if (decision.kind === "marker") {
      store({
        eventId: `truncated:${sessionId}`,
        outputType: "state",
        text: SESSION_OUTPUT_TRUNCATED_NOTICE,
        occurredAt: ctx.now(),
        truncated: true,
      });
    }

    const requested = event.outputType === "state" ? event.payload.state : undefined;
    if (requested !== undefined && isRuntimeReportableState(requested) && requested !== session.lifecycle) {
      flushRun();
      const reported = event.payload.errorCode;
      const reasonCode =
        requested === "failed"
          ? reported !== undefined && SAFE_CODE.test(reported)
            ? reported
            : SESSION_ERROR_CODES.runtimeFailed
          : requested === "stopped"
            ? memory.stopReason
            : undefined;
      const moved = applySessionTransition(tx, ctx, session, {
        to: requested,
        evidence: [runtimeEvidence(event.occurredAt, event.eventId)],
        ...(reasonCode === undefined ? {} : { reasonCode }),
      });
      if (moved !== undefined) session = moved;
    }
  }
  flushRun();
  for (const oldest of memory.seen) {
    if (memory.seen.size <= MAX_REMEMBERED_EVENT_IDS) break;
    memory.seen.delete(oldest);
  }

  if (stored > 0 || duplicates < events.length) {
    saveOutputCounters(tx.db, sessionId, {
      outputCursor: cursor,
      outputBytes: budget.usedBytes,
      outputTruncated: budget.truncated,
      activityAt: ctx.now(),
    });
  }
  const latest = findSession(tx.db, sessionId);
  return { session: latest ?? session, linesStored: stored, duplicates };
}
