import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordTransportEvidence,
  requestDeliveryAttempt,
  type MessageTransportPort,
  type TransportReport,
} from "../../src/server/application/collaboration/index.js";
import type { TransportEvidenceInput } from "../../src/server/application/collaboration/transportEvidence.js";
import {
  COLLABORATION_USER_ID,
  type HandoffDetail,
  type MessageRecord,
  type MessageTransportState,
  type TransportOutcome,
} from "../../src/shared/contracts/index.js";
import { errorOf, setupCollaboration, unwrap, type CollabEnv } from "./helpers/collaborationKit.js";

let env: CollabEnv;
const open: CollabEnv[] = [];

async function start(options: Parameters<typeof setupCollaboration>[0] = {}): Promise<CollabEnv> {
  env = await setupCollaboration(options);
  open.push(env);
  return env;
}

afterEach(async () => {
  for (const e of open.splice(0)) await e.close();
});

const at = (offsetMs = 0) => new Date(Date.parse("2026-12-06T10:00:00.000Z") + offsetMs).toISOString();

function evidence(
  messageId: string,
  evidenceId: string,
  outcome: TransportOutcome,
  extra: Partial<TransportEvidenceInput> = {},
): TransportEvidenceInput {
  return { messageId, attempt: 1, evidenceId, outcome, source: "transport.test", observedAt: at(), ...extra };
}

const record = (input: TransportEvidenceInput) => env.inTx((tx, ctx) => recordTransportEvidence(tx, ctx, input));

const stateOf = async (messageId: string): Promise<MessageTransportState> =>
  unwrap((await env.message(messageId)).body).message.transportState;

const count = (sql: string): number => (env.h.container.db.prepare(sql).get() as { n: number }).n;
const eventsOf = (type: string) => env.h.container.journal.readAfter(0, 5000).filter((event) => event.eventType === type);

async function newMessage(extra: Record<string, unknown> = {}): Promise<MessageRecord> {
  return unwrap((await env.send({ kind: "request", recipientId: env.contributor, content: "please do it", ...extra })).body);
}

async function newHandoff(extra: Record<string, unknown> = {}): Promise<HandoffDetail> {
  return unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "done", ...extra })).body);
}

describe("state comes from evidence (CE-004)", () => {
  it("a created message is only stored (state unknown, reason no_transport) and never queued, received, delivered or read", async () => {
    await start();
    const message = await newMessage();
    expect(message.transportState).toBe("unknown");
    expect(await stateOf(message.messageId)).toBe("unknown");
    expect(message.evidence).toEqual([expect.objectContaining({ outcome: "stored", reasonCode: "no_transport" })]);
    const view = JSON.stringify(unwrap((await env.message(message.messageId)).body));
    expect(view).not.toMatch(/received|delivered|"read"|"queued"/);
  });

  it("sent and received are written only when something records them, and received does not change anything else", async () => {
    await start();
    const message = await newMessage({ taskId: env.taskId });
    expect(record(evidence(message.messageId, "e-sent", "sent")).ok).toBe(true);
    expect(await stateOf(message.messageId)).toBe("sent");
    const taskBefore = env.h.container.db.prepare("SELECT * FROM tasks WHERE task_id = ?").get(env.taskId);
    expect(record(evidence(message.messageId, "e-rec", "received", { sourceSequence: 7 })).ok).toBe(true);
    expect(await stateOf(message.messageId)).toBe("received");
    expect(env.h.container.db.prepare("SELECT * FROM tasks WHERE task_id = ?").get(env.taskId)).toEqual(taskBefore);
    const detail = unwrap((await env.message(message.messageId)).body);
    expect(detail.message.evidence.map((e) => [e.source, e.status])).toEqual([
      ["collaboration.outbox", "verified"],
      ["transport.test", "verified"],
      ["transport.test", "verified"],
    ]);
  });

  it("a timeout is unknown (evidence status unknown), a verified failure is failed; neither is received", async () => {
    await start();
    const a = await newMessage();
    record(evidence(a.messageId, "t", "timed_out", { source: "collaboration.dispatcher", reasonCode: "timeout" }));
    const detailA = unwrap((await env.message(a.messageId)).body);
    expect(detailA.message.transportState).toBe("unknown");
    expect(detailA.message.evidence.at(-1)).toMatchObject({ source: "collaboration.dispatcher", status: "unknown" });
    const b = await newMessage();
    record(evidence(b.messageId, "f", "failed", { reasonCode: "recipient_gone" }));
    expect(await stateOf(b.messageId)).toBe("failed");
  });

  it("writes a MessageTransportRecorded event per new evidence, with the previous and new state", async () => {
    await start();
    const message = await newMessage();
    record(evidence(message.messageId, "e1", "sent"));
    const events = eventsOf("MessageTransportRecorded");
    expect(events.at(-1)?.payload).toMatchObject({
      messageId: message.messageId,
      attempt: 1,
      outcome: "sent",
      previousState: "unknown",
      state: "sent",
      stateChanged: true,
    });
  });
});

describe("duplicate, late and out-of-order evidence (CE-006)", () => {
  it("suppresses the same evidence id: no row, no event, same state", async () => {
    await start();
    const message = await newMessage();
    const first = record(evidence(message.messageId, "dup", "sent"));
    const eventsBefore = env.h.container.journal.latestSeq();
    const second = record(evidence(message.messageId, "dup", "sent"));
    expect(first.ok && first.data.recorded).toBe(true);
    expect(second.ok && second.data).toMatchObject({ recorded: false, state: "sent" });
    expect(env.h.container.journal.latestSeq()).toBe(eventsBefore);
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events WHERE evidence_id = 'dup'")).toBe(1);
  });

  it("the same evidence id with another outcome or attempt is a conflict that writes nothing", async () => {
    await start();
    const message = await newMessage();
    record(evidence(message.messageId, "x", "sent"));
    const conflict = record(evidence(message.messageId, "x", "received"));
    expect(conflict.ok).toBe(false);
    expect(errorOf(conflict as never).code).toBe("COLLABORATION_EVIDENCE_CONFLICT");
    expect(await stateOf(message.messageId)).toBe("sent");
  });

  it("keeps late evidence in the history but never moves the state down", async () => {
    await start();
    const message = await newMessage();
    record(evidence(message.messageId, "r", "received", { observedAt: at(5000) }));
    // older observations arrive afterwards
    record(evidence(message.messageId, "s", "sent", { observedAt: at(1000) }));
    record(evidence(message.messageId, "q", "queued", { observedAt: at(0), source: "collaboration.dispatcher" }));
    record(evidence(message.messageId, "t", "timed_out", { observedAt: at(2000) }));
    record(evidence(message.messageId, "f", "failed", { observedAt: at(3000) }));
    const detail = unwrap((await env.message(message.messageId)).body);
    expect(detail.message.transportState).toBe("received");
    expect(detail.attempts[0]?.evidence).toHaveLength(6);
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events")).toBe(6);
    const changes = eventsOf("MessageTransportRecorded").map((e) => (e.payload as { stateChanged: boolean }).stateChanged);
    expect(changes.slice(-4)).toEqual([false, false, false, false]);
  });

  it("every arrival order of the same evidence ends in the same state, and the state never decreases along the way", async () => {
    await start();
    const set: [string, TransportOutcome][] = [
      ["a", "sent"],
      ["b", "timed_out"],
      ["c", "failed"],
    ];
    const orders = [set, [set[2]!, set[0]!, set[1]!], [set[1]!, set[2]!, set[0]!], [set[0]!, set[2]!, set[1]!]] as const;
    const rank: Record<MessageTransportState, number> = { queued: 1, unknown: 2, sent: 3, failed: 4, received: 5 };
    for (const order of orders) {
      const message = await newMessage();
      let last = 1;
      for (const [id, outcome] of order) {
        record(evidence(message.messageId, id, outcome));
        const state = await stateOf(message.messageId);
        expect(rank[state]).toBeGreaterThanOrEqual(last);
        last = rank[state];
      }
      expect(await stateOf(message.messageId)).toBe("failed");
    }
  });

  it("refuses evidence for a message or attempt that does not exist, the reserved outbox source and malformed input", async () => {
    await start();
    const message = await newMessage();
    expect(errorOf(record(evidence(randomUUID(), "x", "sent")) as never).code).toBe("COLLABORATION_MESSAGE_NOT_FOUND");
    expect(errorOf(record(evidence(message.messageId, "x", "sent", { attempt: 9 })) as never).code).toBe("COLLABORATION_EVIDENCE_CONFLICT");
    expect(errorOf(record(evidence(message.messageId, "x", "sent", { source: "collaboration.outbox" })) as never).code).toBe("VALIDATION_FAILED");
    expect(errorOf(record(evidence(message.messageId, "x", "stored")) as never).code).toBe("VALIDATION_FAILED");
    expect(errorOf(record(evidence(message.messageId, "x", "queued")) as never).code).toBe("VALIDATION_FAILED");
    expect(errorOf(record(evidence(message.messageId, "outbox:attempt-2", "failed")) as never).code).toBe("VALIDATION_FAILED");
    expect(errorOf(record(evidence(message.messageId, "timeout:attempt-1", "sent")) as never).code).toBe("VALIDATION_FAILED");
    expect(errorOf(record(evidence(message.messageId, "x", "sent", { source: "Bad Source!" })) as never).code).toBe("VALIDATION_FAILED");
    expect(errorOf(record(evidence(message.messageId, "x", "sent", { observedAt: "yesterday" })) as never).code).toBe("VALIDATION_FAILED");
    expect(errorOf(record({ ...evidence(message.messageId, "x", "sent"), outcome: "delivered" } as never) as never).code).toBe("VALIDATION_FAILED");
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events")).toBe(1);
  });
});

describe("handoff delivery (FR-029, design §6)", () => {
  it("a fresh handoff is pending and `deliver` refuses to duplicate an attempt that is still waiting", async () => {
    await start();
    const handoff = await newHandoff();
    const res = await env.deliver(handoff.handoff.handoffId);
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe("COLLABORATION_DELIVERY_IN_PROGRESS");
    expect(count("SELECT COUNT(*) AS n FROM message_attempts")).toBe(1);
    record(evidence(handoff.message.messageId, "s", "sent"));
    expect(errorOf((await env.deliver(handoff.handoff.handoffId)).body).code).toBe("COLLABORATION_DELIVERY_IN_PROGRESS");
  });

  it("a receipt makes the handoff delivered, once (HandoffDelivered), and delivery is then refused", async () => {
    await start();
    const handoff = await newHandoff();
    record(evidence(handoff.message.messageId, "ack", "received"));
    record(evidence(handoff.message.messageId, "ack2", "received"));
    const read = unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body);
    expect(read.handoff.state).toBe("delivered");
    expect(read.message.transportState).toBe("received");
    expect(eventsOf("HandoffDelivered")).toHaveLength(1);
    expect(errorOf((await env.deliver(handoff.handoff.handoffId)).body).code).toBe("COLLABORATION_HANDOFF_NOT_DELIVERABLE");
  });

  it("after a verified failure the handoff is failed; deliver creates a LINKED attempt on the SAME message and keeps the history", async () => {
    await start();
    const handoff = await newHandoff();
    record(evidence(handoff.message.messageId, "sent-1", "sent"));
    record(evidence(handoff.message.messageId, "fail-1", "failed", { reasonCode: "recipient_gone" }));
    expect(unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body).handoff.state).toBe("failed");
    expect(eventsOf("HandoffDeliveryFailed")).toHaveLength(1);

    const res = await env.deliver(handoff.handoff.handoffId);
    expect(res.status).toBe(200);
    const after = unwrap(res.body);
    expect(after.handoff.state).toBe("pending");
    expect(after.message.messageId).toBe(handoff.message.messageId);
    expect(after.message.transportState).toBe("unknown");
    expect(count("SELECT COUNT(*) AS n FROM messages")).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM handoffs")).toBe(1);

    const detail = unwrap((await env.message(handoff.message.messageId)).body);
    expect(detail.attempts.map((a) => [a.attempt, a.retryOfAttempt, a.state])).toEqual([
      [1, undefined, "failed"],
      [2, 1, "unknown"],
    ]);
    expect(detail.attempts[0]?.evidence.map((e) => e.status)).toEqual(["verified", "verified", "verified"]);
    expect(eventsOf("HandoffDeliveryRequested")).toHaveLength(1);
    expect(eventsOf("MessageTransportRecorded").at(-1)?.payload).toMatchObject({ attempt: 2, retryOfAttempt: 1, outcome: "stored" });

    const again = await env.deliver(handoff.handoff.handoffId);
    expect(errorOf(again.body).code).toBe("COLLABORATION_DELIVERY_IN_PROGRESS");
    expect(count("SELECT COUNT(*) AS n FROM message_attempts")).toBe(2);
  });

  it("after an unknown result (timeout) the retry is linked too, and a late receipt of the OLD attempt still wins", async () => {
    await start();
    const handoff = await newHandoff();
    record(evidence(handoff.message.messageId, "t1", "timed_out", { source: "collaboration.dispatcher" }));
    expect(unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body).handoff.state).toBe("pending");
    expect((await env.deliver(handoff.handoff.handoffId)).status).toBe(200);
    record(evidence(handoff.message.messageId, "late-ack", "received", { attempt: 1 }));
    const read = unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body);
    expect(read.message.transportState).toBe("received");
    expect(read.handoff.state).toBe("delivered");
  });

  it("replaying a deliver commandId returns the stored result and adds no attempt", async () => {
    await start();
    const handoff = await newHandoff();
    record(evidence(handoff.message.messageId, "f", "failed"));
    const commandId = randomUUID();
    const first = await env.deliver(handoff.handoff.handoffId, commandId);
    const second = await env.deliver(handoff.handoff.handoffId, commandId);
    expect(unwrap(second.body)).toEqual(unwrap(first.body));
    expect(count("SELECT COUNT(*) AS n FROM message_attempts")).toBe(2);
  });

  it("a superseded handoff cannot be delivered; an unknown one is 404", async () => {
    await start();
    const first = await newHandoff();
    record(evidence(first.message.messageId, "f", "failed"));
    await newHandoff({ supersedesHandoffId: first.handoff.handoffId, summary: "v2" });
    const res = await env.deliver(first.handoff.handoffId);
    expect(errorOf(res.body).code).toBe("COLLABORATION_HANDOFF_NOT_DELIVERABLE");
    const missing = await env.deliver(randomUUID());
    expect(missing.status).toBe(404);
  });

  it("the service refuses a retry attempt while the latest attempt is queued or sent, and after a receipt", async () => {
    await start();
    const message = await newMessage();
    const queued = env.inTx((tx, ctx) => requestDeliveryAttempt(tx, ctx, message.messageId, COLLABORATION_USER_ID));
    expect(errorOf(queued as never).code).toBe("COLLABORATION_DELIVERY_IN_PROGRESS");
    record(evidence(message.messageId, "r", "received"));
    const received = env.inTx((tx, ctx) => requestDeliveryAttempt(tx, ctx, message.messageId, COLLABORATION_USER_ID));
    expect(errorOf(received as never).code).toBe("COLLABORATION_HANDOFF_NOT_DELIVERABLE");
  });
});

describe("agent path of the service (not reachable from the browser)", () => {
  it("records a message FROM an agent with its role; the browser path cannot produce the same record", async () => {
    await start();
    const res = env.inTx((tx, ctx) =>
      env.service.recordFromAgent(tx, ctx, {
        senderAgentId: env.contributor,
        kind: "report",
        recipientId: env.owner,
        content: "done",
        taskId: env.taskId,
        sessionId: env.sessionId,
      }),
    );
    expect(res.ok).toBe(true);
    const message = res.ok ? res.data : undefined;
    expect(message).toMatchObject({
      senderId: env.contributor,
      senderKind: "agent",
      senderRole: "contributor",
      recipientId: env.owner,
      recipientRole: "owner",
      transportState: "unknown",
      taskId: env.taskId,
    });
    expect(count("SELECT COUNT(*) AS n FROM messages WHERE origin = 'agent'")).toBe(1);
  });

  it("refuses an agent that does not exist, was deleted, has no role on the task, or uses another agent's session", async () => {
    await start();
    const base = { kind: "report" as const, recipientId: env.owner, content: "x" };
    const send = (extra: Record<string, unknown>) =>
      env.inTx((tx, ctx) => env.service.recordFromAgent(tx, ctx, { ...base, ...extra } as never));
    expect(errorOf(send({ senderAgentId: randomUUID() }) as never).code).toBe("COLLABORATION_SENDER_INVALID");
    expect(errorOf(send({ senderAgentId: env.outsider, taskId: env.taskId }) as never).code).toBe("COLLABORATION_SENDER_INVALID");
    expect(errorOf(send({ senderAgentId: env.reviewer, sessionId: env.sessionId }) as never).code).toBe("COLLABORATION_CONTEXT_MISMATCH");
    expect(errorOf(send({ senderAgentId: env.owner, recipientId: env.owner }) as never).code).toBe("COLLABORATION_RECIPIENT_INVALID");
    expect(errorOf(send({ senderAgentId: env.contributor, runId: randomUUID() }) as never).code).toBe("COLLABORATION_RUN_NOT_FOUND");
    expect(count("SELECT COUNT(*) AS n FROM messages")).toBe(0);
  });

  it("a content that mentions an agent id as sender does not matter: the agent path takes its sender from the caller, not from the text", async () => {
    await start();
    const res = env.inTx((tx, ctx) =>
      env.service.recordFromAgent(tx, ctx, {
        senderAgentId: env.contributor,
        kind: "report",
        recipientId: env.owner,
        content: `from ${env.owner}`,
      }),
    );
    expect(res.ok && res.data.senderId).toBe(env.contributor);
  });

  it("records an agent handoff and deduplicates it by idempotency key per sender", async () => {
    await start();
    const input = {
      senderAgentId: env.contributor,
      recipientId: env.owner,
      taskId: env.taskId,
      summary: "s",
      idempotencyKey: "agent-h",
    };
    const a = env.inTx((tx, ctx) => env.service.recordHandoffFromAgent(tx, ctx, input));
    const b = env.inTx((tx, ctx) => env.service.recordHandoffFromAgent(tx, ctx, input));
    expect(a.ok && b.ok && a.data.handoff.handoffId === b.data.handoff.handoffId).toBe(true);
    expect(count("SELECT COUNT(*) AS n FROM handoffs")).toBe(1);
  });
});

describe("dispatcher with a transport (port; none by default)", () => {
  function fakeTransport(
    script: (request: { messageId: string; attempt: number }, signal: AbortSignal) => TransportReport[] | Promise<TransportReport[]>,
  ) {
    const calls: { messageId: string; attempt: number; recipientId: string }[] = [];
    const transport: MessageTransportPort = {
      name: "transport.fake",
      deliver: (request, signal) => {
        calls.push({ messageId: request.messageId, attempt: request.attempt, recipientId: request.recipientId });
        return Promise.resolve().then(() => script(request, signal));
      },
    };
    return { transport, calls };
  }
  const idle = () => env.h.container.collaboration.dispatcher?.idle() ?? Promise.resolve();

  it("without a transport there is no dispatcher and a message stays unknown with the reason no_transport", async () => {
    await start();
    expect(env.h.container.collaboration.dispatcher).toBeUndefined();
    const message = await newMessage();
    expect(await stateOf(message.messageId)).toBe("unknown");
  });

  it("hands a queued attempt to the transport after commit and stores only what it reports", async () => {
    const { transport, calls } = fakeTransport((request) => [
      { evidenceId: `sent-${request.attempt}`, outcome: "sent", observedAt: at(), sourceSequence: 1 },
    ]);
    await start({ collaboration: { transport } });
    const message = await newMessage();
    await idle();
    expect(calls).toEqual([{ messageId: message.messageId, attempt: 1, recipientId: env.contributor }]);
    const detail = unwrap((await env.message(message.messageId)).body);
    expect(detail.message.transportState).toBe("sent");
    expect(detail.message.evidence.map((e) => [e.source, e.outcome])).toEqual([
      ["collaboration.outbox", "stored"],
      ["collaboration.dispatcher", "queued"],
      ["transport.fake", "sent"],
    ]);
  });

  it("`received` appears only when the transport reports a receipt", async () => {
    const { transport } = fakeTransport(() => [
      { evidenceId: "s", outcome: "sent", observedAt: at() },
      { evidenceId: "r", outcome: "received", observedAt: at(10) },
    ]);
    await start({ collaboration: { transport } });
    const handoff = await newHandoff();
    await idle();
    expect(unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body).handoff.state).toBe("delivered");
  });

  it("does not dispatch to the user, and a transport that reports the same evidence twice is stored once", async () => {
    const { transport, calls } = fakeTransport(() => [
      { evidenceId: "same", outcome: "sent", observedAt: at() },
      { evidenceId: "same", outcome: "sent", observedAt: at() },
    ]);
    await start({ collaboration: { transport } });
    const toAgent = await newMessage();
    await idle();
    expect(calls).toHaveLength(1);
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events WHERE evidence_id = 'transport.fake:same'")).toBe(1);
    expect(await stateOf(toAgent.messageId)).toBe("sent");
    const fromAgentToUser = env.inTx((tx, ctx) =>
      env.service.recordFromAgent(tx, ctx, { senderAgentId: env.owner, kind: "report", recipientId: COLLABORATION_USER_ID, content: "hi" }),
    );
    expect(fromAgentToUser.ok).toBe(true);
    await idle();
    expect(calls).toHaveLength(1);
  });

  it("a transport that throws leaves the message unknown (not failed), source collaboration.dispatcher", async () => {
    const { transport } = fakeTransport(() => {
      throw new Error("socket closed");
    });
    await start({ collaboration: { transport } });
    const message = await newMessage();
    await idle();
    const detail = unwrap((await env.message(message.messageId)).body);
    expect(detail.message.transportState).toBe("unknown");
    expect(detail.message.evidence.at(-1)).toMatchObject({ source: "collaboration.dispatcher", status: "unknown" });
    expect(JSON.stringify(detail)).not.toContain("socket closed");
  });

  it("a transport that never answers is unknown after the timeout; a late receipt is still stored and wins", async () => {
    let release: (reports: TransportReport[]) => void = () => undefined;
    const pending = new Promise<TransportReport[]>((resolve) => {
      release = resolve;
    });
    const { transport } = fakeTransport(() => pending);
    await start({ collaboration: { transport, deliveryTimeoutMs: 20 } });
    const message = await newMessage();
    await idle();
    expect(await stateOf(message.messageId)).toBe("unknown");
    release([{ evidenceId: "late", outcome: "received", observedAt: at() }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await stateOf(message.messageId)).toBe("received");
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events")).toBe(4);
  });

  it("a retry (deliver after a failure) reaches the transport once per attempt: no duplicated side effect", async () => {
    let mode: "fail" | "send" = "fail";
    const { transport, calls } = fakeTransport((request) => [
      mode === "fail"
        ? { evidenceId: `f-${request.attempt}`, outcome: "failed", observedAt: at(), reasonCode: "refused" }
        : { evidenceId: `s-${request.attempt}`, outcome: "sent", observedAt: at(20) },
    ]);
    await start({ collaboration: { transport } });
    const handoff = await newHandoff();
    await idle();
    expect(unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body).handoff.state).toBe("failed");
    mode = "send";
    expect((await env.deliver(handoff.handoff.handoffId)).status).toBe(200);
    await idle();
    expect(calls.map((c) => c.attempt)).toEqual([1, 2]);
    const read = unwrap((await env.handoffDetail(handoff.handoff.handoffId)).body);
    expect(read.message.transportState).toBe("sent");
    expect(read.handoff.state).toBe("pending");
    expect(count("SELECT COUNT(*) AS n FROM messages")).toBe(1);
  });

  it("evidence that the transport reports with a malformed shape is refused and does not corrupt the history", async () => {
    const { transport } = fakeTransport(() => [
      { evidenceId: "ok", outcome: "sent", observedAt: at() },
      { evidenceId: "bad", outcome: "sent", observedAt: "not-a-time" },
    ]);
    const errors: unknown[] = [];
    await start({ collaboration: { transport, onError: (error) => errors.push(error) } });
    const message = await newMessage();
    await idle();
    expect(await stateOf(message.messageId)).toBe("sent");
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events WHERE evidence_id = 'transport.fake:bad'")).toBe(0);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("invalid transport report");
  });
});
