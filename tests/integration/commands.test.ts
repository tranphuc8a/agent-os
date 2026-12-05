import { Writable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandRegistry, defineCommand } from "../../src/server/application/commands.js";
import { createDefaultCommandRegistry, pingCommand } from "../../src/server/application/systemCommands.js";
import { createContainer, type Container } from "../../src/server/bootstrap/container.js";
import { buildApp } from "../../src/server/http/app.js";
import {
  apiResultSchema,
  pingDataSchema,
  sessionInfoSchema,
  type ApiResult,
} from "../../src/shared/contracts/index.js";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";

const PORT = 4318;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "T0kenForCommandTests_0123456789abcdefghijklmn";
const UUID_A = "3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f607";
const UUID_B = "7a1c2b4a-5d6e-4f70-8a91-b2c3d4e5f608";
const UUID_C = "9b1c2b4a-5d6e-4f70-8a91-b2c3d4e5f609";
const sessionResult = apiResultSchema(sessionInfoSchema);

let app: FastifyInstance | undefined;
let container: Container | undefined;
let published: StoredEvent[];
let logLines: string[];
let boomShouldThrow: boolean;

const failingCommand = defineCommand({
  name: "test.reject",
  payloadSchema: z.strictObject({}),
  handler: () => ({
    ok: false,
    error: { code: "TEST_REJECTED", message: "Rejected by the owner", source: "test.owner", retryable: false },
  }),
});

const boomCommand = defineCommand({
  name: "test.boom",
  payloadSchema: z.strictObject({}),
  handler: (tx, _payload, ctx) => {
    const event = tx.appendEvent({
      entityType: "test",
      entityId: UUID_C,
      eventType: "TestBoomed",
      occurredAt: ctx.now(),
      source: "test.owner",
      correlationId: ctx.correlationId,
      payload: {},
    });
    if (boomShouldThrow) throw new Error("secret internal detail /etc/passwd");
    return { data: { seq: event.seq } };
  },
});

const noEvidenceCommand = defineCommand({
  name: "test.noEvidence",
  payloadSchema: z.strictObject({}),
  handler: () => ({ data: {} }),
});

const explicitEmptyEvidenceCommand = defineCommand({
  name: "test.emptyEvidence",
  payloadSchema: z.strictObject({}),
  handler: () => ({ data: { fine: true }, evidence: [] }),
});

beforeEach(() => {
  published = [];
  logLines = [];
  boomShouldThrow = false;
});

afterEach(async () => {
  await app?.close();
  container?.close();
  app = undefined;
  container = undefined;
});

async function start(): Promise<FastifyInstance> {
  container = createContainer({ host: "127.0.0.1", port: PORT, dataDir: "unused", dbPath: ":memory:" });
  container.bus.subscribe((event) => {
    published.push(event);
  });
  app = buildApp({
    port: PORT,
    bootstrapToken: TOKEN,
    container,
    commands: new CommandRegistry([
      pingCommand,
      failingCommand,
      boomCommand,
      noEvidenceCommand,
      explicitEmptyEvidenceCommand,
    ]),
    loggerStream: new Writable({
      write(chunk: Buffer, _enc, done) {
        logLines.push(chunk.toString("utf8"));
        done();
      },
    }),
  });
  await app.ready();
  return app;
}

type Auth = { cookie: string; csrf: string };

async function login(instance: FastifyInstance): Promise<Auth> {
  const res = await instance.inject({
    method: "GET",
    url: `/?bootstrap=${TOKEN}`,
    headers: { host: HOST, accept: "text/html" },
  });
  const sessionId = /^agent_os_session=([^;]+)/.exec(String(res.headers["set-cookie"]))?.[1] ?? "";
  const cookie = `agent_os_session=${sessionId}`;
  const info = await instance.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie } });
  const parsed = sessionResult.parse(info.json());
  if (!parsed.ok) throw new Error("no session");
  return { cookie, csrf: parsed.data.csrfToken };
}

function post(
  instance: FastifyInstance,
  auth: Auth | null,
  operation: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
) {
  const headers: Record<string, string> = {
    host: HOST,
    "content-type": "application/json",
    ...extraHeaders,
  };
  if (auth !== null) {
    headers["cookie"] = auth.cookie;
    headers["x-csrf-token"] = auth.csrf;
  }
  return instance.inject({
    method: "POST",
    url: `/api/commands/${operation}`,
    headers,
    payload: JSON.stringify(body),
  });
}

const request = (commandId: string, correlationId: string, payload: unknown = {}) => ({
  commandId,
  correlationId,
  payload,
});

function counts(): { events: number; commands: number } {
  const db = container?.db;
  if (db === undefined) throw new Error("no container");
  const events = (db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n;
  const commands = (db.prepare("SELECT COUNT(*) AS n FROM commands").get() as { n: number }).n;
  return { events, commands };
}

function errorOf(body: string): { code: string; message: string; correlationId: string; retryable: boolean } {
  const parsed = JSON.parse(body) as ApiResult<unknown>;
  if (parsed.ok) throw new Error("expected error envelope");
  return parsed.error;
}

describe("first execution", () => {
  it("creates exactly one event and one command row, publishes once after commit, echoes correlationId", async () => {
    const instance = await start();
    const auth = await login(instance);
    let seenInBusAtCommit: { events: number; commands: number } | undefined;
    container?.bus.subscribe(() => {
      seenInBusAtCommit = counts();
    });

    const res = await post(instance, auth, "system.ping", request(UUID_A, UUID_B, { note: "hello" }));
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-idempotent-replay"]).toBeUndefined();
    expect(res.headers["x-correlation-id"]).toBe(UUID_B);

    const body = apiResultSchema(pingDataSchema).parse(res.json());
    if (!body.ok) throw new Error("expected ok");
    expect(body.data.seq).toBe(1);
    // Evidence: a verified ref to the event that was actually committed.
    expect(body.evidence).toHaveLength(1);
    expect(body.evidence[0]).toMatchObject({
      source: "system.diagnostics",
      eventId: body.data.eventId,
      status: "verified",
    });

    expect(counts()).toEqual({ events: 1, commands: 1 });
    // Published exactly once, and only after both rows were visible (post-commit).
    expect(published).toHaveLength(1);
    expect(seenInBusAtCommit).toEqual({ events: 1, commands: 1 });
    expect(published[0]).toMatchObject({
      eventId: body.data.eventId,
      entityType: "system",
      entityId: body.data.pingId,
      eventType: "SystemPinged",
      source: "system.diagnostics",
      correlationId: UUID_B,
      payload: { note: "hello" },
    });
    expect(body.evidence[0]?.occurredAt).toBe(published[0]?.occurredAt);

    const stored = container?.journal.readAfter(0, 10) ?? [];
    expect(stored).toHaveLength(1);
    expect(stored[0]?.correlationId).toBe(UUID_B);
    const row = container?.db.prepare("SELECT * FROM commands").get() as Record<string, string>;
    expect(row["command_id"]).toBe(UUID_A);
    expect(row["operation"]).toBe("system.ping");
    expect(row["correlation_id"]).toBe(UUID_B);
    expect(row["status"]).toBe("completed");
    expect(JSON.parse(row["result_json"] ?? "")).toEqual(res.json());
  });

  it("omits the note from the event payload when none was given", async () => {
    const instance = await start();
    const auth = await login(instance);
    await post(instance, auth, "system.ping", request(UUID_A, UUID_B));
    expect(published[0]?.payload).toEqual({});
  });

  it("assigns increasing seq to two sequential different commands", async () => {
    const instance = await start();
    const auth = await login(instance);
    const first = await post(instance, auth, "system.ping", request(UUID_A, UUID_B));
    const second = await post(instance, auth, "system.ping", request(UUID_C, UUID_B));
    const seqs = [first, second].map((res) => {
      const body = apiResultSchema(pingDataSchema).parse(res.json());
      return body.ok ? body.data.seq : -1;
    });
    expect(seqs).toEqual([1, 2]);
    expect(counts()).toEqual({ events: 2, commands: 2 });
    expect(published.map((event) => event.seq)).toEqual([1, 2]);
  });
});

describe("idempotent replay", () => {
  it("returns the identical stored JSON with the replay header and does nothing else", async () => {
    const instance = await start();
    const auth = await login(instance);
    const first = await post(instance, auth, "system.ping", request(UUID_A, UUID_B, { note: "x" }));
    const replay = await post(instance, auth, "system.ping", request(UUID_A, UUID_B, { note: "x" }));
    expect(replay.statusCode).toBe(200);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.body).toBe(first.body);
    expect(counts()).toEqual({ events: 1, commands: 1 });
    expect(published).toHaveLength(1);
  });

  it("replays even when the retry carries a different correlationId (stored outcome wins)", async () => {
    const instance = await start();
    const auth = await login(instance);
    const first = await post(instance, auth, "system.ping", request(UUID_A, UUID_B));
    const replay = await post(instance, auth, "system.ping", request(UUID_A, UUID_C));
    expect(replay.body).toBe(first.body);
    expect(replay.headers["x-correlation-id"]).toBe(UUID_B);
    expect(counts().events).toBe(1);
  });

  it("rejects the same commandId for a different operation with 409 and changes nothing", async () => {
    const instance = await start();
    const auth = await login(instance);
    await post(instance, auth, "system.ping", request(UUID_A, UUID_B));
    const before = counts();
    const res = await post(instance, auth, "test.reject", request(UUID_A, UUID_C));
    expect(res.statusCode).toBe(409);
    expect(res.headers["x-idempotent-replay"]).toBeUndefined();
    const error = errorOf(res.body);
    expect(error.code).toBe("COMMAND_ID_REUSED");
    expect(error.correlationId).toBe(UUID_C);
    expect(counts()).toEqual(before);
    expect(published).toHaveLength(1);
  });

  it("stores a typed domain failure as 'failed' and replays it identically", async () => {
    const instance = await start();
    const auth = await login(instance);
    const first = await post(instance, auth, "test.reject", request(UUID_A, UUID_B));
    expect(first.statusCode).toBe(422);
    expect(errorOf(first.body)).toMatchObject({
      code: "TEST_REJECTED",
      source: "test.owner",
      correlationId: UUID_B,
    });
    const row = container?.db.prepare("SELECT status FROM commands").get() as { status: string };
    expect(row.status).toBe("failed");

    const replay = await post(instance, auth, "test.reject", request(UUID_A, UUID_B));
    expect(replay.statusCode).toBe(422);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.body).toBe(first.body);
    expect(counts()).toEqual({ events: 0, commands: 1 });
  });
});

describe("validation and routing", () => {
  it.each([
    ["unknown payload field", { note: "x", extra: 1 }],
    ["note too long", { note: "a".repeat(201) }],
    ["note wrong type", { note: 5 }],
  ])("rejects an invalid payload (%s) with 400 and stores nothing", async (_name, payload) => {
    const instance = await start();
    const auth = await login(instance);
    const res = await post(instance, auth, "system.ping", request(UUID_A, UUID_B, payload));
    expect(res.statusCode).toBe(400);
    const error = errorOf(res.body);
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(error.correlationId).toBe(UUID_B);
    expect(counts()).toEqual({ events: 0, commands: 0 });
    expect(published).toHaveLength(0);
  });

  it("never echoes submitted values or unknown key names in the validation summary", async () => {
    const instance = await start();
    const auth = await login(instance);
    const res = await post(
      instance,
      auth,
      "system.ping",
      request(UUID_A, UUID_B, { note: 12345678, sneakyKeyName: "sneakyValue" }),
    );
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("12345678");
    expect(res.body).not.toContain("sneakyKeyName");
    expect(res.body).not.toContain("sneakyValue");
    expect(errorOf(res.body).message).toContain("payload.note");
  });

  it.each([
    ["missing commandId", { correlationId: UUID_B, payload: {} }],
    ["commandId not a UUID", { commandId: "nope", correlationId: UUID_B, payload: {} }],
    ["correlationId not a UUID", { commandId: UUID_A, correlationId: "nope", payload: {} }],
    ["missing payload", { commandId: UUID_A, correlationId: UUID_B }],
    ["unknown envelope field", { commandId: UUID_A, correlationId: UUID_B, payload: {}, extra: 1 }],
  ])("rejects a malformed envelope (%s) with 400", async (_name, body) => {
    const instance = await start();
    const auth = await login(instance);
    const res = await post(instance, auth, "system.ping", body);
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body).code).toBe("VALIDATION_FAILED");
    expect(counts()).toEqual({ events: 0, commands: 0 });
  });

  it("answers 400 for a body that is not JSON", async () => {
    const instance = await start();
    const auth = await login(instance);
    const res = await instance.inject({
      method: "POST",
      url: "/api/commands/system.ping",
      headers: { host: HOST, "content-type": "application/json", cookie: auth.cookie, "x-csrf-token": auth.csrf },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body).code).toBe("BAD_REQUEST");
  });

  it.each(["no.such", "system", "System.ping", "system.ping.", "system..ping", "1system.ping", "system.1ping", "system.ping-x"])(
    "answers 404 UNKNOWN_OPERATION for %s without executing anything",
    async (operation) => {
      const instance = await start();
      const auth = await login(instance);
      const res = await post(instance, auth, operation, request(UUID_A, UUID_B));
      expect(res.statusCode).toBe(404);
      expect(errorOf(res.body).code).toBe("UNKNOWN_OPERATION");
      expect(counts()).toEqual({ events: 0, commands: 0 });
    },
  );

  it("does not offer the route at all without a container (API-only app)", async () => {
    app = buildApp({ port: PORT, bootstrapToken: TOKEN });
    await app.ready();
    const auth = await login(app);
    const res = await post(app, auth, "system.ping", request(UUID_A, UUID_B));
    expect(res.statusCode).toBe(404);
    expect(errorOf(res.body).code).toBe("NOT_FOUND");
  });

  it("the default registry is an explicit allow-list that includes system.ping and the MOD-03 operations", () => {
    expect(createDefaultCommandRegistry().names()).toEqual(
      expect.arrayContaining(["system.ping", "project.create", "project.update", "project.archive", "workspace.validate"]),
    );
  });

  it("the default registry allow-lists exactly the six agent operations", () => {
    const names = createDefaultCommandRegistry().names();
    expect(names.filter((name) => name.startsWith("agent.")).sort()).toEqual([
      "agent.copy",
      "agent.create",
      "agent.delete",
      "agent.disable",
      "agent.enable",
      "agent.update",
    ]);
  });
});

describe("security guards in front of commands", () => {
  it("requires a session (401)", async () => {
    const instance = await start();
    const res = await post(instance, null, "system.ping", request(UUID_A, UUID_B));
    expect(res.statusCode).toBe(401);
    expect(errorOf(res.body).code).toBe("SESSION_REQUIRED");
    expect(counts()).toEqual({ events: 0, commands: 0 });
  });

  it("requires the CSRF token (403)", async () => {
    const instance = await start();
    const auth = await login(instance);
    const res = await instance.inject({
      method: "POST",
      url: "/api/commands/system.ping",
      headers: { host: HOST, "content-type": "application/json", cookie: auth.cookie },
      payload: JSON.stringify(request(UUID_A, UUID_B)),
    });
    expect(res.statusCode).toBe(403);
    expect(errorOf(res.body).code).toBe("CSRF_REQUIRED");
    expect(counts()).toEqual({ events: 0, commands: 0 });
  });

  it("rejects a foreign Origin (403)", async () => {
    const instance = await start();
    const auth = await login(instance);
    const res = await post(instance, auth, "system.ping", request(UUID_A, UUID_B), {
      origin: "http://evil.example.com",
    });
    expect(res.statusCode).toBe(403);
    expect(errorOf(res.body).code).toBe("ORIGIN_NOT_ALLOWED");
    expect(counts()).toEqual({ events: 0, commands: 0 });
  });
});

describe("unexpected failures", () => {
  it("rolls back, answers a generic 500, stores and publishes nothing, logs with the correlationId; a retry then executes", async () => {
    const instance = await start();
    const auth = await login(instance);
    boomShouldThrow = true;
    const res = await post(instance, auth, "test.boom", request(UUID_A, UUID_B));
    expect(res.statusCode).toBe(500);
    const error = errorOf(res.body);
    expect(error.code).toBe("INTERNAL_ERROR");
    expect(error.correlationId).toBe(UUID_B);
    expect(res.body).not.toContain("secret internal detail");
    expect(res.body).not.toContain("/etc/passwd");
    expect(res.body).not.toMatch(/stack|at .*\.ts/);
    // The event the handler appended before throwing was rolled back with everything else.
    expect(counts()).toEqual({ events: 0, commands: 0 });
    expect(published).toHaveLength(0);
    const logged = logLines.find((line) => line.includes("command failed unexpectedly"));
    expect(logged).toBeDefined();
    expect(logged).toContain(UUID_B);

    boomShouldThrow = false;
    const retry = await post(instance, auth, "test.boom", request(UUID_A, UUID_B));
    expect(retry.statusCode).toBe(200);
    expect(retry.headers["x-idempotent-replay"]).toBeUndefined();
    expect(counts()).toEqual({ events: 1, commands: 1 });
    expect(published).toHaveLength(1);
  });

  it("treats an ok result without evidence as a framework error (500, rolled back)", async () => {
    const instance = await start();
    const auth = await login(instance);
    const res = await post(instance, auth, "test.noEvidence", request(UUID_A, UUID_B));
    expect(res.statusCode).toBe(500);
    expect(counts()).toEqual({ events: 0, commands: 0 });
  });

  it("allows empty evidence only when the handler returns evidence: [] explicitly", async () => {
    const instance = await start();
    const auth = await login(instance);
    const res = await post(instance, auth, "test.emptyEvidence", request(UUID_A, UUID_B));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { fine: true }, evidence: [] });
    expect(counts()).toEqual({ events: 0, commands: 1 });
  });
});
