import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  apiResultSchema,
  eventsPageSchema,
  pingDataSchema,
  sessionInfoSchema,
  storedEventSchema,
  type ApiResult,
} from "../../src/shared/contracts/index.js";
import { HOST_HEADER, TOKEN, startHarness, type Harness } from "./helpers/harness.js";
import type { SseClient } from "./helpers/sse.js";

/**
 * Phase 1 gate: the whole vertical slice, over real sockets and a real SQLite file:
 * bootstrap -> session -> command -> SSE delivery -> idempotent replay -> restart durability ->
 * cross-origin rejection -> unauthenticated stream rejection.
 */
let tmp: string;
const live: Harness[] = [];
const clients: SseClient[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-gate-"));
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const h of live.splice(0)) await h.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const pingResult = apiResultSchema(pingDataSchema);

describe("phase 1 gate", () => {
  it("runs bootstrap -> session -> command -> SSE -> replay -> restart -> hostile requests", async () => {
    const dbPath = path.join(tmp, "agent-os.db");
    const first = await startHarness({ dbPath, dataDir: tmp });
    live.push(first);

    // 1. Bootstrap: single-use token -> 302 + session cookie; it cannot be reused.
    const boot = await first.app.inject({
      method: "GET",
      url: `/?bootstrap=${TOKEN}`,
      headers: { host: HOST_HEADER, accept: "text/html" },
    });
    expect(boot.statusCode).toBe(302);
    expect(boot.headers.location).toBe("/");
    const sessionId = /^agent_os_session=([^;]+)/.exec(String(boot.headers["set-cookie"]))?.[1] ?? "";
    expect(sessionId).not.toBe("");
    expect(String(boot.headers["set-cookie"])).toMatch(/HttpOnly/i);
    const cookie = `agent_os_session=${sessionId}`;
    const reuse = await first.app.inject({
      method: "GET",
      url: `/?bootstrap=${TOKEN}`,
      headers: { host: HOST_HEADER, accept: "text/html" },
    });
    expect(reuse.statusCode).toBe(401);

    // 2. Session info (CSRF token).
    const info = await first.app.inject({ method: "GET", url: "/api/session", headers: { host: HOST_HEADER, cookie } });
    expect(info.statusCode).toBe(200);
    const session = apiResultSchema(sessionInfoSchema).parse(info.json());
    if (!session.ok) throw new Error("expected a session");
    const auth = { cookie, csrf: session.data.csrfToken };

    // 3. An SSE client (live only) is connected with the cookie.
    const sse = await first.stream({ auth });
    clients.push(sse);
    expect(sse.status).toBe(200);
    await sse.until(() => sse.retry === 3000, "stream open");

    // 4. Command with CSRF; the matching event reaches the SSE client.
    const commandId = randomUUID();
    const correlationId = randomUUID();
    const envelope = { commandId, correlationId, payload: { note: "gate" } };
    const res = await first.post(auth, "system.ping", envelope);
    expect(res.statusCode).toBe(200);
    const result = pingResult.parse(res.json());
    if (!result.ok) throw new Error("expected ok");
    await sse.untilMessages(1);
    const streamed = storedEventSchema.parse(JSON.parse(sse.messages[0]?.data ?? ""));
    expect(streamed.eventId).toBe(result.data.eventId);
    expect(streamed.seq).toBe(result.data.seq);
    expect(streamed.correlationId).toBe(correlationId);
    expect(sse.messages[0]?.id).toBe(String(result.data.seq));
    expect(result.evidence[0]?.eventId).toBe(streamed.eventId);

    // 5. Replaying the same commandId: stored result + header, and NO second event.
    const replay = await first.post(auth, "system.ping", envelope);
    expect(replay.statusCode).toBe(200);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.json()).toEqual(res.json());

    // 6. Same commandId, different payload: 409, nothing executed or stored.
    const changed = await first.post(auth, "system.ping", { ...envelope, payload: { note: "different" } });
    expect(changed.statusCode).toBe(409);
    expect(changed.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "COMMAND_ID_REUSED" } });

    // A genuinely new command proves the replay and the 409 produced nothing in between.
    const second = pingResult.parse((await first.post(auth, "system.ping", {
      commandId: randomUUID(),
      correlationId: randomUUID(),
      payload: { note: "second" },
    })).json());
    if (!second.ok) throw new Error("expected ok");
    await sse.untilMessages(2);
    expect(sse.domainEvents().map((e) => e.eventId)).toEqual([result.data.eventId, second.data.eventId]);
    expect(sse.domainEvents().map((e) => e.seq)).toEqual([1, 2]);

    // JSON catch-up agrees with the stream.
    const page = await first.app.inject({ method: "GET", url: "/api/events?after=0", headers: { host: HOST_HEADER, cookie } });
    const catchUp = apiResultSchema(eventsPageSchema).parse(page.json());
    if (!catchUp.ok) throw new Error("expected ok");
    expect(catchUp.data.events.map((e) => e.eventId)).toEqual([result.data.eventId, second.data.eventId]);
    expect(catchUp.data.latestSeq).toBe(2);

    // 7. Restart: close app + container, reopen the SAME file with a fresh app.
    sse.close();
    await first.close();
    expect(first.container.db.open).toBe(false);

    const reopened = await startHarness({ dbPath, dataDir: tmp });
    live.push(reopened);
    expect(reopened.container.journal.latestSeq()).toBe(2);
    // The old session died with the process (ADR 0004): the old cookie is refused.
    const stale = await reopened.stream({ auth });
    clients.push(stale);
    expect(stale.status).toBe(401);
    // Fresh bootstrap on the fresh app, then replay everything from the journal.
    const auth2 = await reopened.login();
    const replayed = await reopened.stream({ auth: auth2, path: "/api/events/stream?after=0" });
    clients.push(replayed);
    await replayed.untilMessages(2);
    expect(replayed.domainEvents().map((e) => e.eventId)).toEqual([result.data.eventId, second.data.eventId]);
    expect(replayed.domainEvents().map((e) => e.seq)).toEqual([1, 2]);
    // Nothing fabricated: exactly the two persisted events, no third message after a new connection settles.
    expect(replayed.messages).toHaveLength(2);
    // The persisted idempotency record survived too.
    const afterRestart = await reopened.post(auth2, "system.ping", envelope);
    expect(afterRestart.statusCode).toBe(200);
    expect(afterRestart.headers["x-idempotent-replay"]).toBe("true");
    const stillReused = await reopened.post(auth2, "system.ping", { ...envelope, payload: { note: "other" } });
    expect(stillReused.statusCode).toBe(409);

    // 8. Cross-origin write with a valid session + CSRF is rejected before dispatch and writes nothing.
    const eventsBefore = reopened.container.journal.latestSeq();
    const commandsBefore = (reopened.container.db.prepare("SELECT COUNT(*) AS n FROM commands").get() as { n: number }).n;
    const hostile = await reopened.post(
      auth2,
      "system.ping",
      { commandId: randomUUID(), correlationId: randomUUID(), payload: {} },
      { origin: "http://evil.example" },
    );
    expect(hostile.statusCode).toBe(403);
    expect(hostile.json<ApiResult<never>>()).toMatchObject({ ok: false, error: { code: "ORIGIN_NOT_ALLOWED" } });
    expect(reopened.container.journal.latestSeq()).toBe(eventsBefore);
    expect((reopened.container.db.prepare("SELECT COUNT(*) AS n FROM commands").get() as { n: number }).n).toBe(commandsBefore);
    // The replayed stream saw nothing from it.
    expect(replayed.messages).toHaveLength(2);

    // 9. Unauthenticated stream => 401 envelope.
    const anonymous = await reopened.stream({ auth: null });
    clients.push(anonymous);
    expect(anonymous.status).toBe(401);
    await anonymous.untilEnded();
    expect(JSON.parse(anonymous.body)).toMatchObject({ ok: false, error: { code: "SESSION_REQUIRED" } });
  }, 60_000);
});
