import type { z } from "zod";
import {
  fail,
  ok,
  OPERATION_NAME_PATTERN,
  type ApiResult,
  type ErrorEnvelope,
  type EvidenceRef,
} from "../../shared/contracts/index.js";
import { payloadHashOf } from "./canonicalJson.js";
import { findCommand, saveCommand } from "../infrastructure/sqlite/commandRepository.js";
import type { Db } from "../infrastructure/sqlite/database.js";
import type { StoredEvent } from "../infrastructure/sqlite/eventJournal.js";
import { withTransaction, type Tx, type UnitOfWorkDeps } from "./unitOfWork.js";

/** What a handler knows about the request it serves. */
export type CommandContext = {
  readonly operation: string;
  readonly commandId: string;
  /** Put this on every event the handler appends (contracts: one correlationId per user intent). */
  readonly correlationId: string;
  /** Current time as a UTC ISO-8601 string (use for `occurredAt`). */
  now(): string;
};

/** Typed domain failure; the framework adds the request's correlationId. Stored and replayed as 'failed'. */
export type CommandFailure = { ok: false; error: Omit<ErrorEnvelope, "correlationId"> };

/**
 * Successful handler result.
 * - `evidence` omitted: evidence is derived from the events appended in this transaction (one
 *   verified EvidenceRef per event, source = the event's owner `source`). A handler that appended
 *   no event must then fail (the command is rolled back with INTERNAL_ERROR), because `ok: true`
 *   needs committed owner state evidence.
 * - `evidence: [...]`: used verbatim; `evidence: []` is the explicit "no evidence" declaration.
 */
export type CommandSuccess<D> = { ok?: true; data: D; evidence?: EvidenceRef[] };

export type CommandOutcome<D> = CommandSuccess<D> | CommandFailure;

/** What `prepare` may use: read access to committed state and the request identity. */
export type PrepareContext = {
  readonly db: Db;
  readonly commandId: string;
  readonly correlationId: string;
};

export type CommandDefinition<P extends z.ZodType, D, Pre = undefined> = {
  /** `<area>.<verb>`, matches OPERATION_NAME_PATTERN. */
  name: string;
  /** Use z.strictObject: unknown payload fields are rejected, not ignored. */
  payloadSchema: P;
  /**
   * Runs inside the unit of work. Must be synchronous and may only change state through `tx`
   * (events via `tx.appendEvent`). Throwing rolls everything back and nothing is stored.
   */
  handler: (tx: Tx, payload: z.infer<P>, ctx: CommandContext, prepared: Pre) => CommandOutcome<D>;
  /**
   * Optional asynchronous observation made BEFORE the unit of work (for example running a fixed
   * local CLI check), because handlers are synchronous. It must not change state; it never runs for
   * a replayed commandId; its result is handed to `handler`. Failures it can expect must be encoded
   * in its result; a throw is answered as INTERNAL_ERROR with nothing stored.
   */
  prepare?: (payload: z.infer<P>, context: PrepareContext) => Promise<Pre>;
};

/** Type-erased registry entry. `handle` receives a payload already validated by `payloadSchema`. */
export type Command = {
  readonly name: string;
  readonly payloadSchema: z.ZodType;
  handle(tx: Tx, validatedPayload: unknown, ctx: CommandContext, prepared?: unknown): CommandOutcome<unknown>;
  prepare?(validatedPayload: unknown, context: PrepareContext): Promise<unknown>;
};

export function defineCommand<P extends z.ZodType, D, Pre = undefined>(
  definition: CommandDefinition<P, D, Pre>,
): Command {
  if (!OPERATION_NAME_PATTERN.test(definition.name)) {
    throw new Error(`invalid command name: ${definition.name}`);
  }
  const { prepare } = definition;
  return {
    name: definition.name,
    payloadSchema: definition.payloadSchema,
    // Safe: the executor only calls handle() with data that parsed under payloadSchema.
    handle: (tx, payload, ctx, prepared) => definition.handler(tx, payload as z.infer<P>, ctx, prepared as Pre),
    ...(prepare === undefined
      ? {}
      : { prepare: (payload: unknown, context: PrepareContext) => prepare(payload as z.infer<P>, context) }),
  };
}

/** Explicit allow-list of commands reachable through POST /api/commands/:operation. */
export class CommandRegistry {
  private readonly byName = new Map<string, Command>();

  constructor(commands: readonly Command[]) {
    for (const command of commands) {
      if (this.byName.has(command.name)) throw new Error(`duplicate command: ${command.name}`);
      this.byName.set(command.name, command);
    }
  }

  get(name: string): Command | undefined {
    return OPERATION_NAME_PATTERN.test(name) ? this.byName.get(name) : undefined;
  }

  names(): string[] {
    return [...this.byName.keys()];
  }
}

export type CommandRequest = {
  commandId: string;
  correlationId: string;
  /** Already validated against the command's payloadSchema. */
  payload: unknown;
  /** Result of the command's `prepare` (absent when it has none or the commandId is a replay). */
  prepared?: unknown;
};

export type ExecutionOutcome = {
  result: ApiResult<unknown>;
  /** True when the stored result of an earlier execution was returned (no handler call). */
  replayed: boolean;
  /** correlationId of the execution that produced `result` (the original one on replay). */
  correlationId: string;
};

const COMMANDS_SOURCE = "commands";

/** A handler broke the framework contract (bug, not a domain failure): rolled back, answered as 500. */
export class InvalidCommandResultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidCommandResultError";
  }
}

function evidenceFrom(events: readonly StoredEvent[]): EvidenceRef[] {
  return events.map((event) => ({
    source: event.source,
    occurredAt: event.occurredAt,
    eventId: event.eventId,
    status: "verified" as const,
  }));
}

/** JSON round trip, so the first response equals exactly what is stored and later replayed. */
function normalize(result: ApiResult<unknown>): ApiResult<unknown> {
  const json = JSON.stringify(result);
  return JSON.parse(json) as ApiResult<unknown>;
}

/**
 * Idempotent execution of one command in ONE unit of work (contracts.md "Correlation, idempotency
 * and ordering", "Transaction and publication rules"):
 * known commandId + same operation + same payload -> stored result, no handler, no events; known
 * commandId + other operation OR different payload (sha256 of the canonical JSON; rows recorded
 * before migration 2 have no hash and skip this comparison) -> COMMAND_ID_REUSED, nothing
 * executed or stored; otherwise handler + command row commit
 * together and events are published after commit. Exceptions roll back and propagate.
 */
export function executeCommand(
  deps: UnitOfWorkDeps,
  command: Command,
  request: CommandRequest,
  clock: () => number = Date.now,
): ExecutionOutcome {
  const { commandId, correlationId } = request;
  const payloadHash = payloadHashOf(request.payload);
  const reused = (message: string): ExecutionOutcome => ({
    result: fail({
      code: "COMMAND_ID_REUSED",
      message,
      source: COMMANDS_SOURCE,
      retryable: false,
      correlationId,
    }),
    replayed: false,
    correlationId,
  });
  return withTransaction(deps, (tx): ExecutionOutcome => {
    const existing = findCommand(tx.db, commandId);
    if (existing !== undefined) {
      if (existing.operation !== command.name) {
        return reused("This commandId was already used for a different operation");
      }
      if (existing.payloadHash !== "" && existing.payloadHash !== payloadHash) {
        return reused("This commandId was already used with different content");
      }
      return {
        result: existing.result as ApiResult<unknown>,
        replayed: true,
        correlationId: existing.correlationId,
      };
    }

    const appended: StoredEvent[] = [];
    const recordingTx: Tx = {
      db: tx.db,
      appendEvent: (event) => {
        const stored = tx.appendEvent(event);
        appended.push(stored);
        return stored;
      },
    };
    const now = () => new Date(clock()).toISOString();
    const outcome = command.handle(
      recordingTx,
      request.payload,
      { operation: command.name, commandId, correlationId, now },
      request.prepared,
    );

    let result: ApiResult<unknown>;
    if (outcome.ok === false) {
      result = fail({ ...outcome.error, correlationId });
    } else {
      const evidence = outcome.evidence ?? evidenceFrom(appended);
      if (outcome.evidence === undefined && evidence.length === 0) {
        throw new InvalidCommandResultError(
          `${command.name}: ok result without evidence; append an event or return evidence: [] explicitly`,
        );
      }
      result = ok(outcome.data, evidence);
    }
    const stored = normalize(result);
    saveCommand(tx.db, {
      commandId,
      operation: command.name,
      correlationId,
      status: stored.ok ? "completed" : "failed",
      payloadHash,
      result: stored,
      createdAt: now(),
    });
    return { result: stored, replayed: false, correlationId };
  });
}
