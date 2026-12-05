import { describe, expect, it } from "vitest";
import {
  MESSAGE_TRANSPORT_STATES,
  TRANSPORT_OUTCOMES,
  type MessageTransportState,
  type TransportOutcome,
} from "../../../src/shared/contracts/index.js";
import { missingHandoffFields } from "../../../src/server/domain/collaboration/handoffRules.js";
import { roleOnTask } from "../../../src/server/domain/collaboration/participants.js";
import {
  canRetry,
  maxState,
  rankOfState,
  stateOfAttempt,
  stateOfHandoff,
  stateOfMessage,
  stateOfOutcome,
} from "../../../src/server/domain/collaboration/transportState.js";

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
}

describe("evidence order of a transport attempt (CE-004, CE-006)", () => {
  it("maps every observation to the state it proves; a timeout is unknown, never failed", () => {
    expect(TRANSPORT_OUTCOMES.map(stateOfOutcome)).toEqual(["queued", "sent", "received", "failed", "unknown"]);
  });

  it("orders queued < sent < unknown < failed < received", () => {
    const order: MessageTransportState[] = ["queued", "sent", "unknown", "failed", "received"];
    expect([...MESSAGE_TRANSPORT_STATES].sort((a, b) => rankOfState(a) - rankOfState(b))).toEqual(order);
  });

  it("no evidence at all is unknown: nothing was verified", () => {
    expect(stateOfAttempt([])).toBe("unknown");
    expect(stateOfMessage([])).toBe("unknown");
  });

  it("a single queued row is queued, never received or sent", () => {
    expect(stateOfAttempt(["queued"])).toBe("queued");
  });

  it("does not depend on arrival order: every permutation of the same evidence gives the same state", () => {
    const sets: TransportOutcome[][] = [
      ["queued", "sent", "received"],
      ["queued", "sent", "timed_out"],
      ["queued", "sent", "failed"],
      ["queued", "timed_out", "sent", "failed"],
      ["queued", "failed", "received"],
      ["sent", "timed_out", "received", "failed"],
    ];
    for (const set of sets) {
      const expected = stateOfAttempt(set);
      for (const order of permutations(set)) expect(stateOfAttempt(order), order.join(",")).toBe(expected);
    }
  });

  it("late or older evidence never moves the state down (monotone for every prefix and every extra row)", () => {
    for (const first of TRANSPORT_OUTCOMES) {
      for (const second of TRANSPORT_OUTCOMES) {
        const before = stateOfAttempt([first]);
        const after = stateOfAttempt([first, second]);
        expect(rankOfState(after), `${first} then ${second}`).toBeGreaterThanOrEqual(rankOfState(before));
      }
    }
  });

  it("a late sent after a timeout stays unknown; a late timeout after failed stays failed", () => {
    expect(stateOfAttempt(["queued", "timed_out", "sent"])).toBe("unknown");
    expect(stateOfAttempt(["queued", "sent", "failed", "timed_out"])).toBe("failed");
  });

  it("a verified failure resolves an unknown; a receipt wins over an earlier failure report", () => {
    expect(stateOfAttempt(["queued", "sent", "timed_out", "failed"])).toBe("failed");
    expect(stateOfAttempt(["queued", "failed", "received"])).toBe("received");
  });

  it("maxState keeps the higher state and the first one on a tie", () => {
    expect(maxState("sent", "queued")).toBe("sent");
    expect(maxState("queued", "failed")).toBe("failed");
    expect(maxState("unknown", "unknown")).toBe("unknown");
  });
});

describe("message state over linked attempts", () => {
  it("is the state of the LATEST attempt: a retry after a failure shows queued, the history keeps the failure", () => {
    expect(
      stateOfMessage([
        { attempt: 1, outcomes: ["queued", "sent", "failed"] },
        { attempt: 2, outcomes: ["queued"] },
      ]),
    ).toBe("queued");
  });

  it("does not depend on the order the attempts are listed", () => {
    const attempts = [
      { attempt: 2, outcomes: ["queued", "sent"] as TransportOutcome[] },
      { attempt: 1, outcomes: ["queued", "timed_out"] as TransportOutcome[] },
    ];
    expect(stateOfMessage(attempts)).toBe("sent");
    expect(stateOfMessage([...attempts].reverse())).toBe("sent");
  });

  it("is received as soon as ANY attempt was received, also an older one that arrived late", () => {
    expect(
      stateOfMessage([
        { attempt: 1, outcomes: ["queued", "sent", "timed_out", "received"] },
        { attempt: 2, outcomes: ["queued"] },
      ]),
    ).toBe("received");
  });

  it("allows a retry only after failed or unknown", () => {
    expect(MESSAGE_TRANSPORT_STATES.filter(canRetry)).toEqual(["failed", "unknown"]);
  });
});

describe("handoff state", () => {
  it("is delivered only when the message was received", () => {
    expect(stateOfHandoff("received", undefined)).toBe("delivered");
    for (const state of ["queued", "sent", "unknown", "failed"] as const) {
      expect(stateOfHandoff(state, undefined)).not.toBe("delivered");
    }
  });

  it("delivered is terminal: a superseding handoff does not change it", () => {
    expect(stateOfHandoff("received", "other")).toBe("delivered");
  });

  it("superseded wins over failed and pending; failed and pending otherwise follow the transport", () => {
    expect(stateOfHandoff("failed", "other")).toBe("superseded");
    expect(stateOfHandoff("queued", "other")).toBe("superseded");
    expect(stateOfHandoff("failed", undefined)).toBe("failed");
    expect(stateOfHandoff("unknown", undefined)).toBe("pending");
    expect(stateOfHandoff("sent", undefined)).toBe("pending");
  });
});

describe("missing handoff fields (CE-005)", () => {
  const full = {
    summary: "Done",
    artifactCount: 1,
    decisions: ["use A"],
    openIssues: ["none yet"],
    nextAction: "review",
  };

  it("nothing is missing when everything was provided", () => {
    expect(missingHandoffFields(full)).toEqual([]);
  });

  it("lists exactly the fields without data, in a fixed order", () => {
    expect(missingHandoffFields({ ...full, decisions: [] })).toEqual(["decisions"]);
    expect(
      missingHandoffFields({ summary: undefined, artifactCount: 0, decisions: [], openIssues: [], nextAction: undefined }),
    ).toEqual(["summary", "artifactRefs", "decisions", "openIssues", "nextAction"]);
  });

  it("an empty or whitespace-only text counts as not provided", () => {
    expect(missingHandoffFields({ ...full, summary: "", nextAction: "   " })).toEqual(["summary", "nextAction"]);
  });
});

describe("roles on a task (CE-007)", () => {
  const task = { ownerAgentId: "o", contributorAgentIds: ["c1", "c2"], reviewerAgentIds: ["r"] };

  it("returns the role the task assigned", () => {
    expect(roleOnTask(task, "o")).toBe("owner");
    expect(roleOnTask(task, "c2")).toBe("contributor");
    expect(roleOnTask(task, "r")).toBe("reviewer");
  });

  it("returns undefined for an agent without a role, and for a task without an owner", () => {
    expect(roleOnTask(task, "x")).toBeUndefined();
    expect(roleOnTask({ contributorAgentIds: [], reviewerAgentIds: [] }, "o")).toBeUndefined();
  });
});
