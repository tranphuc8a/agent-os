import { describe, expect, it } from "vitest";
import {
  firstLoaded,
  hasOlder,
  INITIAL_OUTPUT_STATE,
  lastLoaded,
  MAX_CLIENT_OUTPUT_LINES,
  mergeLines,
  outputReducer,
  pendingNewer,
  type OutputAction,
  type OutputState,
} from "../../../src/client/features/session-terminal/outputBuffer.js";
import {
  followAfterScroll,
  isNearBottom,
  OUTPUT_TYPE_VIEWS,
  sanitizeTerminalText,
} from "../../../src/client/features/session-terminal/terminalText.js";
import { makeLine, makeLines, outputPayload } from "./sessionsTestKit.js";

const run = (actions: readonly OutputAction[], from: OutputState = INITIAL_OUTPUT_STATE): OutputState =>
  actions.reduce(outputReducer, from);
const sequences = (state: OutputState): number[] => state.lines.map((line) => line.sequence);

describe("output window", () => {
  it("hydrates sorted and de-duplicated lines and remembers the newest known sequence", () => {
    const state = run([{ type: "hydrate", lines: [makeLine(5), makeLine(3), makeLine(5), makeLine(4)], latest: 9 }]);
    expect(sequences(state)).toEqual([3, 4, 5]);
    expect(state.latest).toBe(9);
    expect(pendingNewer(state)).toBe(4);
    expect(hasOlder(state)).toBe(true);
    expect(firstLoaded(state)).toBe(3);
    expect(lastLoaded(state)).toBe(5);
  });

  it("appends a contiguous live preview and skips lines it already holds", () => {
    const state = run([
      { type: "hydrate", lines: makeLines(1, 3), latest: 3 },
      { type: "preview", payload: outputPayload(4, 5) },
      { type: "preview", payload: outputPayload(4, 5) },
      { type: "preview", payload: outputPayload(2, 4) },
    ]);
    expect(sequences(state)).toEqual([1, 2, 3, 4, 5]);
    expect(pendingNewer(state)).toBe(0);
  });

  it("never rewrites a line already held when a replay differs", () => {
    const state = run([
      { type: "hydrate", lines: [makeLine(1, { text: "gốc" })], latest: 1 },
      { type: "preview", payload: outputPayload(1, 1, { lines: [makeLine(1, { text: "bản phát lại" })] }) },
    ]);
    expect(state.lines[0]?.text).toBe("gốc");
  });

  it("does not append a preview that leaves a gap, but records that newer lines exist", () => {
    const state = run([
      { type: "hydrate", lines: makeLines(1, 3), latest: 3 },
      { type: "preview", payload: outputPayload(8, 10) },
    ]);
    expect(sequences(state)).toEqual([1, 2, 3]);
    expect(state.latest).toBe(10);
    expect(pendingNewer(state)).toBe(7);
  });

  it("keeps only the leading lines of an omitted preview and reports the missing rest", () => {
    const state = run([
      { type: "hydrate", lines: makeLines(1, 2), latest: 2 },
      { type: "preview", payload: outputPayload(3, 100, { lineCount: 98, lines: makeLines(3, 22), linesOmitted: true }) },
    ]);
    expect(lastLoaded(state)).toBe(22);
    expect(pendingNewer(state)).toBe(78);
    const caught = run([{ type: "appendPage", lines: makeLines(23, 100) }], state);
    expect(lastLoaded(caught)).toBe(100);
    expect(pendingNewer(caught)).toBe(0);
  });

  it("bounds the window by dropping the oldest lines while following", () => {
    const state = run([
      { type: "hydrate", lines: makeLines(1, MAX_CLIENT_OUTPUT_LINES), latest: MAX_CLIENT_OUTPUT_LINES },
      { type: "appendPage", lines: makeLines(MAX_CLIENT_OUTPUT_LINES + 1, MAX_CLIENT_OUTPUT_LINES + 50) },
    ]);
    expect(state.lines).toHaveLength(MAX_CLIENT_OUTPUT_LINES);
    expect(firstLoaded(state)).toBe(51);
    expect(lastLoaded(state)).toBe(MAX_CLIENT_OUTPUT_LINES + 50);
    expect(hasOlder(state)).toBe(true);
    expect(state.detached).toBe(false);
  });

  it("prepends older lines, detaches from the tail when over the cap, and re-attaches after catching up", () => {
    const start = run([{ type: "hydrate", lines: makeLines(5001, 5000 + MAX_CLIENT_OUTPUT_LINES), latest: 5000 + MAX_CLIENT_OUTPUT_LINES }]);
    const older = run([{ type: "prependPage", lines: makeLines(4901, 5000) }], start);
    expect(older.lines).toHaveLength(MAX_CLIENT_OUTPUT_LINES);
    expect(firstLoaded(older)).toBe(4901);
    expect(lastLoaded(older)).toBe(5000 + MAX_CLIENT_OUTPUT_LINES - 100);
    expect(older.detached).toBe(true);
    expect(pendingNewer(older)).toBe(100);
    const preview = run([{ type: "preview", payload: outputPayload(7001, 7002) }], older);
    expect(preview.lines).toHaveLength(MAX_CLIENT_OUTPUT_LINES);
    expect(lastLoaded(preview)).toBe(lastLoaded(older));
    const back = run([{ type: "appendPage", lines: makeLines(lastLoaded(older) + 1, 7002) }], preview);
    expect(lastLoaded(back)).toBe(7002);
    expect(back.detached).toBe(false);
  });

  it("marks older lines exhausted when a page before the first line is empty", () => {
    const state = run([{ type: "hydrate", lines: makeLines(10, 12), latest: 12 }, { type: "prependPage", lines: [] }]);
    expect(hasOlder(state)).toBe(false);
  });

  it("has no older lines once the first loaded line is sequence 1", () => {
    expect(hasOlder(run([{ type: "hydrate", lines: makeLines(1, 5), latest: 5 }]))).toBe(false);
  });

  it("only ever raises the known latest sequence and resets cleanly", () => {
    const state = run([{ type: "observeLatest", sequence: 9 }, { type: "observeLatest", sequence: 4 }]);
    expect(state.latest).toBe(9);
    expect(run([{ type: "reset" }], state)).toEqual(INITIAL_OUTPUT_STATE);
  });

  it("merges by sequence regardless of arrival order", () => {
    expect(mergeLines(makeLines(3, 4), makeLines(1, 3)).map((line) => line.sequence)).toEqual([1, 2, 3, 4]);
    const current = makeLines(1, 2);
    expect(mergeLines(current, [])).toBe(current);
  });
});

describe("terminal text", () => {
  it("makes ANSI escape sequences and control characters visible instead of active", () => {
    expect(sanitizeTerminalText("\u001b[31mđỏ\u001b[0m")).toBe("␛[31mđỏ␛[0m");
    expect(sanitizeTerminalText("a\rb\u0000c\u007fd")).toBe("a␍b␀c␡d");
    expect(sanitizeTerminalText("\u009b31m")).toBe("\\u{9B}31m");
  });

  it("neutralises bidi overrides and keeps tab, newline and normal text", () => {
    expect(sanitizeTerminalText("ab‮exe.txt")).toBe("ab\\u{202E}exe.txt");
    expect(sanitizeTerminalText("dòng 1\n\tdòng 2 — ✓ 日本語")).toBe("dòng 1\n\tdòng 2 — ✓ 日本語");
    expect(sanitizeTerminalText("")).toBe("");
  });

  it("leaves markup untouched for React to escape, never interpreting it", () => {
    expect(sanitizeTerminalText("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });

  it("labels each output kind with words", () => {
    expect(Object.values(OUTPUT_TYPE_VIEWS).map((view) => view.label)).toEqual(["stdout", "stderr", "trạng thái", "lỗi"]);
  });
});

describe("follow the end", () => {
  const at = (scrollTop: number) => ({ scrollTop, clientHeight: 200, scrollHeight: 1000 });

  it("is near the bottom within the threshold only", () => {
    expect(isNearBottom(at(800))).toBe(true);
    expect(isNearBottom(at(780))).toBe(true);
    expect(isNearBottom(at(700))).toBe(false);
  });

  it("switches off when the reader scrolls up and never switches itself on", () => {
    expect(followAfterScroll(true, at(800))).toBe(true);
    expect(followAfterScroll(true, at(300))).toBe(false);
    expect(followAfterScroll(false, at(800))).toBe(false);
  });
});
