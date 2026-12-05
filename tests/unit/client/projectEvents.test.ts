import { describe, expect, it } from "vitest";
import { eventsReducer, INITIAL_EVENTS_STATE } from "../../../src/client/features/events/eventsState.js";
import { hasProjectEventAfter, isProjectEvent } from "../../../src/client/features/projects/projectEvents.js";
import {
  initialLoadState,
  loadReducer,
  type LoadState,
} from "../../../src/client/features/projects/loadState.js";
import { PROJECT_EVENT_SOURCE, PROJECT_EVENT_TYPES } from "../../../src/shared/contracts/index.js";
import { makeEvent } from "./eventsTestKit.js";
import { OTHER_ID, PROJECT_ID } from "./projectsTestKit.js";

const projectEvent = (seq: number, eventType: string, entityId = PROJECT_ID) =>
  makeEvent(seq, { eventType, entityType: "project", entityId, source: PROJECT_EVENT_SOURCE });

function stateWith(...events: ReturnType<typeof makeEvent>[]) {
  return events.reduce((state, event) => eventsReducer(state, { type: "received", event }), INITIAL_EVENTS_STATE);
}

describe("isProjectEvent", () => {
  it("accepts the four MOD-03 event types from the owner source only", () => {
    for (const type of Object.values(PROJECT_EVENT_TYPES)) expect(isProjectEvent(projectEvent(1, type)), type).toBe(true);
    expect(Object.values(PROJECT_EVENT_TYPES)).toContain("WorkspaceGrantChanged");
    expect(isProjectEvent(projectEvent(1, "WorkspaceGrantChanged"))).toBe(true);
    expect(isProjectEvent(makeEvent(1))).toBe(false);
    expect(isProjectEvent(makeEvent(1, { eventType: PROJECT_EVENT_TYPES.created, source: "other" }))).toBe(false);
    expect(isProjectEvent(projectEvent(1, "ProjectDeleted"))).toBe(false);
  });
});

describe("hasProjectEventAfter", () => {
  it("is false when only non-project events arrived", () => {
    expect(hasProjectEventAfter(stateWith(makeEvent(1), makeEvent(2)), 0)).toBe(false);
  });

  it("only counts events newer than the handled cursor", () => {
    const state = stateWith(projectEvent(3, "ProjectCreated"), makeEvent(4));
    expect(hasProjectEventAfter(state, 2)).toBe(true);
    expect(hasProjectEventAfter(state, 3)).toBe(false);
  });

  it("can be limited to one project", () => {
    const state = stateWith(projectEvent(5, "WorkspaceAccessibilityChanged", OTHER_ID));
    expect(hasProjectEventAfter(state, 0)).toBe(true);
    expect(hasProjectEventAfter(state, 0, PROJECT_ID)).toBe(false);
    expect(hasProjectEventAfter(state, 0, OTHER_ID)).toBe(true);
  });
});

describe("loadReducer", () => {
  const error = { kind: "network", message: "m", retryable: true } as const;

  it("starts loading with no data", () => {
    expect(initialLoadState<number>()).toEqual({ phase: "loading", data: null, error: null });
  });

  it("keeps data while refreshing and when a refresh fails, but drops it on reset", () => {
    let state: LoadState<number> = loadReducer(initialLoadState<number>(), { type: "success", data: 7 });
    expect(state).toEqual({ phase: "ready", data: 7, error: null });
    state = loadReducer(state, { type: "refresh" });
    expect(state).toEqual({ phase: "loading", data: 7, error: null });
    state = loadReducer(state, { type: "failure", error });
    expect(state).toEqual({ phase: "error", data: 7, error });
    expect(loadReducer(state, { type: "reset" })).toEqual(initialLoadState<number>());
  });

  it("a first failure has no data to show", () => {
    expect(loadReducer(initialLoadState<number>(), { type: "failure", error })).toEqual({
      phase: "error",
      data: null,
      error,
    });
  });
});
