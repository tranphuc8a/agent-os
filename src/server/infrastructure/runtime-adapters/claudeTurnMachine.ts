import type { SessionLifecycle } from "../../../shared/contracts/index.js";
import type { NormalizedRuntimeEvent, RuntimeErrorCode } from "../process/index.js";

export type TurnPhase = "waiting" | "running" | "failed";

export type OutputDraft = {
  outputType: "stdout" | "stderr" | "state" | "error";
  text?: string;
  state?: SessionLifecycle;
  errorCode?: string;
};

export type RuntimeFailureCode = RuntimeErrorCode | "budget_exceeded" | "process_crashed" | "process_exited";

/**
 * `error` outputs carry the lower-case runtime code; the `state: failed` that follows carries the
 * upper-case session failure code (what ends up as the session's failureCode).
 */
export const SESSION_FAILURE_CODES: Readonly<Record<RuntimeFailureCode, string>> = {
  authentication_failed: "RUNTIME_AUTHENTICATION_FAILED",
  api_error: "RUNTIME_API_ERROR",
  runtime_error: "RUNTIME_ERROR",
  budget_exceeded: "RUNTIME_BUDGET_EXCEEDED",
  process_crashed: "RUNTIME_PROCESS_CRASHED",
  process_exited: "RUNTIME_PROCESS_EXITED",
};

/** Counts only (never names, paths or hook output): enough to see which customizations a session loaded. */
export type InitObservation = {
  model?: string;
  runtimeVersion?: string;
  toolCount: number;
  mcpServerCount: number;
  slashCommandCount: number;
  skillCount: number;
  pluginCount: number;
  agentCount: number;
};

export type ResultObservation = { isError: boolean; totalCostUsd?: number; errorCode?: RuntimeFailureCode };

export type TurnStep = {
  drafts: OutputDraft[];
  init?: InitObservation;
  result?: ResultObservation;
  /** Set when this step moved the session to `failed`: the process must be stopped, the session cannot go on. */
  failure?: RuntimeFailureCode;
};

const NO_STEP: TurnStep = { drafts: [] };

function failureCodeOf(event: Extract<NormalizedRuntimeEvent, { kind: "result" }>): RuntimeFailureCode {
  if (event.subtype !== undefined && event.subtype.startsWith("error_max_budget")) return "budget_exceeded";
  return event.errorCode ?? "runtime_error";
}

/**
 * The turn state machine of one Claude Code stream-json session, driven only by structured events
 * (never by what the text says): `waiting` (idle, may receive a message), `running` (a turn is in
 * progress) and the terminal `failed`. It turns parser events into the RuntimeOutputEvent drafts
 * the session supervisor persists; hook, MCP, tool and unknown events produce nothing.
 */
export class ClaudeTurnMachine {
  private current: TurnPhase;
  private readonly reportedErrors = new Set<string>();

  /** `running` when a first prompt was sent at start, `waiting` otherwise. */
  constructor(initial: Exclude<TurnPhase, "failed">) {
    this.current = initial;
  }

  get phase(): TurnPhase {
    return this.current;
  }

  /** Drafts for the moment the stream opens: a session started without a prompt is idle right away. */
  openingDrafts(): OutputDraft[] {
    return this.current === "waiting" ? [{ outputType: "state", state: "waiting" }] : [];
  }

  /** A message was accepted for delivery: only possible while waiting. */
  beginTurn(): OutputDraft | undefined {
    if (this.current !== "waiting") return undefined;
    this.current = "running";
    this.reportedErrors.clear();
    return { outputType: "state", state: "running" };
  }

  consume(event: NormalizedRuntimeEvent): TurnStep {
    if (this.current === "failed") {
      return event.kind === "session_init" ? initStep(event) : NO_STEP;
    }
    switch (event.kind) {
      case "session_init":
        return initStep(event);
      case "assistant_message": {
        if (event.errorCode !== undefined) return { drafts: this.errorDrafts(event.errorCode) };
        return event.text.length === 0 ? NO_STEP : { drafts: [{ outputType: "stdout", text: event.text }] };
      }
      case "result": {
        const observation: ResultObservation = {
          isError: event.isError,
          ...(event.totalCostUsd === undefined ? {} : { totalCostUsd: event.totalCostUsd }),
          ...(event.isError ? { errorCode: failureCodeOf(event) } : {}),
        };
        if (!event.isError) {
          if (this.current === "waiting") return { drafts: [], result: observation };
          this.current = "waiting";
          return { drafts: [{ outputType: "state", state: "waiting" }], result: observation };
        }
        const code = failureCodeOf(event);
        return { ...this.failDrafts(code), result: observation };
      }
      default:
        return NO_STEP;
    }
  }

  /** The process ended or broke without a result: the session is failed with that cause. Idempotent. */
  fail(code: RuntimeFailureCode): TurnStep {
    return this.current === "failed" ? NO_STEP : this.failDrafts(code);
  }

  private errorDrafts(code: RuntimeFailureCode): OutputDraft[] {
    if (this.reportedErrors.has(code)) return [];
    this.reportedErrors.add(code);
    return [{ outputType: "error", errorCode: code }];
  }

  private failDrafts(code: RuntimeFailureCode): TurnStep {
    this.current = "failed";
    return {
      drafts: [
        ...this.errorDrafts(code),
        { outputType: "state", state: "failed", errorCode: SESSION_FAILURE_CODES[code] },
      ],
      failure: code,
    };
  }
}

export function initObservationOf(event: Extract<NormalizedRuntimeEvent, { kind: "session_init" }>): InitObservation {
  return {
    ...(event.model === undefined ? {} : { model: event.model }),
    ...(event.runtimeVersion === undefined ? {} : { runtimeVersion: event.runtimeVersion }),
    toolCount: event.toolCount,
    mcpServerCount: event.mcpServerCount,
    slashCommandCount: event.slashCommandCount,
    skillCount: event.skillCount,
    pluginCount: event.pluginCount,
    agentCount: event.agentCount,
  };
}

function initStep(event: Extract<NormalizedRuntimeEvent, { kind: "session_init" }>): TurnStep {
  return { drafts: [], init: initObservationOf(event) };
}
