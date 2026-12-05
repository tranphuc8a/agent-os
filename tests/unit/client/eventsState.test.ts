import { describe, expect, it } from "vitest";
import {
  eventsReducer,
  INITIAL_EVENTS_STATE,
  MAX_EVENTS,
  recentEvents,
  type EventsState,
} from "../../../src/client/features/events/eventsState.js";
import { makeEvent } from "./eventsTestKit.js";

function received(state: EventsState, seq: number): EventsState {
  return eventsReducer(state, { type: "received", event: makeEvent(seq) });
}

describe("eventsReducer", () => {
  it("starts empty with lastSeq 0", () => {
    expect(INITIAL_EVENTS_STATE.events).toEqual([]);
    expect(INITIAL_EVENTS_STATE.lastSeq).toBe(0);
  });

  it("adds events newest first and tracks lastSeq", () => {
    let state = received(INITIAL_EVENTS_STATE, 1);
    state = received(state, 2);
    state = received(state, 3);
    expect(state.events.map((event) => event.seq)).toEqual([3, 2, 1]);
    expect(state.lastSeq).toBe(3);
  });

  it("de-duplicates by eventId and returns the same state object", () => {
    const once = received(INITIAL_EVENTS_STATE, 5);
    const twice = received(once, 5);
    expect(twice).toBe(once);
    expect(twice.events).toHaveLength(1);
  });

  it("de-duplicates by eventId even when the duplicate carries another seq", () => {
    const once = received(INITIAL_EVENTS_STATE, 5);
    const again = eventsReducer(once, {
      type: "received",
      event: makeEvent(9, { eventId: makeEvent(5).eventId }),
    });
    expect(again.events).toHaveLength(1);
  });

  it("accepts an older unseen event without moving lastSeq backward", () => {
    let state = received(INITIAL_EVENTS_STATE, 10);
    state = received(state, 7);
    expect(state.events.map((event) => event.seq)).toEqual([10, 7]);
    expect(state.lastSeq).toBe(10);
  });

  it("never lowers lastSeq, including on an empty catch-up with a smaller latestSeq", () => {
    let state = received(INITIAL_EVENTS_STATE, 10);
    state = eventsReducer(state, { type: "catchUp", events: [], latestSeq: 4 });
    expect(state.lastSeq).toBe(10);
  });

  it("keeps only the newest MAX_EVENTS events and their ids", () => {
    let state = INITIAL_EVENTS_STATE;
    for (let seq = 1; seq <= MAX_EVENTS + 25; seq += 1) state = received(state, seq);
    expect(state.events).toHaveLength(MAX_EVENTS);
    expect(state.events[0]?.seq).toBe(MAX_EVENTS + 25);
    expect(state.events.at(-1)?.seq).toBe(26);
    expect(state.seenIds.size).toBe(MAX_EVENTS);
    expect(state.lastSeq).toBe(MAX_EVENTS + 25);
  });

  it("does not resurrect an evicted old event once the cap is full", () => {
    let state = INITIAL_EVENTS_STATE;
    for (let seq = 101; seq <= 100 + MAX_EVENTS; seq += 1) state = received(state, seq);
    const after = received(state, 5);
    expect(after.events).toHaveLength(MAX_EVENTS);
    expect(after.events.some((event) => event.seq === 5)).toBe(false);
    expect(after.lastSeq).toBe(100 + MAX_EVENTS);
  });

  it("merges a catch-up page with live events without duplicates", () => {
    let state = received(INITIAL_EVENTS_STATE, 3);
    state = received(state, 4);
    state = eventsReducer(state, {
      type: "catchUp",
      events: [makeEvent(2), makeEvent(3), makeEvent(4), makeEvent(5), makeEvent(6)],
      latestSeq: 6,
    });
    expect(state.events.map((event) => event.seq)).toEqual([6, 5, 4, 3, 2]);
    expect(state.lastSeq).toBe(6);
  });

  it("advances lastSeq to the highest page seq, not to latestSeq, when the page is partial", () => {
    const state = eventsReducer(INITIAL_EVENTS_STATE, {
      type: "catchUp",
      events: [makeEvent(1), makeEvent(2)],
      latestSeq: 500,
    });
    expect(state.lastSeq).toBe(2);
  });

  it("jumps lastSeq to latestSeq on an empty page (nothing newer exists)", () => {
    const state = eventsReducer(INITIAL_EVENTS_STATE, { type: "catchUp", events: [], latestSeq: 42 });
    expect(state.lastSeq).toBe(42);
    expect(state.events).toEqual([]);
  });

  it("reset returns to the initial state", () => {
    const state = eventsReducer(received(INITIAL_EVENTS_STATE, 3), { type: "reset" });
    expect(state).toBe(INITIAL_EVENTS_STATE);
  });

  it("does not mutate the previous state", () => {
    const before = received(INITIAL_EVENTS_STATE, 1);
    const snapshot = { events: [...before.events], lastSeq: before.lastSeq, ids: [...before.seenIds] };
    received(before, 2);
    expect({ events: [...before.events], lastSeq: before.lastSeq, ids: [...before.seenIds] }).toEqual(snapshot);
  });

  it("recentEvents returns the newest N", () => {
    let state = INITIAL_EVENTS_STATE;
    for (let seq = 1; seq <= 30; seq += 1) state = received(state, seq);
    const recent = recentEvents(state, 20);
    expect(recent).toHaveLength(20);
    expect(recent[0]?.seq).toBe(30);
    expect(recent.at(-1)?.seq).toBe(11);
  });
});
