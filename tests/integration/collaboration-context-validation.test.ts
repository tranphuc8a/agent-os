import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { COLLABORATION_USER_ID, type SessionLifecycle } from "../../src/shared/contracts/index.js";
import type { RunLookupPort } from "../../src/server/application/collaboration/index.js";
import { insertSession } from "../../src/server/infrastructure/sqlite/sessionRepository.js";
import { createAgent } from "./helpers/agentsKit.js";
import { command, errorOf, setupCollaboration, unwrap, type CollabEnv } from "./helpers/collaborationKit.js";
import { seedRuntime } from "./helpers/sessionsKit.js";
import { createTask, setStatus } from "./helpers/tasksKit.js";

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

const count = (sql: string): number => (env.h.container.db.prepare(sql).get() as { n: number }).n;
const messages = () => count("SELECT COUNT(*) AS n FROM messages");
const request = (extra: Record<string, unknown> = {}) => ({ kind: "request", recipientId: env.owner, content: "x", ...extra });
const otherTask = async () => (await createTask(env.h, env.auth, env.projectId, { ownerAgentId: env.owner, contributorAgentIds: [env.contributor] })).task.taskId;
const fromAgent = (input: Record<string, unknown>) =>
  env.inTx((tx, ctx) => env.service.recordFromAgent(tx, ctx, { kind: "report", content: "x", ...input } as never));
const handoffFromAgent = (input: Record<string, unknown>) =>
  env.inTx((tx, ctx) => env.service.recordHandoffFromAgent(tx, ctx, { summary: "s", ...input } as never));

describe("recipient must be the user or an active agent with a role on the task (M3)", () => {
  it("refuses a draft, a disabled and a deleted agent: nothing is stored", async () => {
    await start();
    const draft = (await createAgent(env.h, env.auth, { name: "Drafty", lifecycle: "draft" })).agentId;
    const disabled = (await createAgent(env.h, env.auth, { name: "Sleepy" })).agentId;
    expect((await command(env.h, env.auth, "agent.disable", { agentId: disabled })).status).toBe(200);
    const deleted = (await createAgent(env.h, env.auth, { name: "Gone" })).agentId;
    expect((await command(env.h, env.auth, "agent.delete", { agentId: deleted, confirm: true })).status).toBe(200);
    for (const recipientId of [draft, disabled, deleted]) {
      const res = await env.send(request({ recipientId }));
      expect(res.status, recipientId).toBe(422);
      expect(errorOf(res.body).code).toBe("COLLABORATION_RECIPIENT_INVALID");
      const viaAgent = fromAgent({ senderAgentId: env.owner, recipientId });
      expect(errorOf(viaAgent as never).code).toBe("COLLABORATION_RECIPIENT_INVALID");
    }
    expect(messages()).toBe(0);
    expect(unwrap((await env.send(request({ recipientId: env.contributor }))).body).recipientKind).toBe("agent");
  });

  it("with a task, an agent without a role on it is refused (browser and agent path); the user is always valid; roles are kept", async () => {
    await start();
    const taskId = env.taskId;
    const browser = await env.send(request({ recipientId: env.outsider, taskId }));
    expect(errorOf(browser.body).code).toBe("COLLABORATION_RECIPIENT_INVALID");
    const agent = fromAgent({ senderAgentId: env.contributor, recipientId: env.outsider, taskId });
    expect(errorOf(agent as never).code).toBe("COLLABORATION_RECIPIENT_INVALID");
    const handoff = await env.handoff({ recipientId: env.outsider, taskId, summary: "s" });
    expect(errorOf(handoff.body).code).toBe("COLLABORATION_RECIPIENT_INVALID");
    expect(messages()).toBe(0);
    const toUser = fromAgent({ senderAgentId: env.contributor, recipientId: COLLABORATION_USER_ID, taskId: env.taskId });
    expect(toUser.ok).toBe(true);
    for (const [recipientId, role] of [[env.owner, "owner"], [env.contributor, "contributor"], [env.reviewer, "reviewer"]] as const) {
      expect(unwrap((await env.send(request({ recipientId, taskId: env.taskId }))).body).recipientRole).toBe(role);
    }
  });

  it("a message without a task or session (user to agent) is still allowed, and stays unscoped", async () => {
    await start();
    const message = unwrap((await env.send(request({ recipientId: env.outsider }))).body);
    expect(message.taskId).toBeUndefined();
    expect(message.sessionId).toBeUndefined();
    expect(message.recipientRole).toBeUndefined();
  });

  it("a cancelled task takes no new message or handoff (own error code, nothing stored); other tasks are unaffected", async () => {
    await start();
    const taskId = await otherTask();
    expect(unwrap((await env.send(request({ taskId }))).body).taskId).toBe(taskId);
    expect((await setStatus(env.h, env.auth, taskId, "cancelled")).status).toBe(200);
    const before = messages();
    const message = await env.send(request({ taskId }));
    expect(message.status).toBe(422);
    expect(errorOf(message.body)).toMatchObject({ code: "COLLABORATION_TASK_CLOSED", retryable: false });
    expect(errorOf((await env.handoff({ recipientId: env.owner, taskId, summary: "s" })).body).code).toBe("COLLABORATION_TASK_CLOSED");
    expect(errorOf(fromAgent({ senderAgentId: env.contributor, recipientId: env.owner, taskId }) as never).code).toBe("COLLABORATION_TASK_CLOSED");
    expect(messages()).toBe(before);
    expect((await env.send(request({ taskId: env.taskId }))).status).toBe(200);
  });

  for (const lifecycle of ["stopped", "failed", "cancelled", "archived"] as const satisfies readonly SessionLifecycle[]) {
    it(`a session that is ${lifecycle} takes no new message (own error code, nothing stored)`, async () => {
      await start();
      const sessionId = randomUUID();
      insertSession(env.h.container.db, {
        sessionId,
        runtimeId: seedRuntime(env.h),
        agentId: env.contributor,
        projectId: env.projectId,
        taskId: env.taskId,
        createdAt: new Date().toISOString(),
      });
      expect((await env.send(request({ taskId: env.taskId, sessionId }))).status).toBe(200);
      env.h.container.db.prepare("UPDATE sessions SET lifecycle = ? WHERE session_id = ?").run(lifecycle, sessionId);
      const before = messages();
      const res = await env.send(request({ taskId: env.taskId, sessionId }));
      expect(errorOf(res.body)).toMatchObject({ code: "COLLABORATION_SESSION_CLOSED" });
      expect(errorOf((await env.handoff({ recipientId: env.owner, taskId: env.taskId, sessionId, summary: "s" })).body).code).toBe(
        "COLLABORATION_SESSION_CLOSED",
      );
      expect(messages()).toBe(before);
    });
  }
});

describe("a related message must belong to the same task (M36)", () => {
  it("refuses a related message of another task, accepts one of the same task", async () => {
    await start();
    const other = await otherTask();
    const inOther = unwrap((await env.send(request({ taskId: other }))).body);
    const inSame = unwrap((await env.send(request({ taskId: env.taskId }))).body);
    const before = messages();
    const cross = await env.send(request({ taskId: env.taskId, relatedMessageId: inOther.messageId }));
    expect(errorOf(cross.body).code).toBe("COLLABORATION_CONTEXT_MISMATCH");
    expect(messages()).toBe(before);
    const same = await env.send(request({ taskId: env.taskId, relatedMessageId: inSame.messageId }));
    expect(unwrap(same.body).relatedMessageId).toBe(inSame.messageId);
  });
});

describe("a handoff can only supersede within the same context (M4, M38)", () => {
  it("refuses to supersede a handoff of another task, and leaves the first handoff pending", async () => {
    await start();
    const other = await otherTask();
    const first = unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "v1" })).body);
    const cross = await env.handoff({ recipientId: env.owner, taskId: other, summary: "v2", supersedesHandoffId: first.handoff.handoffId });
    expect(cross.status).toBe(409);
    expect(errorOf(cross.body).code).toBe("COLLABORATION_HANDOFF_NOT_SUPERSEDABLE");
    expect(unwrap((await env.handoffDetail(first.handoff.handoffId)).body).handoff.state).toBe("pending");
    const same = await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "v2", supersedesHandoffId: first.handoff.handoffId });
    expect(unwrap(same.body).handoff.supersedesHandoffId).toBe(first.handoff.handoffId);
  });

  it("refuses to supersede a handoff that had no task from one that has one, and the other way round", async () => {
    await start();
    const sessionId = randomUUID();
    insertSession(env.h.container.db, {
      sessionId,
      runtimeId: seedRuntime(env.h),
      agentId: env.contributor,
      createdAt: new Date().toISOString(),
    });
    const scoped = unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "scoped" })).body);
    const unscoped = unwrap((await env.handoff({ recipientId: env.owner, sessionId, summary: "unscoped" })).body);
    const a = await env.handoff({ recipientId: env.owner, sessionId, summary: "x", supersedesHandoffId: scoped.handoff.handoffId });
    const b = await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "y", supersedesHandoffId: unscoped.handoff.handoffId });
    expect(errorOf(a.body).code).toBe("COLLABORATION_HANDOFF_NOT_SUPERSEDABLE");
    expect(errorOf(b.body).code).toBe("COLLABORATION_HANDOFF_NOT_SUPERSEDABLE");
  });

  it("refuses to supersede a handoff of another session when both have one", async () => {
    await start();
    const second = randomUUID();
    insertSession(env.h.container.db, {
      sessionId: second,
      runtimeId: seedRuntime(env.h),
      agentId: env.contributor,
      projectId: env.projectId,
      taskId: env.taskId,
      createdAt: new Date().toISOString(),
    });
    const first = unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, sessionId: env.sessionId, summary: "v1" })).body);
    const cross = await env.handoff({ recipientId: env.owner, taskId: env.taskId, sessionId: second, summary: "v2", supersedesHandoffId: first.handoff.handoffId });
    expect(errorOf(cross.body).code).toBe("COLLABORATION_HANDOFF_NOT_SUPERSEDABLE");
  });

  it("refuses to supersede a handoff of another run when both have one", async () => {
    const lookup: RunLookupPort = { lookup: () => ({ status: "verified" }) };
    await start({ collaboration: { runLookup: lookup } });
    const [runA, runB] = [randomUUID(), randomUUID()];
    const first = unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, runId: runA, summary: "v1" })).body);
    const cross = await env.handoff({ recipientId: env.owner, taskId: env.taskId, runId: runB, summary: "v2", supersedesHandoffId: first.handoff.handoffId });
    expect(errorOf(cross.body).code).toBe("COLLABORATION_HANDOFF_NOT_SUPERSEDABLE");
    const same = await env.handoff({ recipientId: env.owner, taskId: env.taskId, runId: runA, summary: "v2", supersedesHandoffId: first.handoff.handoffId });
    expect(same.status).toBe(200);
  });

  it("only the sender's own handoff can be superseded: another agent cannot replace it (agent path)", async () => {
    await start();
    const first = handoffFromAgent({ senderAgentId: env.contributor, recipientId: env.owner, taskId: env.taskId });
    if (!first.ok) throw new Error("expected success");
    const foreign = handoffFromAgent({
      senderAgentId: env.reviewer,
      recipientId: env.owner,
      taskId: env.taskId,
      supersedesHandoffId: first.data.handoff.handoffId,
    });
    expect(errorOf(foreign as never).code).toBe("COLLABORATION_HANDOFF_NOT_SUPERSEDABLE");
    const own = handoffFromAgent({
      senderAgentId: env.contributor,
      recipientId: env.owner,
      taskId: env.taskId,
      supersedesHandoffId: first.data.handoff.handoffId,
    });
    expect(own.ok).toBe(true);
    const browser = await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "u", supersedesHandoffId: first.data.handoff.handoffId });
    expect(errorOf(browser.body).code).toBe("COLLABORATION_HANDOFF_NOT_SUPERSEDABLE");
  });
});

describe("text that shows nothing counts as empty, and text that SQLite would change is refused (M7)", () => {
  const INVISIBLE_ONLY = [
    "​",
    "​‌‍",
    "⁠",
    "﻿",
    "­",
    "‮",
    "ㅤ",
    " ​ \t\n",
    "\u0085",
  ];

  it("marks a summary and a next action made only of invisible characters as missing, and stores them as not provided", async () => {
    await start();
    for (const invisible of INVISIBLE_ONLY) {
      const res = await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: invisible, nextAction: invisible });
      if (invisible === "\u0085") {
        expect(res.status, "C1 control characters are text the schema refuses or counts as empty").toBeLessThan(500);
        continue;
      }
      const detail = unwrap(res.body);
      expect(detail.handoff.missingFields, JSON.stringify(invisible)).toEqual(
        expect.arrayContaining(["summary", "nextAction"]),
      );
      expect(detail.handoff.summary).toBeUndefined();
      expect(detail.handoff.nextAction).toBeUndefined();
    }
  });

  it("refuses an invisible-only decision, open issue or message content as empty; real text with a joiner is kept as it is", async () => {
    await start();
    expect((await env.handoff({ recipientId: env.owner, taskId: env.taskId, decisions: ["​"] })).status).toBe(400);
    expect((await env.handoff({ recipientId: env.owner, taskId: env.taskId, openIssues: ["⁠‍"] })).status).toBe(400);
    expect((await env.send(request({ content: "​​" }))).status).toBe(400);
    const before = messages();
    const family = "family \u{1F468}‍\u{1F469}‍\u{1F467}";
    const kept = unwrap((await env.send(request({ content: family }))).body);
    expect(kept.content).toBe(family);
    expect(messages()).toBe(before + 1);
    const detail = unwrap((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: "s", decisions: ["ok​"] })).body);
    expect(detail.handoff.decisions).toEqual(["ok​"]);
    expect(detail.handoff.missingFields).not.toContain("decisions");
  });

  it("refuses an unpaired surrogate everywhere text is accepted, so contentLength always equals what was stored", async () => {
    await start();
    const lone = ["a\ud800b", "\udc00", "x\ud83d"];
    for (const text of lone) {
      expect((await env.send(request({ content: text }))).status, JSON.stringify(text)).toBe(400);
      expect((await env.handoff({ recipientId: env.owner, taskId: env.taskId, summary: text })).status).toBe(400);
      expect((await env.handoff({ recipientId: env.owner, taskId: env.taskId, decisions: [text] })).status).toBe(400);
      expect((await env.handoff({ recipientId: env.owner, taskId: env.taskId, nextAction: text })).status).toBe(400);
    }
    expect(messages()).toBe(0);
    const emoji = "\u{1F600}".repeat(5);
    const message = unwrap((await env.send(request({ content: emoji }))).body);
    const stored = env.h.container.db.prepare("SELECT content FROM messages WHERE message_id = ?").get(message.messageId) as { content: string };
    expect(stored.content).toBe(emoji);
    const created = env.h.container.journal
      .readAfter(0, 5000)
      .find((event) => event.eventType === "MessageCreated" && event.entityId === message.messageId);
    expect((created?.payload as { contentLength: number }).contentLength).toBe(stored.content.length);
  });
});
