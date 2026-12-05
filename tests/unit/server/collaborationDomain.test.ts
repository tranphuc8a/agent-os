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
  conflictsOfAttempt,
  conflictsOfMessage,
  maxOutcome,
  rankOfOutcome,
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
    expect(TRANSPORT_OUTCOMES.map(stateOfOutcome)).toEqual(["unknown", "queued", "sent", "received", "failed", "unknown"]);
  });

  it("orders queued < unknown < sent < failed < received", () => {
    const order: MessageTransportState[] = ["queued", "unknown", "sent", "failed", "received"];
    expect([...MESSAGE_TRANSPORT_STATES].sort((a, b) => rankOfState(a) - rankOfState(b))).toEqual(order);
  });

  it("no evidence at all is unknown: nothing was verified", () => {
    expect(stateOfAttempt([])).toBe("unknown");
    expect(stateOfMessage([])).toBe("unknown");
  });

  it("a single queued row is queued, never received or sent; a stored row alone is unknown (nothing was handed to a transport)", () => {
    expect(stateOfAttempt(["queued"])).toBe("queued");
    expect(stateOfAttempt(["stored"])).toBe("unknown");
    expect(stateOfAttempt(["stored", "queued"])).toBe("queued");
    expect(stateOfAttempt(["stored", "queued", "timed_out"])).toBe("unknown");
  });

  it("orders the evidence rows stored < queued < timed_out < sent < failed < received", () => {
    const order = ["stored", "queued", "timed_out", "sent", "failed", "received"] as const;
    expect([...TRANSPORT_OUTCOMES].sort((a, b) => rankOfOutcome(a) - rankOfOutcome(b))).toEqual([...order]);
  });

  it("does not depend on arrival order: every permutation of the same evidence gives the same state", () => {
    const sets: TransportOutcome[][] = [
      ["stored", "queued", "sent", "received"],
      ["stored", "queued", "sent", "timed_out"],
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

  it("late or older evidence never moves an attempt down in the evidence order (every prefix and every extra row)", () => {
    for (const first of TRANSPORT_OUTCOMES) {
      for (const second of TRANSPORT_OUTCOMES) {
        const before = rankOfOutcome(first);
        const after = rankOfOutcome(maxOutcome(first, second));
        expect(after, `${first} then ${second}`).toBeGreaterThanOrEqual(before);
        expect(stateOfAttempt([first, second]), `${first} then ${second}`).toBe(stateOfOutcome(maxOutcome(first, second)));
      }
    }
  });

  it("stored then queued is the one step that reads lower by label (unknown to queued): stored is only the floor of the order, never a state", () => {
    expect(stateOfAttempt(["stored"])).toBe("unknown");
    expect(stateOfAttempt(["stored", "queued"])).toBe("queued");
    expect(rankOfOutcome("stored")).toBeLessThan(rankOfOutcome("queued"));
  });

  it("a verified sent after a timeout is sent (positive evidence is not lost); a late timeout after failed stays failed", () => {
    expect(stateOfAttempt(["queued", "timed_out", "sent"])).toBe("sent");
    expect(stateOfAttempt(["queued", "sent", "timed_out"])).toBe("sent");
    expect(stateOfAttempt(["queued", "sent", "failed", "timed_out"])).toBe("failed");
  });

  it("flags contradicting evidence without changing the state: failed and received, sent and timed_out", () => {
    expect(conflictsOfAttempt(["queued", "failed", "received"])).toEqual(["failed_and_received"]);
    expect(conflictsOfAttempt(["queued", "timed_out", "sent"])).toEqual(["sent_and_timed_out"]);
    expect(conflictsOfAttempt(["sent", "timed_out", "failed", "received"])).toEqual(["failed_and_received", "sent_and_timed_out"]);
    expect(conflictsOfAttempt(["stored", "queued", "sent", "received"])).toEqual([]);
    expect(conflictsOfAttempt(["queued", "timed_out", "failed"])).toEqual([]);
    expect(conflictsOfAttempt([])).toEqual([]);
  });

  it("a receipt for a superseded handoff is a conflict at message level; a failure on one attempt and a receipt on a retry is not", () => {
    expect(conflictsOfMessage([{ attempt: 1, outcomes: ["stored", "received"] }], true)).toEqual(["received_after_superseded"]);
    expect(conflictsOfMessage([{ attempt: 1, outcomes: ["stored", "received"] }], false)).toEqual([]);
    expect(conflictsOfMessage([{ attempt: 1, outcomes: ["stored", "queued"] }], true)).toEqual([]);
    expect(
      conflictsOfMessage(
        [
          { attempt: 1, outcomes: ["stored", "failed"] },
          { attempt: 2, outcomes: ["stored", "received"] },
        ],
        false,
      ),
    ).toEqual([]);
  });

  it("a verified failure resolves an unknown; a receipt wins over an earlier failure report", () => {
    expect(stateOfAttempt(["queued", "sent", "timed_out", "failed"])).toBe("failed");
    expect(stateOfAttempt(["queued", "failed", "received"])).toBe("received");
  });

  it("maxOutcome keeps the higher outcome and the first one on a tie", () => {
    expect(maxOutcome("sent", "queued")).toBe("sent");
    expect(maxOutcome("queued", "failed")).toBe("failed");
    expect(maxOutcome("timed_out", "timed_out")).toBe("timed_out");
  });
});

describe("message state over linked attempts", () => {
  it("is the state of the LATEST attempt: a retry after a failure shows queued, the history keeps the failure", () => {
    expect(
      stateOfMessage([
        { attempt: 1, outcomes: ["stored", "queued", "sent", "failed"] },
        { attempt: 2, outcomes: ["stored", "queued"] },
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

  it("allows a retry only after the latest attempt ENDED: failed, or unknown because a timeout was recorded", () => {
    expect(canRetry(["stored"])).toBe(false);
    expect(canRetry(["stored", "queued"])).toBe(false);
    expect(canRetry(["stored", "queued", "sent"])).toBe(false);
    expect(canRetry(["stored", "queued", "timed_out", "sent"])).toBe(false);
    expect(canRetry(["stored", "queued", "received"])).toBe(false);
    expect(canRetry(["stored", "queued", "timed_out"])).toBe(true);
    expect(canRetry(["stored", "queued", "sent", "failed"])).toBe(true);
    expect(canRetry([])).toBe(false);
    expect(MESSAGE_TRANSPORT_STATES).toHaveLength(5);
  });
});

describe("handoff state", () => {
  it("is delivered only when the message was received", () => {
    expect(stateOfHandoff("received", undefined)).toBe("delivered");
    for (const state of ["queued", "sent", "unknown", "failed"] as const) {
      expect(stateOfHandoff(state, undefined)).not.toBe("delivered");
    }
  });

  it("superseded is terminal: a receipt that arrives after the replacement does not make the handoff delivered", () => {
    expect(stateOfHandoff("received", "other")).toBe("superseded");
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
