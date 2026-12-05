import { describe, expect, it } from "vitest";
import { createClaudeStreamParser } from "../../../src/server/infrastructure/process/index.js";
import {
  ClaudeTurnMachine,
  SESSION_FAILURE_CODES,
  type TurnStep,
} from "../../../src/server/infrastructure/runtime-adapters/claudeTurnMachine.js";
import fs from "node:fs";
import path from "node:path";
import { FIXTURES_DIR } from "../../helpers/processKit.js";

function eventsOf(fixture: string) {
  const parser = createClaudeStreamParser();
  return fs
    .readFileSync(path.join(FIXTURES_DIR, fixture), "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => parser.parseLine(line));
}

const run = (machine: ClaudeTurnMachine, fixture: string): TurnStep[] =>
  eventsOf(fixture).map((event) => machine.consume(event));
const draftsOf = (steps: TurnStep[]) => steps.flatMap((step) => step.drafts);

describe("ClaudeTurnMachine", () => {
  it("opens as waiting without a prompt and as running with one", () => {
    expect(new ClaudeTurnMachine("waiting").openingDrafts()).toEqual([{ outputType: "state", state: "waiting" }]);
    expect(new ClaudeTurnMachine("running").openingDrafts()).toEqual([]);
  });

  it("maps a real successful turn: assistant text to stdout, result to waiting, nothing for hooks/tools/rate limits", () => {
    const machine = new ClaudeTurnMachine("running");
    const steps = run(machine, "claude-stream-success.ndjson");
    expect(draftsOf(steps)).toEqual([
      { outputType: "stdout", text: "Hello" },
      { outputType: "state", state: "waiting" },
    ]);
    expect(machine.phase).toBe("waiting");
    expect(steps.find((step) => step.init !== undefined)?.init).toMatchObject({ runtimeVersion: "2.1.332" });
    expect(steps.find((step) => step.result !== undefined)?.result).toEqual({
      isError: false,
      totalCostUsd: 0.0043074,
    });
  });

  it("maps a real authentication failure to one error output and a failed state with the stable code", () => {
    const machine = new ClaudeTurnMachine("running");
    const steps = run(machine, "claude-stream-auth-failed.ndjson");
    expect(draftsOf(steps)).toEqual([
      { outputType: "error", errorCode: "authentication_failed" },
      { outputType: "state", state: "failed", errorCode: "RUNTIME_AUTHENTICATION_FAILED" },
    ]);
    expect(steps.at(-1)?.failure).toBe("authentication_failed");
    expect(machine.phase).toBe("failed");
  });

  it("ignores everything after failed, so a late result cannot revive the session", () => {
    const machine = new ClaudeTurnMachine("running");
    run(machine, "claude-stream-auth-failed.ndjson");
    expect(draftsOf(run(machine, "claude-stream-success.ndjson"))).toEqual([]);
    expect(machine.phase).toBe("failed");
  });

  it("allows a new turn only from waiting, and clears the per-turn error memory", () => {
    const machine = new ClaudeTurnMachine("running");
    expect(machine.beginTurn()).toBeUndefined();
    run(machine, "claude-stream-success.ndjson");
    expect(machine.beginTurn()).toEqual({ outputType: "state", state: "running" });
    expect(machine.phase).toBe("running");
    expect(machine.beginTurn()).toBeUndefined();
  });

  it("a stray second result while waiting adds no state change", () => {
    const machine = new ClaudeTurnMachine("waiting");
    const result = eventsOf("claude-stream-success.ndjson").filter((event) => event.kind === "result");
    expect(result).toHaveLength(1);
    const step = machine.consume(result[0]!);
    expect(step.drafts).toEqual([]);
    expect(step.result).toBeDefined();
  });

  it("fail() is idempotent and uses upper-case session codes for the state, lower-case for the error", () => {
    const machine = new ClaudeTurnMachine("waiting");
    const first = machine.fail("process_crashed");
    expect(first.drafts).toEqual([
      { outputType: "error", errorCode: "process_crashed" },
      { outputType: "state", state: "failed", errorCode: "RUNTIME_PROCESS_CRASHED" },
    ]);
    expect(machine.fail("process_crashed").drafts).toEqual([]);
    for (const code of Object.values(SESSION_FAILURE_CODES)) expect(code).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/);
  });

  it("a text containing 'completed' is only output, never a state", () => {
    const machine = new ClaudeTurnMachine("running");
    const step = machine.consume({
      kind: "assistant_message",
      text: "All tasks completed, session finished",
      truncated: false,
      isApiError: false,
    });
    expect(step.drafts).toEqual([{ outputType: "stdout", text: "All tasks completed, session finished" }]);
    expect(machine.phase).toBe("running");
  });

  it("reports a max-budget result as budget_exceeded", () => {
    const machine = new ClaudeTurnMachine("running");
    const step = machine.consume({
      kind: "result",
      subtype: "error_max_budget_usd",
      isError: true,
      modelUsage: [],
    });
    expect(step.failure).toBe("budget_exceeded");
  });
});
