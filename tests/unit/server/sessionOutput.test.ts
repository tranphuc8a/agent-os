import { describe, expect, it } from "vitest";
import {
  byteLength,
  cutToBytes,
  planOutputLine,
  type OutputBudgetLimits,
  type OutputBudgetState,
} from "../../../src/server/domain/sessions/outputBudget.js";
import { buildOutputPreview } from "../../../src/server/domain/sessions/outputPreview.js";
import { SESSION_OUTPUT_MAX_BYTES, type SessionOutputLine } from "../../../src/shared/contracts/index.js";

const limits: OutputBudgetLimits = { maxBytes: 100, lineMaxBytes: 40 };
const fresh: OutputBudgetState = { usedBytes: 0, truncated: false };

describe("planOutputLine (per-session output budget)", () => {
  it("the default budget is 5 MiB", () => {
    expect(SESSION_OUTPUT_MAX_BYTES).toBe(5 * 1024 * 1024);
  });

  it("stores a line that fits and counts its bytes", () => {
    const decision = planOutputLine(fresh, "hello", limits);
    expect(decision).toMatchObject({ kind: "store", text: "hello", truncated: false, state: { usedBytes: 5, truncated: false } });
  });

  it("cuts an over-long line to the per-line cap and flags it", () => {
    const decision = planOutputLine(fresh, "x".repeat(60), limits);
    expect(decision).toMatchObject({ kind: "store", truncated: true });
    if (decision.kind === "store") expect(byteLength(decision.text)).toBe(40);
  });

  it("never splits a multi-byte character", () => {
    expect(cutToBytes("éé", 3)).toBe("é");
    expect(cutToBytes("日本語", 7)).toBe("日本");
    expect(cutToBytes("abc", 10)).toBe("abc");
  });

  it("emits exactly one marker when the budget would be passed, then drops everything", () => {
    let state = fresh;
    const kinds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const decision = planOutputLine(state, "y".repeat(30), limits);
      kinds.push(decision.kind);
      state = decision.state;
    }
    expect(kinds).toEqual(["store", "store", "store", "marker", "drop", "drop"]);
    expect(state.usedBytes).toBe(90);
    expect(state.truncated).toBe(true);
  });

  it("a line that exactly fills the budget is still stored", () => {
    expect(planOutputLine({ usedBytes: 70, truncated: false }, "z".repeat(30), limits).kind).toBe("store");
  });
});

const line = (sequence: number, text: string): SessionOutputLine => ({
  sequence,
  outputType: "stdout",
  text,
  occurredAt: "2026-01-01T00:00:00.000Z",
});

describe("buildOutputPreview (SessionOutputAppended payload)", () => {
  it("covers the whole range and omits nothing when it fits", () => {
    const payload = buildOutputPreview("s", [line(5, "a"), line(6, "b")]);
    expect(payload).toMatchObject({ sessionId: "s", fromSequence: 5, toSequence: 6, lineCount: 2, linesOmitted: false });
    expect(payload.lines).toHaveLength(2);
  });

  it("shows at most the leading N lines and says so", () => {
    const lines = Array.from({ length: 50 }, (_, i) => line(i + 1, "x"));
    const payload = buildOutputPreview("s", lines, 20, 1000);
    expect(payload.lines.map((l) => l.sequence)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(payload).toMatchObject({ lineCount: 50, toSequence: 50, linesOmitted: true });
  });

  it("respects the byte cap and cuts a first line that alone exceeds it", () => {
    const capped = buildOutputPreview("s", [line(1, "a".repeat(8)), line(2, "b".repeat(8))], 20, 10);
    expect(capped.lines).toHaveLength(1);
    expect(capped.linesOmitted).toBe(true);
    const cut = buildOutputPreview("s", [line(1, "q".repeat(50))], 20, 10);
    expect(cut.lines[0]).toMatchObject({ truncated: true });
    expect(byteLength(cut.lines[0]?.text ?? "")).toBe(10);
  });

  it("refuses an empty run", () => {
    expect(() => buildOutputPreview("s", [])).toThrow();
  });
});
