export const MAX_TEXT_CHARS = 64 * 1024;
export const MAX_INVALID_PREVIEW_CHARS = 200;
const MAX_NAME_CHARS = 120;
const MAX_ERROR_MESSAGE_CHARS = 500;
const MAX_MODEL_USAGE_ENTRIES = 8;

export type RuntimeErrorCode = "authentication_failed" | "api_error" | "runtime_error";

type EventBase = {
  /** The runtime's own `uuid` for the source line, when it has one (usable for dedupe). */
  readonly eventId?: string;
  readonly sessionId?: string;
};

export type TokenUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
};

export type ModelUsageSummary = TokenUsage & {
  readonly model: string;
  readonly costUsd: number;
};

export type NormalizedRuntimeEvent =
  | (EventBase & {
      readonly kind: "session_init";
      readonly model?: string;
      readonly cwd?: string;
      readonly permissionMode?: string;
      readonly runtimeVersion?: string;
      readonly toolCount: number;
      readonly mcpServerCount: number;
      readonly slashCommandCount: number;
      readonly skillCount: number;
      readonly pluginCount: number;
      readonly agentCount: number;
    })
  | (EventBase & { readonly kind: "text_delta"; readonly text: string; readonly truncated: boolean })
  | (EventBase & {
      readonly kind: "assistant_message";
      readonly text: string;
      readonly truncated: boolean;
      readonly model?: string;
      readonly isApiError: boolean;
      readonly errorCode?: RuntimeErrorCode;
    })
  | (EventBase & {
      readonly kind: "tool_use";
      readonly toolName: string;
      readonly toolUseId?: string;
    })
  | (EventBase & {
      readonly kind: "result";
      readonly subtype?: string;
      readonly isError: boolean;
      readonly terminalReason?: string;
      readonly errorCode?: RuntimeErrorCode;
      readonly errorMessage?: string;
      readonly durationMs?: number;
      readonly totalCostUsd?: number;
      readonly numTurns?: number;
      readonly usage?: TokenUsage;
      readonly modelUsage: readonly ModelUsageSummary[];
    })
  | (EventBase & {
      readonly kind: "rate_limit";
      readonly status?: string;
      readonly rateLimitType?: string;
    })
  | (EventBase & {
      readonly kind: "hook_event";
      readonly phase: "started" | "response";
      readonly hookName?: string;
      readonly hookEvent?: string;
      readonly outcome?: string;
      readonly exitCode?: number;
    })
  | (EventBase & { readonly kind: "unknown"; readonly type: string; readonly subtype?: string })
  | { readonly kind: "invalid"; readonly reason: InvalidReason; readonly preview: string };

export type InvalidReason = "not_json" | "not_an_object" | "line_truncated" | "too_deeply_nested";

export type ParseLineOptions = {
  /** The line reader cut the line at its size limit; it cannot be valid JSON. */
  readonly truncated?: boolean;
};

type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, maxChars: number = MAX_NAME_CHARS): string | undefined {
  return typeof value === "string" && value.length > 0 ? value.slice(0, maxChars) : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function count(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function clip(value: string, maxChars: number): { text: string; truncated: boolean } {
  return value.length > maxChars
    ? { text: value.slice(0, maxChars), truncated: true }
    : { text: value, truncated: false };
}

function base(record: JsonRecord): EventBase {
  const eventId = str(record["uuid"]);
  const sessionId = str(record["session_id"]);
  return {
    ...(eventId === undefined ? {} : { eventId }),
    ...(sessionId === undefined ? {} : { sessionId }),
  };
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

function parseTokenUsage(value: unknown): TokenUsage | undefined {
  if (!isRecord(value)) return undefined;
  return {
    inputTokens: num(value["input_tokens"]) ?? 0,
    outputTokens: num(value["output_tokens"]) ?? 0,
    cacheCreationInputTokens: num(value["cache_creation_input_tokens"]) ?? 0,
    cacheReadInputTokens: num(value["cache_read_input_tokens"]) ?? 0,
  };
}

function parseModelUsage(value: unknown): ModelUsageSummary[] {
  if (!isRecord(value)) return [];
  const summaries: ModelUsageSummary[] = [];
  for (const [model, entry] of Object.entries(value).slice(0, MAX_MODEL_USAGE_ENTRIES)) {
    if (!isRecord(entry)) continue;
    summaries.push({
      model: model.slice(0, MAX_NAME_CHARS),
      inputTokens: num(entry["inputTokens"]) ?? 0,
      outputTokens: num(entry["outputTokens"]) ?? 0,
      cacheCreationInputTokens: num(entry["cacheCreationInputTokens"]) ?? 0,
      cacheReadInputTokens: num(entry["cacheReadInputTokens"]) ?? 0,
      costUsd: num(entry["costUSD"]) ?? 0,
    });
  }
  return summaries;
}

function parseSystem(record: JsonRecord): NormalizedRuntimeEvent[] {
  const subtype = str(record["subtype"]);
  switch (subtype) {
    case "init":
      return [
        {
          kind: "session_init",
          ...base(record),
          ...optional("model", str(record["model"])),
          ...optional("cwd", str(record["cwd"], 1024)),
          ...optional("permissionMode", str(record["permissionMode"])),
          ...optional("runtimeVersion", str(record["claude_code_version"])),
          toolCount: count(record["tools"]),
          mcpServerCount: count(record["mcp_servers"]),
          slashCommandCount: count(record["slash_commands"]),
          skillCount: count(record["skills"]),
          pluginCount: count(record["plugins"]),
          agentCount: count(record["agents"]),
        },
      ];
    case "hook_started":
    case "hook_response":
      return [
        {
          kind: "hook_event",
          ...base(record),
          phase: subtype === "hook_started" ? "started" : "response",
          ...optional("hookName", str(record["hook_name"])),
          ...optional("hookEvent", str(record["hook_event"])),
          ...optional("outcome", str(record["outcome"])),
          ...optional("exitCode", num(record["exit_code"])),
        },
      ];
    case "status":
      return [];
    default:
      return [{ kind: "unknown", ...base(record), type: "system", ...optional("subtype", subtype) }];
  }
}

function parseStreamEvent(record: JsonRecord): NormalizedRuntimeEvent[] {
  const event = record["event"];
  if (!isRecord(event) || event["type"] !== "content_block_delta") return [];
  const delta = event["delta"];
  if (!isRecord(delta) || delta["type"] !== "text_delta") return [];
  const text = delta["text"];
  if (typeof text !== "string" || text.length === 0) return [];
  return [{ kind: "text_delta", ...base(record), ...clip(text, MAX_TEXT_CHARS) }];
}

function parseAssistant(record: JsonRecord): NormalizedRuntimeEvent[] {
  const message = isRecord(record["message"]) ? record["message"] : {};
  const content: unknown[] = Array.isArray(message["content"]) ? (message["content"] as unknown[]) : [];
  const events: NormalizedRuntimeEvent[] = [];

  const texts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block["type"] === "text" && typeof block["text"] === "string") {
      texts.push(block["text"]);
    }
  }
  const error = str(record["error"]);
  const isApiError = record["is_api_error_message"] === true;
  const errorCode: RuntimeErrorCode | undefined =
    error === "authentication_failed" ? "authentication_failed" : isApiError ? "api_error" : undefined;
  if (texts.length > 0 || errorCode !== undefined) {
    events.push({
      kind: "assistant_message",
      ...base(record),
      ...clip(texts.join(""), MAX_TEXT_CHARS),
      ...optional("model", str(message["model"])),
      isApiError,
      ...optional("errorCode", errorCode),
    });
  }

  for (const block of content) {
    if (!isRecord(block) || block["type"] !== "tool_use") continue;
    const toolName = str(block["name"]);
    if (toolName === undefined) continue;
    events.push({
      kind: "tool_use",
      ...base(record),
      toolName,
      ...optional("toolUseId", str(block["id"])),
    });
  }
  return events;
}

function parseResult(record: JsonRecord): NormalizedRuntimeEvent[] {
  const isError = record["is_error"] === true;
  const terminalReason = str(record["terminal_reason"]);
  const subtype = str(record["subtype"]);
  const errorCode: RuntimeErrorCode | undefined = isError
    ? terminalReason === "api_error"
      ? "api_error"
      : "runtime_error"
    : undefined;
  const message = isError ? str(record["result"], MAX_ERROR_MESSAGE_CHARS) : undefined;
  return [
    {
      kind: "result",
      ...base(record),
      ...optional("subtype", subtype),
      isError,
      ...optional("terminalReason", terminalReason),
      ...optional("errorCode", errorCode),
      ...optional("errorMessage", message),
      ...optional("durationMs", num(record["duration_ms"])),
      ...optional("totalCostUsd", num(record["total_cost_usd"])),
      ...optional("numTurns", num(record["num_turns"])),
      ...optional("usage", parseTokenUsage(record["usage"])),
      modelUsage: parseModelUsage(record["modelUsage"]),
    },
  ];
}

function parseRateLimit(record: JsonRecord): NormalizedRuntimeEvent[] {
  const info = isRecord(record["rate_limit_info"]) ? record["rate_limit_info"] : {};
  return [
    {
      kind: "rate_limit",
      ...base(record),
      ...optional("status", str(info["status"])),
      ...optional("rateLimitType", str(info["rateLimitType"])),
    },
  ];
}

/** Real stream-json nests about a dozen levels; far more is an attempt to make `JSON.parse` burn CPU. */
export const MAX_JSON_NESTING = 32;
const NESTING_SCAN_MIN_CHARS = 2048;

/** Cheap O(n) pass (no allocation) that finds a nesting deeper than `max` before the line is parsed. */
function nestsDeeperThan(line: string, max: number): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charCodeAt(index);
    if (inString) {
      if (escaped) escaped = false;
      else if (char === 0x5c) escaped = true;
      else if (char === 0x22) inString = false;
      continue;
    }
    if (char === 0x22) inString = true;
    else if (char === 0x7b || char === 0x5b) {
      depth += 1;
      if (depth > max) return true;
    } else if (char === 0x7d || char === 0x5d) depth -= 1;
  }
  return false;
}

function invalid(reason: InvalidReason, line: string): NormalizedRuntimeEvent {
  return { kind: "invalid", reason, preview: line.trim().slice(0, MAX_INVALID_PREVIEW_CHARS) };
}

/**
 * Normalizes one line of `claude --output-format stream-json`. Pure and total: it never throws.
 * Returns no events for blank lines and for known events that carry nothing worth keeping.
 */
export function parseClaudeStreamLine(
  line: string,
  options: ParseLineOptions = {},
): NormalizedRuntimeEvent[] {
  if (options.truncated === true) return [invalid("line_truncated", line)];
  if (line.trim().length === 0) return [];
  if (line.length > NESTING_SCAN_MIN_CHARS && nestsDeeperThan(line, MAX_JSON_NESTING)) {
    return [invalid("too_deeply_nested", line)];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [invalid("not_json", line)];
  }
  if (!isRecord(parsed)) return [invalid("not_an_object", line)];

  switch (parsed["type"]) {
    case "system":
      return parseSystem(parsed);
    case "stream_event":
      return parseStreamEvent(parsed);
    case "assistant":
      return parseAssistant(parsed);
    case "result":
      return parseResult(parsed);
    case "rate_limit_event":
      return parseRateLimit(parsed);
    default: {
      const type = str(parsed["type"]) ?? "(none)";
      return [{ kind: "unknown", ...base(parsed), type, ...optional("subtype", str(parsed["subtype"])) }];
    }
  }
}

export interface ClaudeStreamParser {
  parseLine(line: string, options?: ParseLineOptions): NormalizedRuntimeEvent[];
}

/**
 * Stateful wrapper: once an `authentication_failed` assistant error was seen, the `result` error that ends
 * the same turn is reported as `authentication_failed` too (spike: both always appear together). The flag
 * belongs to one turn: every `result` ends it, so a later unrelated `api_error` result is never relabelled.
 */
export function createClaudeStreamParser(): ClaudeStreamParser {
  let sawAuthenticationFailure = false;
  return {
    parseLine(line, options) {
      return parseClaudeStreamLine(line, options).map((event) => {
        if (event.kind === "assistant_message" && event.errorCode === "authentication_failed") {
          sawAuthenticationFailure = true;
        }
        if (event.kind === "result") {
          const relabel = event.isError && sawAuthenticationFailure;
          sawAuthenticationFailure = false;
          if (relabel) return { ...event, errorCode: "authentication_failed" as const };
        }
        return event;
      });
    },
  };
}
