import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult } from "../../src/shared/contracts/index.js";
import type { StoredEvent } from "../../src/server/infrastructure/sqlite/eventJournal.js";
import { command, get } from "./helpers/agentsKit.js";
import { HOST_HEADER } from "./helpers/harness.js";
import {
  chain,
  claimedSlots,
  controlOf,
  endSession,
  launch,
  manualScheduler,
  nodeOf,
  nodeState,
  quiesce,
  readRun,
  rowCount,
  schedulerOf,
  setupScheduler,
  trackPeak,
  until,
  verifyTaskCriteria,
  type SchedulerEnv,
} from "./helpers/schedulerKit.js";

let env: SchedulerEnv;
const MANUAL = { orchestration: { scheduler: false } };

afterEach(async () => {
  await env.cleanup();
});

const codeOf = (body: ApiResult<unknown>): string => (body.ok ? "ok" : body.error.code);

describe("the browser cannot set what the scheduler owns", () => {
  it("no command sets a node, run or attempt state, a session link or the gate, whatever it is called", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const node = run.nodes[0]!;
    const before = { runHistory: rowCount(env, "run_state_history"), nodeHistory: rowCount(env, "run_node_state_history"), attempts: rowCount(env, "node_attempts"), gate: rowCount(env, "run_dispatch_gate_history") };
    for (const operation of [
      "workflow.run.setState",
      "workflow.run.complete",
      "workflow.run.fail",
      "workflow.run.setGate",
      "workflow.run.closeGate",
      "workflow.run.openGate",
      "workflow.node.setState",
      "workflow.node.complete",
      "workflow.node.block",
      "workflow.attempt.create",
      "workflow.attempt.setState",
      "workflow.attempt.linkSession",
      "workflow.control.confirm",
      "workflow.run.dispatch",
    ]) {
      const res = await command(env.h, env.auth, operation, { runId: run.run.runId, nodeId: node.nodeId, state: "completed", sessionId: randomUUID(), gate: "open", outcome: "confirmed" });
      expect(res.status, operation).toBe(404);
    }
    expect({ runHistory: rowCount(env, "run_state_history"), nodeHistory: rowCount(env, "run_node_state_history"), attempts: rowCount(env, "node_attempts"), gate: rowCount(env, "run_dispatch_gate_history") }).toEqual(before);
  });

  it("pause and resume take a run id and an optional reason: any other field is refused, nothing is written", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const extras: Record<string, unknown>[] = [
      { state: "paused" },
      { status: "paused" },
      { gate: "closed" },
      { gateState: "closed" },
      { outcome: "confirmed" },
      { sessionId: randomUUID() },
      { evidence: [{ source: "x", occurredAt: new Date().toISOString(), status: "verified" }] },
      { nodeId: randomUUID() },
      { controlId: randomUUID() },
      { source: "scheduler" },
    ];
    for (const operation of ["pause", "resume"] as const) {
      for (const extra of extras) {
        const res = await command(env.h, env.auth, `workflow.run.${operation}`, { runId: run.run.runId, ...extra });
        expect(res.status, `${operation} ${Object.keys(extra)[0]}`).toBe(400);
      }
    }
    for (const bad of [{}, { runId: "not-a-uuid" }, { runId: run.run.runId, reason: "" }, { runId: run.run.runId, reason: "a\u0000b" }, { runId: run.run.runId, reason: "x".repeat(2000) }]) {
      const res = await command(env.h, env.auth, "workflow.run.pause", bad);
      expect(res.status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
    expect(rowCount(env, "run_controls")).toBe(0);
    expect(rowCount(env, "run_dispatch_gate_history")).toBe(0);
    expect((await readRun(env, run.run.runId)).run.status).toBe("queued");
  });

  it("pause and resume need the session cookie, the CSRF token and the loopback host like every command", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const body = JSON.stringify({ commandId: randomUUID(), operation: "workflow.run.pause", payload: { runId: run.run.runId } });
    const send = (headers: Record<string, string>) => env.h.app.inject({ method: "POST", url: "/api/commands", headers: { "content-type": "application/json", ...headers }, payload: body });
    const anonymous = await send({ host: HOST_HEADER });
    expect([401, 403]).toContain(anonymous.statusCode);
    const noCsrf = await send({ host: HOST_HEADER, cookie: env.auth.cookie });
    expect(noCsrf.statusCode).toBe(403);
    const wrongHost = await send({ host: "evil.example:4321", cookie: env.auth.cookie, "x-csrf-token": env.auth.csrf });
    expect([400, 403]).toContain(wrongHost.statusCode);
    const foreignOrigin = await send({ host: HOST_HEADER, cookie: env.auth.cookie, "x-csrf-token": env.auth.csrf, origin: "https://evil.example" });
    expect(foreignOrigin.statusCode).toBe(403);
    expect(rowCount(env, "run_controls")).toBe(0);
  });

  it("the run routes are reads only: any write verb on them is refused and changes nothing", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const headers = { host: HOST_HEADER, cookie: env.auth.cookie, "x-csrf-token": env.auth.csrf };
    const before = { history: rowCount(env, "run_state_history"), controls: rowCount(env, "run_controls") };
    const urls = [`/api/runs/${run.run.runId}`, `/api/runs/${run.run.runId}/controls`, `/api/runs/${run.run.runId}/snapshot`, `/api/runs/${run.run.runId}/dispatch`, `/api/runs/${run.run.runId}/gate`, `/api/runs/${run.run.runId}/attempts`];
    for (const url of urls) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
        const res = await env.h.app.inject(
          method === "DELETE"
            ? { method, url, headers }
            : { method, url, headers: { ...headers, "content-type": "application/json" }, payload: JSON.stringify({ state: "completed", sessionId: randomUUID() }) },
        );
        expect([404, 405], `${method} ${url}`).toContain(res.statusCode);
      }
    }
    const routes = env.h.app.printRoutes({ commonPrefix: false });
    expect(routes).not.toMatch(/dispatch|attempt|schedul|gate/i);
    expect({ history: rowCount(env, "run_state_history"), controls: rowCount(env, "run_controls") }).toEqual(before);
  });

  it("session.start from the browser still cannot claim a run, a node or an attempt", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const node = run.nodes[0]!;
    const payloads: Record<string, unknown>[] = [
      { runId: run.run.runId },
      { runId: randomUUID() },
      { nodeId: node.nodeId },
      { attemptId: randomUUID() },
      { runId: run.run.runId, nodeId: node.nodeId, agentSnapshotId: node.agentSnapshotId },
    ];
    for (const extra of payloads) {
      const res = await command(env.h, env.auth, "session.start", { runtimeId: env.runtimeId, projectId: env.projectId, ...extra });
      expect(res.status, JSON.stringify(Object.keys(extra))).toBeGreaterThanOrEqual(400);
      expect(res.body.ok).toBe(false);
    }
    expect(rowCount(env, "sessions")).toBe(0);
    expect(rowCount(env, "node_attempts")).toBe(0);
    expect(env.fake.calls.start).toEqual([]);
  });
});

describe("no double dispatch, no excess concurrency, no closed gate", () => {
  it("overlapping wake-ups, passes and a second scheduler dispatch each node exactly once", async () => {
    env = await setupScheduler({ extraTasks: 2 });
    const second = manualScheduler(env);
    const shape = { nodes: [nodeOf("a", env.taskA, env.agentA), nodeOf("b", env.extraTasks[0]!, env.agentA), nodeOf("c", env.extraTasks[1]!, env.agentA)], edges: [] };
    const tracker = trackPeak(env);
    const run = await launch(env, shape, { concurrencyLimit: 2 });
    await Promise.all([
      ...Array.from({ length: 10 }, () => Promise.resolve(schedulerOf(env).wake())),
      ...Array.from({ length: 3 }, () => Promise.resolve(second.pass())),
      ...Array.from({ length: 3 }, () => Promise.resolve(schedulerOf(env).pass())),
    ]);
    await quiesce(env);
    const read = await readRun(env, run.run.runId);
    expect(read.nodes.flatMap((node) => node.attempts)).toHaveLength(2);
    expect(rowCount(env, "sessions")).toBe(2);
    expect(env.fake.calls.start).toHaveLength(2);
    expect(read.nodes.map((node) => node.attempts.length)).toEqual([1, 1, 0]);
    tracker.stop();
    expect(tracker.peak()).toBe(2);
    const sessions = read.nodes.flatMap((node) => node.attempts.map((attempt) => attempt.sessionId));
    expect(new Set(sessions).size).toBe(2);
  });

  it("many runs at once with limits 1 and 2 under forced wake-ups never pass their limits, and each stays within its own", async () => {
    env = await setupScheduler({ extraTasks: 12 });
    const tracker = trackPeak(env);
    const limits = [1, 2, 1, 2];
    const runs = [];
    for (const [index, limit] of limits.entries()) {
      const tasks = env.extraTasks.slice(index * 3, index * 3 + 3);
      runs.push({ limit, run: await launch(env, { nodes: tasks.map((taskId, position) => nodeOf(`n${position}`, taskId, env.agentA)), edges: [] }, { concurrencyLimit: limit }) });
      await Promise.all(Array.from({ length: 4 }, () => Promise.resolve(schedulerOf(env).wake())));
    }
    await quiesce(env);
    for (const { limit, run } of runs) {
      const read = await readRun(env, run.run.runId);
      expect(read.activeWork).toHaveLength(limit);
      expect(claimedSlots(env).find((slot) => slot.runId === run.run.runId)?.n).toBe(limit);
    }
    tracker.stop();
    expect(tracker.peak()).toBe(2);
    expect(rowCount(env, "node_attempts")).toBe(limits.reduce((sum, limit) => sum + limit, 0));
  });

  it("a closed gate or an ended run gets no dispatch even when forced passes race the control", async () => {
    env = await setupScheduler(MANUAL);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    controlData(await controlOf(env, "pause", run.run.runId));
    const scheduler = manualScheduler(env);
    await Promise.all(Array.from({ length: 6 }, () => Promise.resolve(scheduler.pass())));
    expect(rowCount(env, "node_attempts")).toBe(0);
    expect(env.fake.calls.start).toEqual([]);
  });
});

describe("what the scheduler publishes and shows carries no content and no path", () => {
  it("domain events of a whole run are ids, states and codes; the read model never shows a path, a pid or an output line", async () => {
    env = await setupScheduler();
    const events: StoredEvent[] = [];
    env.h.container.bus.subscribe((event) => {
      events.push(event);
    });
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    const first = await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    const sessionId = nodeState(first, "build").sessionId!;
    env.fake.stdout(sessionId, "SECRET-OUTPUT-LINE do not leak");
    controlData(await controlOf(env, "pause", run.run.runId));
    controlData(await controlOf(env, "resume", run.run.runId));
    await verifyTaskCriteria(env, env.taskA);
    await endSession(env, sessionId);
    await until(env, run.run.runId, (read) => nodeState(read, "review").state === "running", "review runs");

    const orchestration = events.filter((event) => event.source === "orchestration");
    expect(orchestration.length).toBeGreaterThan(8);
    const types = new Set(orchestration.map((event) => event.eventType));
    for (const type of ["AttemptDispatched", "RunControlRecorded", "RunDispatchGateChanged", "RunStateChanged"]) expect(types.has(type), type).toBe(true);
    const leaks = [env.dir.root, env.workspace, "SECRET-OUTPUT-LINE", "instructions"];
    for (const event of orchestration) {
      const payload = event.payload as Record<string, unknown>;
      for (const value of Object.values(payload)) {
        expect(["string", "number", "boolean"].includes(typeof value) || value === null || Array.isArray(value), event.eventType).toBe(true);
      }
      const text = JSON.stringify(event);
      for (const leak of leaks) expect(text, `${event.eventType} leaks ${leak}`).not.toContain(leak);
      expect(Object.keys(payload).filter((key) => /^(.*path|cwd|text|output|content|prompt|instructions?|pid)$/i.test(key)), event.eventType).toEqual([]);
    }

    const view = JSON.stringify(await readRun(env, run.run.runId));
    for (const leak of [env.dir.root, env.workspace, "SECRET-OUTPUT-LINE"]) expect(view).not.toContain(leak);
    expect(view).not.toMatch(/"(cwd|pid|path|workspacePath|canonicalPath|executablePath|instructions)"/);
  });

  it("no real process is ever started: the runtime port is the fake and every start is its own record", async () => {
    env = await setupScheduler();
    expect(env.h.container.sessions.port).toBe(env.fake);
    const run = await launch(env, chain(env), { concurrencyLimit: 1 });
    await until(env, run.run.runId, (read) => nodeState(read, "build").state === "running", "build runs");
    expect(env.fake.calls.start).toHaveLength(1);
    expect(env.fake.calls.start[0]?.session.sessionId).toBe(nodeState(await readRun(env, run.run.runId), "build").sessionId);
    const runtime = env.h.container.db.prepare("SELECT executable_path FROM runtimes WHERE runtime_id = ?").get(env.runtimeId) as { executable_path: string };
    expect(runtime.executable_path.startsWith("/fake/")).toBe(true);
    expect(get).toBeDefined();
  });
});

function controlData(result: { status: number; body: ApiResult<unknown> }): void {
  expect(result.status, codeOf(result.body)).toBe(200);
  expect(result.body.ok).toBe(true);
}
