import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createClaudeStreamParser,
  MAX_INVALID_PREVIEW_CHARS,
  MAX_TEXT_CHARS,
  parseClaudeStreamLine,
  type NormalizedRuntimeEvent,
} from "../../../../src/server/infrastructure/process/claudeStreamJson.js";

const fixturesDir = path.resolve(import.meta.dirname, "../../../fixtures");
const readLines = (name: string): string[] =>
  fs.readFileSync(path.join(fixturesDir, name), "utf8").split("\n").filter(Boolean);

const successLines = readLines("claude-stream-success.ndjson");
const authFailedLines = readLines("claude-stream-auth-failed.ndjson");

function find<K extends NormalizedRuntimeEvent["kind"]>(
  events: readonly NormalizedRuntimeEvent[],
  kind: K,
): Extract<NormalizedRuntimeEvent, { kind: K }> {
  const match = events.find((event) => event.kind === kind);
  if (match === undefined) throw new Error(`no ${kind} event`);
  return match as Extract<NormalizedRuntimeEvent, { kind: K }>;
}

describe("parseClaudeStreamLine on a real-shaped successful turn", () => {
  const events = successLines.flatMap((line) => parseClaudeStreamLine(line));

  it("maps the sequence to normalized kinds and drops noise", () => {
    expect(events.map((event) => event.kind)).toEqual([
      "hook_event",
      "hook_event",
      "session_init",
      "rate_limit",
      "text_delta",
      "text_delta",
      "assistant_message",
      "tool_use",
      "result",
    ]);
  });

  it("keeps only counts for init, not tools, servers or commands", () => {
    const init = find(events, "session_init");
    expect(init).toMatchObject({
      sessionId: "3f2b8c1e-5a47-4d0e-9b61-2c7e4a9d1f10",
      eventId: "aaaaaaaa-0000-4000-8000-000000000003",
      model: "claude-haiku-4-5",
      cwd: "/work/project",
      permissionMode: "dontAsk",
      runtimeVersion: "2.1.332",
      toolCount: 3,
      mcpServerCount: 1,
      slashCommandCount: 2,
      skillCount: 3,
      pluginCount: 1,
      agentCount: 1,
    });
    const serialized = JSON.stringify(init);
    expect(serialized).not.toContain("connected");
    expect(serialized).not.toContain("/home/someone");
    expect(serialized).not.toContain("interrupt_v1");
  });

  it("never carries hook output, stdout or stderr", () => {
    const hooks = events.filter((event) => event.kind === "hook_event");
    expect(hooks).toEqual([
      expect.objectContaining({ phase: "started", hookName: "SessionStart:startup", hookEvent: "SessionStart" }),
      expect.objectContaining({
        phase: "response",
        hookName: "SessionStart:startup",
        outcome: "success",
        exitCode: 0,
      }),
    ]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("SECRET-HOOK");
    expect(serialized).not.toContain("user data");
  });

  it("extracts text deltas and assistant text", () => {
    const deltas = events.filter((event) => event.kind === "text_delta").map((event) => event.text);
    expect(deltas).toEqual(["Hel", "lo"]);
    expect(find(events, "assistant_message")).toMatchObject({
      text: "Hello",
      truncated: false,
      model: "claude-haiku-4-5",
      isApiError: false,
    });
    expect(find(events, "assistant_message").errorCode).toBeUndefined();
  });

  it("reports the tool name without its input", () => {
    const tool = find(events, "tool_use");
    expect(tool).toMatchObject({ toolName: "Read", toolUseId: "toolu_01" });
    expect(JSON.stringify(tool)).not.toContain("very/long/input");
    expect(JSON.stringify(tool)).not.toContain("xxxxxxxx");
  });

  it("keeps only the level of a rate limit event", () => {
    const limit = find(events, "rate_limit");
    expect(limit).toMatchObject({ status: "allowed_warning", rateLimitType: "five_hour" });
    expect(limit).not.toHaveProperty("utilization");
    expect(JSON.stringify(limit)).not.toContain("1790000000");
  });

  it("summarizes the result with usage, cost and per-model usage", () => {
    expect(find(events, "result")).toEqual({
      kind: "result",
      eventId: "aaaaaaaa-0000-4000-8000-00000000000a",
      sessionId: "3f2b8c1e-5a47-4d0e-9b61-2c7e4a9d1f10",
      subtype: "success",
      isError: false,
      terminalReason: "completed",
      durationMs: 14000,
      totalCostUsd: 0.0043074,
      numTurns: 1,
      usage: {
        inputTokens: 2,
        outputTokens: 5,
        cacheCreationInputTokens: 17000,
        cacheReadInputTokens: 300,
      },
      modelUsage: [
        {
          model: "claude-haiku-4-5",
          inputTokens: 1173,
          outputTokens: 5,
          cacheCreationInputTokens: 17000,
          cacheReadInputTokens: 300,
          costUsd: 0.0043074,
        },
      ],
    });
  });
});

describe("authentication failure", () => {
  it("marks the assistant message and, statefully, the following result", () => {
    const parser = createClaudeStreamParser();
    const events = authFailedLines.flatMap((line) => parser.parseLine(line));
    expect(events.map((event) => event.kind)).toEqual(["session_init", "assistant_message", "result"]);
    expect(find(events, "assistant_message")).toMatchObject({
      errorCode: "authentication_failed",
      isApiError: true,
      model: "<synthetic>",
    });
    expect(find(events, "result")).toMatchObject({
      isError: true,
      terminalReason: "api_error",
      errorCode: "authentication_failed",
      errorMessage: "Not logged in · Please run /login",
      totalCostUsd: 0,
    });
  });

  it("the stateless parser only reports api_error for the bare result", () => {
    const events = authFailedLines.flatMap((line) => parseClaudeStreamLine(line));
    expect(find(events, "result").errorCode).toBe("api_error");
    expect(find(events, "assistant_message").errorCode).toBe("authentication_failed");
  });

  it("does not upgrade an unrelated error result", () => {
    const parser = createClaudeStreamParser();
    const [event] = parser.parseLine(
      JSON.stringify({ type: "result", is_error: true, subtype: "error_during_execution", num_turns: 0 }),
    );
    expect(event).toMatchObject({ kind: "result", errorCode: "runtime_error", subtype: "error_during_execution" });
  });

  it("each parser instance keeps its own state", () => {
    const first = createClaudeStreamParser();
    const second = createClaudeStreamParser();
    authFailedLines.forEach((line) => first.parseLine(line));
    const result = second.parseLine(authFailedLines[2] ?? "");
    expect(find(result, "result").errorCode).toBe("api_error");
  });
});

describe("authentication failure label belongs to one turn", () => {
  const authFailure = '{"type":"assistant","error":"authentication_failed","message":{"content":[]}}';
  const apiErrorResult = '{"type":"result","is_error":true,"terminal_reason":"api_error","result":"boom"}';

  it("relabels the result of the same turn", () => {
    const parser = createClaudeStreamParser();
    parser.parseLine(authFailure);
    expect(parser.parseLine(apiErrorResult)).toMatchObject([{ kind: "result", errorCode: "authentication_failed" }]);
  });

  it("does not relabel a later, unrelated api_error result", () => {
    const parser = createClaudeStreamParser();
    parser.parseLine(authFailure);
    parser.parseLine(apiErrorResult);
    expect(parser.parseLine(apiErrorResult)).toMatchObject([{ kind: "result", errorCode: "api_error" }]);
  });

  it("a successful result also ends the turn", () => {
    const parser = createClaudeStreamParser();
    parser.parseLine(authFailure);
    parser.parseLine('{"type":"result","is_error":false}');
    expect(parser.parseLine(apiErrorResult)).toMatchObject([{ kind: "result", errorCode: "api_error" }]);
  });
});

describe("robustness", () => {
  it("ignores blank lines", () => {
    expect(parseClaudeStreamLine("")).toEqual([]);
    expect(parseClaudeStreamLine("   \t")).toEqual([]);
  });

  it("reports non-JSON as a bounded invalid event instead of throwing", () => {
    const [event] = parseClaudeStreamLine(`Error: ${"x".repeat(5000)}`);
    expect(event).toMatchObject({ kind: "invalid", reason: "not_json" });
    expect(event?.kind === "invalid" ? event.preview.length : 0).toBe(MAX_INVALID_PREVIEW_CHARS);
  });

  it("reports JSON that is not an object", () => {
    expect(parseClaudeStreamLine("[1,2]")).toEqual([
      { kind: "invalid", reason: "not_an_object", preview: "[1,2]" },
    ]);
    expect(parseClaudeStreamLine("42")).toMatchObject([{ kind: "invalid", reason: "not_an_object" }]);
    expect(parseClaudeStreamLine("null")).toMatchObject([{ kind: "invalid", reason: "not_an_object" }]);
  });

  it("refuses a deeply nested line before parsing it, whatever its brackets are", () => {
    const hostile = [
      `${"[".repeat(100_000)}${"]".repeat(100_000)}`,
      `${'{"a":'.repeat(40_000)}1${"}".repeat(40_000)}`,
      `{"type":"result","x":${"[".repeat(100_000)}${"]".repeat(100_000)}}`,
    ];
    for (const line of hostile) {
      const started = performance.now();
      expect(parseClaudeStreamLine(line)).toMatchObject([{ kind: "invalid", reason: "too_deeply_nested" }]);
      expect(performance.now() - started).toBeLessThan(25);
    }
  });

  it("does not count brackets inside strings as nesting, and still reads a big flat event", () => {
    const text = `${"[{(".repeat(2000)}\\"${"]".repeat(2000)}`;
    const line = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
    expect(line.length).toBeGreaterThan(2048);
    expect(parseClaudeStreamLine(line)).toMatchObject([{ kind: "assistant_message" }]);
  });

  it("flags a line the reader truncated without trying to parse it", () => {
    expect(parseClaudeStreamLine('{"type":"result"', { truncated: true })).toMatchObject([
      { kind: "invalid", reason: "line_truncated" },
    ]);
  });

  it("keeps the type of unknown events and does not fail", () => {
    expect(parseClaudeStreamLine('{"type":"brand_new","subtype":"x","uuid":"u1","payload":{"a":1}}')).toEqual([
      { kind: "unknown", eventId: "u1", type: "brand_new", subtype: "x" },
    ]);
    expect(parseClaudeStreamLine('{"type":"system","subtype":"compact_boundary"}')).toEqual([
      { kind: "unknown", type: "system", subtype: "compact_boundary" },
    ]);
    expect(parseClaudeStreamLine("{}")).toEqual([{ kind: "unknown", type: "(none)" }]);
  });

  it("ignores stream events that are not text deltas", () => {
    for (const event of [
      { type: "message_start" },
      { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{" } },
      { type: "content_block_delta", delta: { type: "text_delta", text: "" } },
      "not-an-object",
    ]) {
      expect(parseClaudeStreamLine(JSON.stringify({ type: "stream_event", event }))).toEqual([]);
    }
  });

  it("clips very long text", () => {
    const [event] = parseClaudeStreamLine(
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "a".repeat(MAX_TEXT_CHARS + 10) }] },
      }),
    );
    expect(event).toMatchObject({ kind: "assistant_message", truncated: true });
    expect(event?.kind === "assistant_message" ? event.text.length : 0).toBe(MAX_TEXT_CHARS);
  });

  it("emits one tool_use per block and tolerates malformed content", () => {
    const events = parseClaudeStreamLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "rm -rf /" } },
            { type: "tool_use", name: "Edit" },
            { type: "tool_use" },
            "garbage",
            null,
          ],
        },
      }),
    );
    expect(events).toEqual([
      { kind: "tool_use", toolName: "Bash", toolUseId: "t1" },
      { kind: "tool_use", toolName: "Edit" },
    ]);
    expect(parseClaudeStreamLine('{"type":"assistant","message":"nope"}')).toEqual([]);
  });

  it("sanitizes numeric fields and caps per-model usage entries", () => {
    const modelUsage = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`model-${index}`, { inputTokens: -5, costUSD: "x" }]),
    );
    const [event] = parseClaudeStreamLine(
      JSON.stringify({
        type: "result",
        is_error: false,
        total_cost_usd: -1,
        duration_ms: "slow",
        usage: { input_tokens: "NaN", output_tokens: 7 },
        modelUsage,
      }),
    );
    if (event?.kind !== "result") throw new Error("expected result");
    expect(event.totalCostUsd).toBeUndefined();
    expect(event.durationMs).toBeUndefined();
    expect(event.usage).toEqual({
      inputTokens: 0,
      outputTokens: 7,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    });
    expect(event.modelUsage).toHaveLength(8);
    expect(event.modelUsage[0]).toMatchObject({ inputTokens: 0, costUsd: 0 });
  });

  it("is total over arbitrary garbage", () => {
    for (const line of ["{", "}", '{"type":', "\u0000\u0001", '"str"', "true", '{"type":{"a":1}}']) {
      expect(() => parseClaudeStreamLine(line)).not.toThrow();
    }
  });
});
