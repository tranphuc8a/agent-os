import type { SessionOutputAppendedPayload, SessionOutputLine } from "../../../shared/contracts/index.js";

/** Lines kept in browser memory; older/newer ones are re-read through the output cursor on demand. */
export const MAX_CLIENT_OUTPUT_LINES = 2_000;
/** Lines read when a session is opened (its newest ones). */
export const OUTPUT_TAIL_WINDOW = 200;
/** Lines per "load older/newer" step. */
export const OUTPUT_PAGE_LINES = 200;

export type OutputState = {
  /** Ascending by `sequence`, unique, never longer than MAX_CLIENT_OUTPUT_LINES. */
  lines: readonly SessionOutputLine[];
  /** Highest sequence known to exist on the backend (session cursor, live events, pages). Never decreases. */
  latest: number;
  /** The newest lines were dropped from memory after loading older ones; live append is paused until the tail is read again. */
  detached: boolean;
  /** An older page came back empty: nothing exists before the first loaded line. */
  olderExhausted: boolean;
};

export const INITIAL_OUTPUT_STATE: OutputState = { lines: [], latest: 0, detached: false, olderExhausted: false };

export type OutputAction =
  | { type: "reset" }
  | { type: "observeLatest"; sequence: number }
  /** First window of a session (or a jump back to the end): replaces the buffer. */
  | { type: "hydrate"; lines: readonly SessionOutputLine[]; latest: number }
  /** Newer lines read through the cursor. */
  | { type: "appendPage"; lines: readonly SessionOutputLine[] }
  /** Older lines read through the cursor (empty = nothing older exists). */
  | { type: "prependPage"; lines: readonly SessionOutputLine[] }
  /** A SessionOutputAppended event: at most 20 leading lines. */
  | { type: "preview"; payload: SessionOutputAppendedPayload };

export const firstLoaded = (state: OutputState): number => state.lines[0]?.sequence ?? 0;
export const lastLoaded = (state: OutputState): number => state.lines[state.lines.length - 1]?.sequence ?? 0;
export const hasOlder = (state: OutputState): boolean =>
  state.lines.length > 0 && firstLoaded(state) > 1 && !state.olderExhausted;
/** Lines that exist on the backend after the newest loaded one. */
export const pendingNewer = (state: OutputState): number => Math.max(0, state.latest - lastLoaded(state));

/** Sorted union by `sequence`; on a duplicate the line already held wins (replays are idempotent). */
export function mergeLines(
  current: readonly SessionOutputLine[],
  incoming: readonly SessionOutputLine[],
): readonly SessionOutputLine[] {
  if (incoming.length === 0) return current;
  const bySequence = new Map<number, SessionOutputLine>();
  for (const line of incoming) bySequence.set(line.sequence, line);
  for (const line of current) bySequence.set(line.sequence, line);
  return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence);
}

function sortedUnique(lines: readonly SessionOutputLine[]): readonly SessionOutputLine[] {
  return mergeLines([], lines);
}

const withLatest = (state: OutputState, sequence: number): OutputState =>
  sequence > state.latest ? { ...state, latest: sequence } : state;

/** Keeps the newest lines (used while following the tail). */
function trimFront(lines: readonly SessionOutputLine[]): readonly SessionOutputLine[] {
  return lines.length > MAX_CLIENT_OUTPUT_LINES ? lines.slice(lines.length - MAX_CLIENT_OUTPUT_LINES) : lines;
}

/**
 * Pure reducer of the output window. Lines are de-duplicated by `sequence`; the window is bounded, so a
 * long session never grows browser memory without limit and older/newer lines come back through the cursor.
 */
export function outputReducer(state: OutputState, action: OutputAction): OutputState {
  switch (action.type) {
    case "reset":
      return INITIAL_OUTPUT_STATE;
    case "observeLatest":
      return withLatest(state, action.sequence);
    case "hydrate": {
      const lines = trimFront(sortedUnique(action.lines));
      const newest = lines[lines.length - 1]?.sequence ?? 0;
      const latest = Math.max(state.latest, action.latest, newest);
      return { lines, latest, detached: false, olderExhausted: false };
    }
    case "appendPage": {
      const merged = trimFront(mergeLines(state.lines, action.lines));
      const next = withLatest({ ...state, lines: merged }, merged[merged.length - 1]?.sequence ?? 0);
      return next.detached && pendingNewer(next) === 0 ? { ...next, detached: false } : next;
    }
    case "prependPage": {
      if (action.lines.length === 0) return state.olderExhausted ? state : { ...state, olderExhausted: true };
      const merged = mergeLines(state.lines, action.lines);
      if (merged.length <= MAX_CLIENT_OUTPUT_LINES) return { ...state, lines: merged };
      return { ...state, lines: merged.slice(0, MAX_CLIENT_OUTPUT_LINES), detached: true };
    }
    case "preview": {
      const { payload } = action;
      const next = withLatest(state, payload.toSequence);
      const contiguous = payload.fromSequence <= lastLoaded(state) + 1;
      if (next.detached || !contiguous || payload.lines.length === 0) return next;
      return { ...next, lines: trimFront(mergeLines(next.lines, payload.lines)) };
    }
  }
}
