import { afterEach, describe, expect, it } from "vitest";
import { recordTransportEvidence } from "../../src/server/application/collaboration/index.js";
import type { TransportEvidenceInput } from "../../src/server/application/collaboration/transportEvidence.js";
import type { HandoffDetail, MessageRecord, TransportOutcome } from "../../src/shared/contracts/index.js";
import { errorOf, setupCollaboration, unwrap, type CollabEnv } from "./helpers/collaborationKit.js";

let env: CollabEnv;
const open: CollabEnv[] = [];
async function start(): Promise<CollabEnv> {
  env = await setupCollaboration();
  open.push(env);
  return env;
}
afterEach(async () => {
  for (const e of open.splice(0)) await e.close();
});

const at = () => new Date().toISOString();
function record(messageId: string, evidenceId: string, outcome: TransportOutcome, extra: Partial<TransportEvidenceInput> = {}) {
  const source = outcome === "timed_out" || outcome === "queued" ? "collaboration.dispatcher" : "transport.test";
  return env.inTx((tx, ctx) =>
    recordTransportEvidence(tx, ctx, { messageId, attempt: 1, evidenceId, outcome, source, observedAt: at(), ...extra }),
  );
}
const eventsOf = (type: string) => env.h.container.journal.readAfter(0, 5000).filter((event) => event.eventType === type);
const newHandoff = async (extra: Record<string, unknown> = {}): Promise<HandoffDetail> =>
  unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "s", ...extra })).body);
const newMessage = async (): Promise<MessageRecord> =>
  unwrap((await env.send({ kind: "request", recipientId: env.contributor, content: "x" })).body);

describe("a verified sent after a timeout is sent, not unknown (D2)", () => {
  it("keeps the state sent, flags the conflict, refuses a retry and leaves the timeout in the history", async () => {
    await start();
    const handoff = await newHandoff();
    const id = handoff.message.messageId;
    record(id, "dispatch", "queued");
    record(id, "t", "timed_out");
    expect(unwrap((await env.message(id)).body).message.transportState).toBe("unknown");
    record(id, "s", "sent");
    const detail = unwrap((await env.message(id)).body);
    expect(detail.message.transportState).toBe("sent");
    expect(detail.message.evidenceConflict).toBe(true);
    expect(detail.attempts[0]).toMatchObject({ state: "sent", evidenceConflict: true });
    expect(detail.attempts[0]?.evidence.map((e) => e.outcome)).toEqual(["stored", "queued", "timed_out", "sent"]);
    expect(errorOf((await env.deliver(handoff.handoff.handoffId)).body).code).toBe("COLLABORATION_DELIVERY_IN_PROGRESS");
    expect(eventsOf("MessageEvidenceConflict")).toHaveLength(1);
    expect(eventsOf("MessageEvidenceConflict")[0]?.payload).toMatchObject({ messageId: id, conflicts: ["sent_and_timed_out"] });
  });

  it("gives the same state and the same flag whichever of the two arrives first", async () => {
    await start();
    const a = await newMessage();
    const b = await newMessage();
    record(a.messageId, "s", "sent");
    record(a.messageId, "t", "timed_out");
    record(b.messageId, "t", "timed_out");
    record(b.messageId, "s", "sent");
    for (const message of [a, b]) {
      const detail = unwrap((await env.message(message.messageId)).body);
      expect(detail.message.transportState).toBe("sent");
      expect(detail.message.evidenceConflict).toBe(true);
    }
  });
});

describe("failed and received contradict each other: the receipt wins, the failure stays, the conflict is flagged", () => {
  it("flags the message, the attempt and the handoff, and writes one conflict event", async () => {
    await start();
    const handoff = await newHandoff();
    const id = handoff.message.messageId;
    record(id, "f", "failed", { reasonCode: "recipient_gone" });
    expect(unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body).handoff.evidenceConflict).toBeUndefined();
    record(id, "r", "received");
    record(id, "r2", "received");
    const read = unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body);
    expect(read.message.transportState).toBe("received");
    expect(read.handoff).toMatchObject({ state: "delivered", evidenceConflict: true });
    expect(read.message.evidenceConflict).toBe(true);
    expect(read.message.evidence.map((e) => e.outcome)).toEqual(["stored", "failed", "received", "received"]);
    const conflicts = eventsOf("MessageEvidenceConflict");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      entityId: id,
      payload: { messageId: id, attempt: 1, evidenceId: "r", conflicts: ["failed_and_received"], handoffId: handoff.handoff.handoffId },
    });
  });

  it("a failure on one attempt and a receipt on its linked retry are not a conflict", async () => {
    await start();
    const handoff = await newHandoff();
    const id = handoff.message.messageId;
    record(id, "f", "failed");
    expect((await env.deliver(handoff.handoff.handoffId)).status).toBe(200);
    env.inTx((tx, ctx) =>
      recordTransportEvidence(tx, ctx, { messageId: id, attempt: 2, evidenceId: "r", outcome: "received", source: "transport.test", observedAt: at() }),
    );
    const read = unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body);
    expect(read.message.transportState).toBe("received");
    expect(read.message.evidenceConflict).toBeUndefined();
    expect(read.handoff.evidenceConflict).toBeUndefined();
    expect(eventsOf("MessageEvidenceConflict")).toHaveLength(0);
  });
});

describe("a receipt for a superseded handoff", () => {
  it("is stored and flagged, but the handoff stays superseded and HandoffDelivered is not published", async () => {
    await start();
    const first = await newHandoff({ summary: "v1" });
    const second = await newHandoff({ summary: "v2", supersedesHandoffId: first.handoff.handoffId });
    expect(unwrap((await env.handoffDetail(first.handoff.handoffId)).body).handoff.state).toBe("superseded");
    const before = eventsOf("HandoffDelivered").length;
    record(first.message.messageId, "late", "received");
    const read = unwrap((await env.handoffDetail(first.handoff.handoffId)).body);
    expect(read.handoff).toMatchObject({ state: "superseded", supersededByHandoffId: second.handoff.handoffId, evidenceConflict: true });
    expect(read.message).toMatchObject({ transportState: "received", evidenceConflict: true });
    expect(read.message.evidence.at(-1)).toMatchObject({ outcome: "received" });
    expect(eventsOf("HandoffDelivered")).toHaveLength(before);
    expect(eventsOf("MessageEvidenceConflict")[0]?.payload).toMatchObject({ conflicts: ["received_after_superseded"] });
    expect(errorOf((await env.deliver(first.handoff.handoffId)).body).code).toBe("COLLABORATION_HANDOFF_NOT_DELIVERABLE");
    const list = unwrap((await env.list(`taskId=${env.taskId}`)).body);
    expect(list.messages.find((m) => m.messageId === first.message.messageId)?.evidenceConflict).toBe(true);
  });
});

describe("the view shows what the source said (M6)", () => {
  it("every evidence row carries outcome, reasonCode and sourceSequence, in the message and in each attempt", async () => {
    await start();
    const message = await newMessage();
    record(message.messageId, "f1", "failed", { reasonCode: "recipient_gone", sourceSequence: 9 });
    const detail = unwrap((await env.message(message.messageId)).body);
    const failed = detail.message.evidence.at(-1);
    expect(failed).toMatchObject({ source: "transport.test", status: "verified", outcome: "failed", reasonCode: "recipient_gone", sourceSequence: 9 });
    expect(detail.attempts[0]?.evidence.at(-1)).toEqual(failed);
    expect(detail.message.evidence[0]).toMatchObject({ outcome: "stored", reasonCode: "no_transport" });
    expect(detail.message.evidence[0]?.sourceSequence).toBeUndefined();
    const listed = unwrap((await env.list()).body).messages.find((m) => m.messageId === message.messageId);
    expect(listed?.evidence.at(-1)).toEqual(failed);
  });
});
