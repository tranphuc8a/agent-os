import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { expect, vi } from "vitest";
import {
  RUNTIME_EVENT_TYPES,
  apiResultSchema,
  approvalRequestSchema,
  requestApprovalDataSchema,
  type ApprovalRequest,
  runControlResultSchema,
  runDetailSchema,
  type ApiResult,
  type PlanRequest,
  type RunControlResult,
  type RunDetail,
  type RunNode,
} from "../../../src/shared/contracts/index.js";
import { RunScheduler } from "../../../src/server/application/orchestration/scheduler.js";
import type { SchedulerPorts } from "../../../src/server/application/orchestration/schedulerPorts.js";
import { readGateObservation, type GateObserver } from "../../../src/server/application/orchestration/runControlCommands.js";
import { createApprovalState } from "../../../src/server/application/permissions/approvalState.js";
import { createRunDispatch } from "../../../src/server/application/sessions/runDispatch.js";
import { createRunSessionObservation } from "../../../src/server/application/sessions/runObservation.js";
import { createRunSessionStop } from "../../../src/server/application/sessions/runStop.js";
import { externalPrerequisites, readAcceptanceEvidence } from "../../../src/server/application/tasks/runFacts.js";
import { FakeSessionRuntime } from "../../../src/server/infrastructure/runtime-adapters/fakeSessionRuntime.js";
import { makeTempDir, type TempDir } from "../../helpers/fsKit.js";
import { command, createAgent, get, snapshotNow } from "./agentsKit.js";
import type { HarnessOptions } from "./harness.js";
import {
  createWorkflow,
  planRequestOf,
  previewOf,
  startPayload,
  type OrchEnv,
  type WorkflowInput,
} from "./orchestrationKit.js";
import { createProject, seedRuntime } from "./sessionsKit.js";
import { createTask, ownerCriterion, readTask } from "./tasksKit.js";
import { startHarness } from "./harness.js";

export type SchedulerEnv = OrchEnv & {
  fake: FakeSessionRuntime;
  dir: TempDir;
  workspace: string;
  /** More tasks of `projectId`, each owned by `agentA`, with one required criterion. */
  extraTasks: string[];
  cleanup(): Promise<void>;
};

/**
 * A real project (a workspace directory with a granted grant), a ready runtime, two agents and tasks that each have one
 * required acceptance criterion; the scheduler runs against a FakeSessionRuntime, so no process ever starts.
 */
export async function setupScheduler(options: HarnessOptions & { extraTasks?: number; persistent?: boolean } = {}): Promise<SchedulerEnv> {
  const dir = makeTempDir("agent-os-scheduler-");
  const workspace = `${dir.root}/ws`;
  fs.mkdirSync(workspace);
  const fake = new FakeSessionRuntime();
  const { extraTasks: extraCount = 0, persistent = false, ...harnessOptions } = options;
  const h = await startHarness({
    ...(persistent ? { dataDir: `${dir.root}/data`, dbPath: `${dir.root}/data/agent-os.db` } : {}),
    ...harnessOptions,
    sessions: { port: fake, supervisor: { flushIntervalMs: 5 }, ...harnessOptions.sessions },
    orchestration: { scheduler: true, ...harnessOptions.orchestration },
  });
  const auth = await h.login();
  const runtimeId = seedRuntime(h);
  const projectId = await createProject(h, auth, workspace);
  const otherProjectId = await createProject(h, auth, workspace);
  const grant = h.container.db.prepare("SELECT grant_id FROM workspace_grants WHERE project_id = ? ORDER BY granted_at DESC").get(projectId) as
    | { grant_id: string }
    | undefined;
  if (grant === undefined) throw new Error("project.create left no workspace grant");
  const agentA = (await createAgent(h, auth, { name: "Agent A", runtimeId })).agentId;
  const agentB = (await createAgent(h, auth, { name: "Agent B", runtimeId })).agentId;
  const snapshotA = snapshotNow(h, agentA);
  const snapshotB = snapshotNow(h, agentB);
  if (!snapshotA.ok || !snapshotB.ok) throw new Error("snapshot failed");
  const criteria = [{ description: "The work is verified", required: true }];
  const task = async (agentId: string, project: string = projectId) =>
    (await createTask(h, auth, project, { ownerAgentId: agentId, acceptanceCriteria: criteria })).task.taskId;
  const taskA = await task(agentA);
  const taskB = await task(agentB);
  const taskOther = await task(agentA, otherProjectId);
  const extraTasks: string[] = [];
  for (let index = 0; index < extraCount; index += 1) extraTasks.push(await task(agentA));
  return {
    h,
    auth,
    projectId,
    otherProjectId,
    grantId: grant.grant_id,
    runtimeId,
    agentA,
    agentB,
    snapshotA: snapshotA.data.snapshotId,
    snapshotB: snapshotB.data.snapshotId,
    taskA,
    taskB,
    taskOther,
    fake,
    dir,
    workspace,
    extraTasks,
    close: () => h.close(),
    cleanup: async () => {
      await h.close();
      dir.cleanup();
    },
  };
}

/**
 * The backend dies and starts again on the SAME database file: the old processes are not stopped with proof (the
 * runtime never confirms), so MOD-05 finds sessions that were running and cannot verify them; the new container has a
 * supervisor that holds nothing and a runtime that knows no session. `persistent: true` is needed at setup.
 */
export async function restartScheduler(env: SchedulerEnv, options: HarnessOptions = {}): Promise<SchedulerEnv> {
  env.fake.stopMode = "unknown";
  await env.h.close();
  const fake = new FakeSessionRuntime();
  const h = await startHarness({
    dataDir: `${env.dir.root}/data`,
    dbPath: `${env.dir.root}/data/agent-os.db`,
    ...options,
    sessions: { port: fake, supervisor: { flushIntervalMs: 5, shutdownTimeoutMs: 100 }, ...options.sessions },
    orchestration: { scheduler: true, ...options.orchestration },
  });
  const auth = await h.login();
  return {
    ...env,
    h,
    auth,
    fake,
    close: () => h.close(),
    cleanup: async () => {
      await h.close();
      env.dir.cleanup();
    },
  };
}

/**
 * The runtime check the user runs after a restart (MOD-01 demotes `ready` runtimes when the backend starts): the stored
 * state is made `ready` again and the scheduler is told, the way a probe's event would.
 */
export function markRuntimeReady(env: SchedulerEnv): void {
  env.h.container.db
    .prepare("UPDATE runtimes SET lifecycle = 'ready', probe_state = 'authenticated', reason_code = NULL, reason_message = NULL, reason_next_action = NULL WHERE runtime_id = ?")
    .run(env.runtimeId);
  schedulerOf(env).noteEvent(RUNTIME_EVENT_TYPES.lifecycleChanged);
  schedulerOf(env).wake();
}

type NodeSpec = WorkflowInput["nodes"][number];

/** A node of the workflow over one of the env's tasks. */
export const nodeOf = (key: string, taskId: string, agentId: string, required = true): NodeSpec => ({
  key,
  title: key,
  taskId,
  agentId,
  agentRole: "owner",
  required,
});

/** Creates the workflow, previews it and starts the run the way the browser does (`confirmed`). */
export async function launch(
  env: SchedulerEnv,
  shape: Pick<WorkflowInput, "nodes" | "edges">,
  plan: Partial<PlanRequest> = {},
): Promise<RunDetail> {
  const detail = await createWorkflow(env, shape);
  const agentIds = [...new Set(shape.nodes.map((node) => node.agentId))];
  const request = planRequestOf(env, detail, { agentIds, ...plan });
  const preview = await previewOf(env, request);
  const res = await command(env.h, env.auth, "workflow.run.start", startPayload(request, preview.planHash));
  if (!res.body.ok) throw new Error(`workflow.run.start failed: ${res.body.error.code} ${res.body.error.message}`);
  return runDetailSchema.parse(res.body.data);
}

/** build -> review over taskA/taskB, concurrency as given. */
export const chain = (env: SchedulerEnv): Pick<WorkflowInput, "nodes" | "edges"> => ({
  nodes: [nodeOf("build", env.taskA, env.agentA), nodeOf("review", env.taskB, env.agentB)],
  edges: [{ from: "build", to: "review" }],
});

export const schedulerOf = (env: SchedulerEnv) => env.h.container.orchestration.scheduler;

/** Lets the scheduler and the supervisor finish what they were asked, until nothing is left (bounded). */
export async function quiesce(env: SchedulerEnv): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    await schedulerOf(env).idle();
    await env.h.container.sessions.supervisor.whenStarted();
    await schedulerOf(env).idle();
  }
}

export async function readRun(env: Pick<SchedulerEnv, "h" | "auth">, runId: string): Promise<RunDetail> {
  const res = await get(env.h, env.auth, `/api/runs/${runId}`);
  const parsed = apiResultSchema(runDetailSchema).parse(res.body);
  if (!parsed.ok) throw new Error(`read failed: ${parsed.error.code}`);
  return parsed.data;
}

export const nodeState = (run: RunDetail, key: string): RunNode => {
  const node = run.nodes.find((candidate) => candidate.key === key);
  if (node === undefined) throw new Error(`no node ${key}`);
  return node;
};

/** Waits (by looking at the stored state, never by sleeping) until `check` holds for the run's read model. */
export async function until(env: SchedulerEnv, runId: string, check: (run: RunDetail) => boolean, description: string): Promise<RunDetail> {
  let last: RunDetail | undefined;
  await vi.waitFor(
    async () => {
      await quiesce(env);
      last = await readRun(env, runId);
      expect(check(last), description).toBe(true);
    },
    { timeout: 20_000, interval: 15 },
  );
  if (last === undefined) throw new Error("no read");
  return last;
}

export type SessionEnd = "stopped" | "failed";

/** The runtime reports the end of a session (a verified state event); waits until MOD-05 stored it. */
export async function endSession(env: SchedulerEnv, sessionId: string, end: SessionEnd = "stopped"): Promise<void> {
  env.fake.state(sessionId, end, end === "failed" ? "SESSION_RUNTIME_FAILED" : undefined);
  await vi.waitFor(
    () => {
      const row = env.h.container.db.prepare("SELECT lifecycle FROM sessions WHERE session_id = ?").get(sessionId) as { lifecycle: string };
      expect(row.lifecycle).toBe(end);
    },
    { timeout: 15_000, interval: 10 },
  );
}

/** What MOD-14 will do: every criterion of the task is verified by an owner source. */
export async function verifyTaskCriteria(env: SchedulerEnv, taskId: string): Promise<void> {
  const task = await readTask(env.h, env.auth, env.projectId, taskId);
  for (const criterion of task.acceptanceCriteria) ownerCriterion(env.h, taskId, criterion.acceptanceCriterionId);
}

export function sessionIdsOf(env: SchedulerEnv, runId: string): string[] {
  return (
    env.h.container.db
      .prepare(
        `SELECT a.session_id FROM node_attempts a JOIN run_nodes n ON n.node_id = a.node_id
          WHERE n.run_id = ? ORDER BY a.created_at, a.attempt_number`,
      )
      .all(runId) as { session_id: string }[]
  ).map((row) => row.session_id);
}

export function liveSessionCount(env: SchedulerEnv): number {
  return env.fake.aliveSessionIds().length;
}

/** The attempts that hold a slot of their run's concurrency limit, per run. */
export function claimedSlots(env: SchedulerEnv): { runId: string; n: number }[] {
  return (
    env.h.container.db.prepare("SELECT run_id, COUNT(*) AS n FROM active_run_attempts GROUP BY run_id").all() as { run_id: string; n: number }[]
  ).map((row) => ({ runId: row.run_id, n: row.n }));
}

export async function controlOf(env: SchedulerEnv, operation: "pause" | "resume", runId: string, commandId: string = randomUUID()) {
  const res = await command(env.h, env.auth, `workflow.run.${operation}`, { runId }, commandId);
  return { status: res.status, headers: res.headers, body: res.body };
}

export async function stopOf(env: SchedulerEnv, runId: string, options: { confirmed?: boolean; commandId?: string; reason?: string } = {}) {
  const res = await command(
    env.h,
    env.auth,
    "workflow.run.stop",
    { runId, confirmed: options.confirmed ?? true, ...(options.reason === undefined ? {} : { reason: options.reason }) },
    options.commandId ?? randomUUID(),
  );
  return { status: res.status, headers: res.headers, body: res.body };
}

export async function abandonOf(
  env: SchedulerEnv,
  runId: string,
  options: { confirmed?: boolean; acknowledgeUnverifiedStop?: boolean; commandId?: string; reason?: string } = {},
) {
  const res = await command(
    env.h,
    env.auth,
    "workflow.run.abandon",
    {
      runId,
      confirmed: options.confirmed ?? true,
      acknowledgeUnverifiedStop: options.acknowledgeUnverifiedStop ?? true,
      ...(options.reason === undefined ? {} : { reason: options.reason }),
    },
    options.commandId ?? randomUUID(),
  );
  return { status: res.status, body: res.body };
}

export async function retryOf(env: SchedulerEnv, runId: string, nodeKey: string, options: { confirmed?: boolean; commandId?: string } = {}) {
  const res = await command(
    env.h,
    env.auth,
    "workflow.node.retry",
    { runId, nodeKey, confirmed: options.confirmed ?? true },
    options.commandId ?? randomUUID(),
  );
  return { status: res.status, body: res.body };
}

export const controlData = (body: ApiResult<unknown>): RunControlResult => {
  const parsed = apiResultSchema(runControlResultSchema).parse(body);
  if (!parsed.ok) throw new Error(`control failed: ${parsed.error.code} ${parsed.error.message}`);
  return parsed.data;
};

export const rowCount = (env: SchedulerEnv, table: string): number =>
  (env.h.container.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/**
 * The most attempts that ever held a slot of one run at the same time, sampled after every committed event (an attempt
 * is claimed in the transaction that dispatches it, so each dispatch is seen).
 */
export function trackPeak(env: SchedulerEnv): { peak(): number; stop(): void } {
  let peak = 0;
  const stop = env.h.container.bus.subscribe(() => {
    for (const slot of claimedSlots(env)) peak = Math.max(peak, slot.n);
  });
  return { peak: () => peak, stop };
}

/** The real ports the container wires, so a test can replace exactly one of them. */
export function portsOf(env: SchedulerEnv, overrides: Partial<SchedulerPorts> = {}): SchedulerPorts {
  const { db } = env.h.container;
  const dispatch = createRunDispatch(env.h.container.sessions.commandDeps);
  return {
    dispatch: { startForRun: (tx, ctx, request) => dispatch.startForRun(tx, ctx, request) },
    acceptance: { read: (taskId) => readAcceptanceEvidence(db, taskId) },
    prerequisites: { externalsOf: (taskId, inside) => externalPrerequisites(db, taskId, inside) },
    observation: createRunSessionObservation(db),
    approvals: createApprovalState(db),
    sessionStop: createRunSessionStop({ db, supervisor: env.h.container.sessions.supervisor }),
    ...overrides,
  };
}

/** A scheduler the test drives by hand (`pass()`), over the harness's database; the harness's own scheduler is off. */
export function manualScheduler(
  env: SchedulerEnv,
  overrides: Partial<SchedulerPorts> = {},
  observeGate: GateObserver = readGateObservation,
  clock: () => number = Date.now,
): RunScheduler {
  const { db, journal, bus } = env.h.container;
  const errors: unknown[] = [];
  const scheduler = new RunScheduler({
    uow: { db, journal, bus },
    ports: portsOf(env, overrides),
    clock,
    observeGate,
    onError: (error) => errors.push(error),
  });
  Object.defineProperty(scheduler, "errors", { value: errors });
  // Passes are by hand, but what ends a backoff is an event, as for the real scheduler (which attaches to the same bus).
  bus.subscribe((event) => {
    scheduler.noteEvent(event.eventType);
  });
  return scheduler;
}

export const schedulerErrors = (scheduler: RunScheduler): unknown[] => (scheduler as unknown as { errors: unknown[] }).errors;

/** A real pending approval of the project (a destructive action inside its workspace), as MOD-09 stores it. */
export async function pendingApproval(env: SchedulerEnv, name = "a.txt"): Promise<ApprovalRequest> {
  fs.mkdirSync(`${env.workspace}/src`, { recursive: true });
  fs.writeFileSync(`${env.workspace}/src/${name}`, "x");
  const res = await command(env.h, env.auth, "approval.request", {
    projectId: env.projectId,
    action: "destructive",
    requestedPath: `src/${name}`,
  });
  const parsed = apiResultSchema(requestApprovalDataSchema).parse(res.body);
  if (!parsed.ok || parsed.data.approval === undefined) throw new Error(`expected a pending approval: ${JSON.stringify(res.body)}`);
  return parsed.data.approval;
}

export async function decideApproval(env: SchedulerEnv, approval: Pick<ApprovalRequest, "approvalId" | "bindingHash">, operation: "approve" | "deny" | "cancel") {
  const res = await command(env.h, env.auth, `approval.${operation}`, { approvalId: approval.approvalId, bindingHash: approval.bindingHash });
  return apiResultSchema(approvalRequestSchema).parse(res.body);
}
