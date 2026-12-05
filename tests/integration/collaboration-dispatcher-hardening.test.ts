import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TransportDispatcher,
  type MessageTransportPort,
  type TransportDispatchRequest,
  type TransportReport,
} from "../../src/server/application/collaboration/index.js";
import type { MessageTransportState } from "../../src/shared/contracts/index.js";
import { detailResult, errorOf, setupCollaboration, unwrap, type CollabEnv } from "./helpers/collaborationKit.js";
import { get } from "./helpers/agentsKit.js";
import { startHarness, type Harness } from "./helpers/harness.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const open: CollabEnv[] = [];
let env: CollabEnv;
async function start(options: Parameters<typeof setupCollaboration>[0] = {}): Promise<CollabEnv> {
  env = await setupCollaboration(options);
  open.push(env);
  return env;
}

const rejections: unknown[] = [];
const onRejection = (reason: unknown): void => {
  rejections.push(reason);
};
process.on("unhandledRejection", onRejection);

afterEach(async () => {
  vi.restoreAllMocks();
  for (const e of open.splice(0)) await e.close();
  expect(rejections, "no promise may be left rejected and unhandled").toEqual([]);
  rejections.length = 0;
});

const at = () => new Date().toISOString();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const count = (sql: string): number => (env.h.container.db.prepare(sql).get() as { n: number }).n;
const idle = () => env.h.container.collaboration.dispatcher?.idle() ?? Promise.resolve();
const stateOf = async (id: string): Promise<MessageTransportState> => unwrap((await env.message(id)).body).message.transportState;
const evidenceOf = async (id: string) => unwrap((await env.message(id)).body).message.evidence;
const newMessage = async (extra: Record<string, unknown> = {}) =>
  unwrap((await env.send({ kind: "request", recipientId: env.contributor, content: "x", ...extra })).body);
const newHandoff = async () => unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "s" })).body);
const settled = async (promise: Promise<unknown>, ms = 400): Promise<"settled" | "hangs"> =>
  Promise.race([promise.then(() => "settled" as const), sleep(ms).then(() => "hangs" as const)]);

const wrongShapes: [string, () => Promise<TransportReport[]>][] = [
  ["undefined instead of a list", () => Promise.resolve(undefined as unknown as TransportReport[])],
  ["an object instead of a list", () => Promise.resolve({ evidenceId: "e" } as unknown as TransportReport[])],
  [
    "a reasonCode that is not a string",
    () => Promise.resolve([{ evidenceId: "e", outcome: "sent", observedAt: at(), reasonCode: 42 as unknown as string }]),
  ],
  [
    "a field it may not set",
    () => Promise.resolve([{ evidenceId: "e", outcome: "sent", observedAt: at(), source: "collaboration.outbox" } as unknown as TransportReport]),
  ],
  [
    "an outcome only the owner may write",
    () => Promise.resolve([{ evidenceId: "e", outcome: "queued", observedAt: at() } as unknown as TransportReport]),
  ],
  ["a null entry", () => Promise.resolve([null as unknown as TransportReport])],
];

describe("a transport that answers badly cannot crash or stall the dispatcher", () => {
  for (const [label, answer] of wrongShapes) {
    it(`${label}: no unhandled rejection, idle() settles, the attempt ends as timed_out (unknown) with an honest reason`, async () => {
      const errors: unknown[] = [];
      const transport: MessageTransportPort = { name: "transport.bad", deliver: answer };
      await start({ collaboration: { transport, deliveryTimeoutMs: 5_000, onError: (error) => errors.push(error) } });
      const message = await newMessage();
      expect(await settled(idle())).toBe("settled");
      expect(await stateOf(message.messageId)).toBe("unknown");
      const last = (await evidenceOf(message.messageId)).at(-1);
      expect(last).toMatchObject({ source: "collaboration.dispatcher", outcome: "timed_out", status: "unknown" });
      expect(["invalid_report", "empty_report"]).toContain(last?.reasonCode);
      expect(errors.length).toBeGreaterThan(0);
      expect(count("SELECT COUNT(*) AS n FROM message_transport_events WHERE source = 'transport.bad'")).toBe(0);
    });
  }

  it("a transport that answers with an empty list ends the attempt as timed_out, and a linked retry is then possible", async () => {
    const transport: MessageTransportPort = { name: "transport.empty", deliver: () => Promise.resolve([]) };
    await start({ collaboration: { transport } });
    const handoff = await newHandoff();
    await idle();
    expect(await stateOf(handoff.message.messageId)).toBe("unknown");
    expect((await evidenceOf(handoff.message.messageId)).at(-1)).toMatchObject({ outcome: "timed_out", reasonCode: "empty_report" });
    expect((await env.deliver(handoff.handoff.handoffId)).status).toBe(200);
  });

  it("a transport that rejects or throws synchronously ends the attempt as timed_out with reason transport_error", async () => {
    let mode: "reject" | "throw" = "reject";
    const transport: MessageTransportPort = {
      name: "transport.err",
      deliver: () => {
        if (mode === "throw") throw new Error("boom");
        return Promise.reject(new Error("closed"));
      },
    };
    await start({ collaboration: { transport } });
    const first = await newMessage();
    await idle();
    mode = "throw";
    const second = await newMessage();
    await idle();
    for (const message of [first, second]) {
      expect(await stateOf(message.messageId)).toBe("unknown");
      expect((await evidenceOf(message.messageId)).at(-1)).toMatchObject({ outcome: "timed_out", reasonCode: "transport_error" });
    }
  });

  it("accepts the valid reports of an answer and refuses only the bad ones", async () => {
    const errors: unknown[] = [];
    const transport: MessageTransportPort = {
      name: "transport.mixed",
      deliver: () =>
        Promise.resolve([
          { evidenceId: "ok", outcome: "sent", observedAt: at() },
          { evidenceId: "bad", outcome: "sent", observedAt: "yesterday" },
        ]),
    };
    await start({ collaboration: { transport, onError: (error) => errors.push(error) } });
    const message = await newMessage();
    await idle();
    expect(await stateOf(message.messageId)).toBe("sent");
    expect(errors).toHaveLength(1);
  });
});

describe("a transport cannot choose what the evidence says about it", () => {
  it("an evidenceId that imitates an owner id is stored under the transport's own prefix, and a retry still works", async () => {
    const transport: MessageTransportPort = {
      name: "transport.poison",
      deliver: (request) =>
        Promise.resolve([{ evidenceId: `outbox:attempt-${request.attempt + 1}`, outcome: "failed", observedAt: at() }]),
    };
    await start({ collaboration: { transport } });
    const handoff = await newHandoff();
    await idle();
    const rows = env.h.container.db
      .prepare("SELECT evidence_id, source FROM message_transport_events WHERE message_id = ? ORDER BY seq")
      .all(handoff.message.messageId) as { evidence_id: string; source: string }[];
    expect(rows.map((row) => row.evidence_id)).toEqual(["outbox:attempt-1", "dispatch:attempt-1", "transport.poison:outbox:attempt-2"]);
    const retry = await env.deliver(handoff.handoff.handoffId);
    expect(retry.status).toBe(200);
    await idle();
    expect(unwrap((await env.message(handoff.message.messageId)).body).attempts).toHaveLength(2);
  });

  it("a transport that keeps reporting an outcome it may not report (queued) is called once, not in a loop", async () => {
    let calls = 0;
    const transport: MessageTransportPort = {
      name: "transport.loop",
      deliver: () => {
        calls += 1;
        return Promise.resolve([{ evidenceId: `e-${calls}`, outcome: "queued", observedAt: at() } as unknown as TransportReport]);
      },
    };
    await start({ collaboration: { transport, onError: () => undefined } });
    await newMessage();
    await idle();
    await sleep(100);
    await idle();
    expect(calls).toBe(1);
  });

  it("the evidence of a transport is attributed to the transport name, whatever the report says", async () => {
    const transport: MessageTransportPort = {
      name: "transport.named",
      deliver: () => Promise.resolve([{ evidenceId: "a", outcome: "received", observedAt: at(), sourceSequence: 3, reasonCode: "acked" }]),
    };
    await start({ collaboration: { transport } });
    const message = await newMessage();
    await idle();
    expect((await evidenceOf(message.messageId)).at(-1)).toMatchObject({
      source: "transport.named",
      outcome: "received",
      sourceSequence: 3,
      reasonCode: "acked",
    });
  });

  it("refuses a transport whose name belongs to the owner or is not a plain identifier", async () => {
    for (const name of ["outbox", "timeout", "collaboration.dispatcher", "collaboration", "Bad Name", ""]) {
      await expect(
        setupCollaboration({ collaboration: { transport: { name, deliver: () => Promise.resolve([]) } } }),
        name,
      ).rejects.toThrow(/transport name/);
    }
  });
});

describe("the dispatcher never runs inside the publish call stack", () => {
  it("publishes the events of a message in ascending order even when the transport throws synchronously", async () => {
    const transport: MessageTransportPort = {
      name: "transport.sync",
      deliver: () => {
        throw new Error("boom");
      },
    };
    await start({ collaboration: { transport } });
    const seen: number[] = [];
    env.h.container.bus.subscribe((event) => {
      seen.push(event.seq);
    });
    await newHandoff();
    await idle();
    expect(seen.length).toBeGreaterThanOrEqual(4);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("neither calls the transport nor writes inside the unit of work that created the message", async () => {
    const calls: TransportDispatchRequest[] = [];
    const transport: MessageTransportPort = {
      name: "transport.defer",
      deliver: (request) => {
        calls.push(request);
        return Promise.resolve([{ evidenceId: "s", outcome: "sent", observedAt: at() }]);
      },
    };
    await start({ collaboration: { transport } });
    const created = env.inTx((tx, ctx) =>
      env.service.recordFromAgent(tx, ctx, { senderAgentId: env.contributor, kind: "report", recipientId: env.owner, content: "x" }),
    );
    expect(created.ok).toBe(true);
    expect(calls).toHaveLength(0);
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events")).toBe(1);
    await idle();
    expect(calls).toHaveLength(1);
    expect(count("SELECT COUNT(*) AS n FROM message_transport_events")).toBe(3);
  });
});

describe("queued is only claimed for a real hand-over (D1)", () => {
  it("is unknown (stored) before and without a hand-over, queued while the transport has the attempt, then follows the evidence", async () => {
    let release: (reports: TransportReport[]) => void = () => undefined;
    const pending = new Promise<TransportReport[]>((resolve) => {
      release = resolve;
    });
    const transport: MessageTransportPort = { name: "transport.slow", deliver: () => pending };
    await start({ collaboration: { transport, deliveryTimeoutMs: 5_000 } });
    const message = env.inTx((tx, ctx) =>
      env.service.recordFromAgent(tx, ctx, { senderAgentId: env.contributor, kind: "report", recipientId: env.owner, content: "x" }),
    );
    if (!message.ok) throw new Error("expected success");
    expect(message.data.transportState).toBe("unknown");
    expect(message.data.evidence).toEqual([expect.objectContaining({ outcome: "stored" })]);
    expect(message.data.evidence[0]?.reasonCode).toBeUndefined();
    await sleep(40);
    expect(await stateOf(message.data.messageId)).toBe("queued");
    expect((await evidenceOf(message.data.messageId)).map((e) => e.outcome)).toEqual(["stored", "queued"]);
    release([{ evidenceId: "s", outcome: "sent", observedAt: at() }]);
    await idle();
    expect(await stateOf(message.data.messageId)).toBe("sent");
  });

  it("a recipient that is the user never reaches the transport: unknown with reason recipient_not_agent", async () => {
    const calls: string[] = [];
    const transport: MessageTransportPort = {
      name: "transport.any",
      deliver: (request) => {
        calls.push(request.messageId);
        return Promise.resolve([]);
      },
    };
    await start({ collaboration: { transport } });
    const toUser = env.inTx((tx, ctx) =>
      env.service.recordFromAgent(tx, ctx, {
        senderAgentId: env.owner,
        kind: "report",
        recipientId: "00000000-0000-4000-8000-000000000001",
        content: "hi",
      }),
    );
    if (!toUser.ok) throw new Error("expected success");
    await idle();
    expect(calls).toEqual([]);
    expect(await stateOf(toUser.data.messageId)).toBe("unknown");
    expect((await evidenceOf(toUser.data.messageId))[0]).toMatchObject({ outcome: "stored", reasonCode: "recipient_not_agent" });
  });

  it("without a transport a handoff can neither be delivered nor retried, and says why", async () => {
    await start();
    const handoff = await newHandoff();
    expect(handoff.message.evidence[0]).toMatchObject({ outcome: "stored", reasonCode: "no_transport" });
    expect(errorOf((await env.deliver(handoff.handoff.handoffId)).body).code).toBe("COLLABORATION_DELIVERY_IN_PROGRESS");
  });

  it("an attempt that stays queued longer than the stale period is closed with timed_out, and a retry becomes possible", async () => {
    const transport: MessageTransportPort = { name: "transport.never", deliver: () => new Promise<TransportReport[]>(() => undefined) };
    await start({ collaboration: { transport, deliveryTimeoutMs: 60_000, queuedStaleMs: 60, sweepIntervalMs: 20 } });
    const handoff = await newHandoff();
    await sleep(30);
    expect(await stateOf(handoff.message.messageId)).toBe("queued");
    expect(errorOf((await env.deliver(handoff.handoff.handoffId)).body).code).toBe("COLLABORATION_DELIVERY_IN_PROGRESS");
    await sleep(250);
    expect(await stateOf(handoff.message.messageId)).toBe("unknown");
    expect((await evidenceOf(handoff.message.messageId)).at(-1)).toMatchObject({
      source: "collaboration.dispatcher",
      outcome: "timed_out",
      reasonCode: "stale_queued",
    });
    expect((await env.deliver(handoff.handoff.handoffId)).status).toBe(200);
  });

  it("the sweep never touches an attempt that was already answered or is younger than the stale period", async () => {
    let calls = 0;
    const transport: MessageTransportPort = {
      name: "transport.mixed",
      deliver: () => {
        calls += 1;
        return calls === 1
          ? Promise.resolve([{ evidenceId: "s", outcome: "sent", observedAt: at() }])
          : new Promise<TransportReport[]>(() => undefined);
      },
    };
    await start({ collaboration: { transport, deliveryTimeoutMs: 60_000, queuedStaleMs: 60_000, sweepIntervalMs: 60_000 } });
    const answered = await newMessage();
    const waiting = await newMessage();
    await sleep(60);
    expect(env.h.container.collaboration.dispatcher?.sweep()).toBe(0);
    expect(await stateOf(answered.messageId)).toBe("sent");
    expect(await stateOf(waiting.messageId)).toBe("queued");
  });

  describe("restart", () => {
    const tmpDirs: string[] = [];
    const reopened: Harness[] = [];
    afterEach(async () => {
      for (const h of reopened.splice(0)) await h.close();
      for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });
    const tempDb = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-collab-restart-"));
      tmpDirs.push(dir);
      return { dir, dbPath: path.join(dir, "app.db") };
    };
    const detailOf = async (h: Harness, auth: Awaited<ReturnType<Harness["login"]>>, messageId: string) => {
      const parsed = detailResult.parse((await get(h, auth, `/api/collaboration/messages/${messageId}`)).body);
      return unwrap(parsed);
    };

    it("closes what the previous process left queued, or stored with a route but never handed over", async () => {
      const { dir, dbPath } = tempDb();
      const transport: MessageTransportPort = { name: "transport.hang", deliver: () => new Promise<TransportReport[]>(() => undefined) };
      const first = await setupCollaboration({ dbPath, dataDir: dir, collaboration: { transport, deliveryTimeoutMs: 60_000 } });
      const handedOver = unwrap((await first.send({ kind: "request", recipientId: first.contributor, content: "a" })).body);
      await sleep(40);
      expect(unwrap((await first.message(handedOver.messageId)).body).message.transportState).toBe("queued");
      const neverHandedOver = first.inTx((tx, ctx) =>
        first.service.recordFromAgent(tx, ctx, { senderAgentId: first.owner, kind: "report", recipientId: first.contributor, content: "b" }),
      );
      if (!neverHandedOver.ok) throw new Error("expected success");
      const ids = [handedOver.messageId, neverHandedOver.data.messageId];
      await first.close();

      const second = await startHarness({ dbPath, dataDir: dir });
      reopened.push(second);
      const auth = await second.login();
      for (const id of ids) {
        const detail = await detailOf(second, auth, id);
        expect(detail.message.transportState, id).toBe("unknown");
        expect(detail.message.evidence.at(-1), id).toMatchObject({ outcome: "timed_out", reasonCode: "restart" });
      }
    });

    it("does not touch a message that was only stored because there is no transport", async () => {
      const { dir, dbPath } = tempDb();
      const first = await setupCollaboration({ dbPath, dataDir: dir });
      const stored = unwrap((await first.send({ kind: "request", recipientId: first.contributor, content: "a" })).body);
      await first.close();
      const second = await startHarness({ dbPath, dataDir: dir });
      reopened.push(second);
      const detail = await detailOf(second, await second.login(), stored.messageId);
      expect(detail.message.evidence.map((e) => e.outcome)).toEqual(["stored"]);
    });
  });
});

describe("idempotency of a delivery attempt (L3)", () => {
  it("gives every attempt a stable key, so a transport can de-duplicate a retry that overlaps the first call", async () => {
    const calls: TransportDispatchRequest[] = [];
    const signals: AbortSignal[] = [];
    const resolvers: (() => void)[] = [];
    const transport: MessageTransportPort = {
      name: "transport.slow",
      deliver: (request, signal) => {
        calls.push(request);
        signals.push(signal);
        return new Promise((resolve) => resolvers.push(() => resolve([{ evidenceId: `s${request.attempt}`, outcome: "sent", observedAt: at() }])));
      },
    };
    await start({ collaboration: { transport, deliveryTimeoutMs: 30 } });
    const handoff = await newHandoff();
    await sleep(120);
    expect(await stateOf(handoff.message.messageId)).toBe("unknown");
    expect((await env.deliver(handoff.handoff.handoffId)).status).toBe(200);
    await sleep(40);
    expect(calls.map((c) => c.attempt)).toEqual([1, 2]);
    expect(calls.map((c) => c.idempotencyKey)).toEqual([`${handoff.message.messageId}:1`, `${handoff.message.messageId}:2`]);
    expect(new Set(calls.map((c) => c.messageId)).size).toBe(1);
    expect(signals[0]?.aborted).toBe(true);
    for (const resolve of resolvers) resolve();
    await sleep(40);
    expect(await stateOf(handoff.message.messageId)).toBe("sent");
  });

  it("hands one attempt over once even when the same trigger arrives twice", async () => {
    const calls: TransportDispatchRequest[] = [];
    const transport: MessageTransportPort = {
      name: "transport.once",
      deliver: (request) => {
        calls.push(request);
        return Promise.resolve([{ evidenceId: "s", outcome: "sent", observedAt: at() }]);
      },
    };
    await start({ collaboration: { transport } });
    const message = await newMessage();
    await idle();
    const events = env.h.container.journal.readAfter(0, 5000).filter((event) => event.entityId === message.messageId);
    const created = events.find((event) => event.eventType === "MessageCreated");
    if (created === undefined) throw new Error("no event");
    env.h.container.bus.publish(created);
    await idle();
    expect(calls).toHaveLength(1);
  });
});

describe("timers and shutdown (L6)", () => {
  it("every timer of the dispatcher is unref'd, and dispose() clears them and releases idle()", async () => {
    const handles: { hasRef(): boolean }[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const realSetInterval = globalThis.setInterval;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      const handle = realSetTimeout(fn, ms, ...args);
      if (ms === 54_321) handles.push(handle as unknown as { hasRef(): boolean });
      return handle;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      const handle = realSetInterval(fn, ms, ...args);
      if (ms === 12_345) handles.push(handle as unknown as { hasRef(): boolean });
      return handle;
    }) as typeof setInterval);
    const transport: MessageTransportPort = { name: "transport.never", deliver: () => new Promise<TransportReport[]>(() => undefined) };
    await start({ collaboration: { transport, deliveryTimeoutMs: 54_321, sweepIntervalMs: 12_345 } });
    await newMessage();
    await sleep(40);
    expect(handles).toHaveLength(2);
    expect(handles.map((handle) => handle.hasRef())).toEqual([false, false]);
    const pendingIdle = idle();
    env.h.container.collaboration.detach();
    expect(await settled(pendingIdle)).toBe("settled");
  });

  it("a dispatcher built directly refuses to start work after dispose", async () => {
    await start();
    const calls: string[] = [];
    const dispatcher = new TransportDispatcher({
      uow: env.h.container,
      transport: { name: "transport.direct", deliver: (request) => (calls.push(request.messageId), Promise.resolve([])) },
      clock: Date.now,
      timeoutMs: 1_000,
    });
    dispatcher.attach();
    dispatcher.dispose();
    await newMessage();
    await dispatcher.idle();
    expect(calls).toEqual([]);
  });
});
