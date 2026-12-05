import {
  SESSION_OUTPUT_LINE_MAX_BYTES,
  SESSION_OUTPUT_MAX_BYTES,
} from "../../../shared/contracts/index.js";

export type OutputBudgetLimits = { maxBytes: number; lineMaxBytes: number };

export const DEFAULT_OUTPUT_LIMITS: OutputBudgetLimits = {
  maxBytes: SESSION_OUTPUT_MAX_BYTES,
  lineMaxBytes: SESSION_OUTPUT_LINE_MAX_BYTES,
};

export type OutputBudgetState = { usedBytes: number; truncated: boolean };

export type OutputBudgetDecision =
  | { kind: "store"; text: string; truncated: boolean; state: OutputBudgetState }
  | { kind: "marker"; state: OutputBudgetState }
  | { kind: "drop"; state: OutputBudgetState };

const encoder = new TextEncoder();

export const byteLength = (text: string): number => encoder.encode(text).length;

/** Cuts to at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function cutToBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  let result = "";
  let used = 0;
  for (const char of text) {
    const size = byteLength(char);
    if (used + size > maxBytes) break;
    result += char;
    used += size;
  }
  return result;
}

/**
 * Pure planner of the per-session output budget. A line that fits is stored (cut and flagged when it
 * exceeds the per-line cap). The first line that would pass the session budget yields ONE `marker`
 * decision (the caller stores the notice line) and every later line is dropped. The marker itself does
 * not count toward the budget.
 */
export function planOutputLine(
  state: OutputBudgetState,
  text: string,
  limits: OutputBudgetLimits = DEFAULT_OUTPUT_LIMITS,
): OutputBudgetDecision {
  if (state.truncated) return { kind: "drop", state };
  const cut = cutToBytes(text, limits.lineMaxBytes);
  const size = byteLength(cut);
  if (state.usedBytes + size > limits.maxBytes) {
    return { kind: "marker", state: { usedBytes: state.usedBytes, truncated: true } };
  }
  return {
    kind: "store",
    text: cut,
    truncated: cut.length !== text.length,
    state: { usedBytes: state.usedBytes + size, truncated: false },
  };
}
