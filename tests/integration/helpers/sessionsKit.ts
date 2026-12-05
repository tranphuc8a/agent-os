import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { expect, vi } from "vitest";
import {
  apiResultSchema,
  createProjectDataSchema,
  sessionListSchema,
  sessionOutputPageSchema,
  sessionSchema,
  type ApiResult,
  type CapabilityState,
  type RuntimeKind,
  type RuntimeLifecycle,
  type Session,
  type SessionLifecycle,
} from "../../../src/shared/contracts/index.js";
import type { SessionModuleOptions } from "../../../src/server/application/sessions/module.js";
import { FakeSessionRuntime } from "../../../src/server/infrastructure/runtime-adapters/fakeSessionRuntime.js";
import { executableIdentityOf } from "../../../src/server/infrastructure/filesystem/executableInspector.js";
import { insertCapabilityEvidence, insertRuntime } from "../../../src/server/infrastructure/sqlite/runtimeRepository.js";
import { makeTempDir, type TempDir } from "../../helpers/fsKit.js";
import { command, get } from "./agentsKit.js";
import { startHarness, type Auth, type Harness } from "./harness.js";

export { command, createAgent, get } from "./agentsKit.js";

export const sessionResult = apiResultSchema(sessionSchema);
export const sessionListResult = apiResultSchema(sessionListSchema);
export const outputPageResult = apiResultSchema(sessionOutputPageSchema);

export type CapabilitySeed = { start?: CapabilityState; output?: CapabilityState; stop?: CapabilityState };

/** A runtime row inserted directly (MOD-01 has its own tests); `ready` with the given capability evidence. */
function identityOrNull(file: string): string | null {
  try {
    return executableIdentityOf(file);
  } catch {
    return null;
  }
}

export function seedRuntime(
  h: Harness,
  options: { lifecycle?: RuntimeLifecycle; capabilities?: CapabilitySeed; executablePath?: string; kind?: RuntimeKind } = {},
): string {
  const runtimeId = randomUUID();
  const at = new Date().toISOString();
  insertRuntime(h.container.db, {
    runtimeId,
    kind: options.kind ?? "claude-code",
    name: "Claude Code (fake)",
    executablePath: options.executablePath ?? `/fake/${runtimeId}/claude`,
    pathKey: options.executablePath ?? `/fake/${runtimeId}/claude`,
    executableIdentity: options.executablePath === undefined ? null : identityOrNull(options.executablePath),
    installedVersion: "1.0.0",
    lifecycle: options.lifecycle ?? "ready",
    source: "manual",
    authenticationState: "valid",
    probeState: "authenticated",
    reason: null,
    evidence: [],
    checkedAt: at,
    createdAt: at,
  });
  const states = { start: "supported", output: "supported", stop: "supported", ...options.capabilities } as const;
  for (const capability of ["start", "output", "stop"] as const) {
    const state = states[capability];
    insertCapabilityEvidence(h.container.db, {
      runtimeId,
      capability,
      state,
      evidence: state === "unknown" ? [] : [{ source: "test.prober", occurredAt: at, status: "verified" }],
      note: null,
      observedAt: at,
      eventId: randomUUID(),
      correlationId: randomUUID(),
    });
  }
  return runtimeId;
}

export const persistentPaths = (env: Pick<SessionEnv, "dir">) => ({
  dataDir: `${env.dir.root}/data`,
  dbPath: `${env.dir.root}/data/agent-os.db`,
});

export type SessionEnv = {
  h: Harness;
  auth: Auth;
  fake: FakeSessionRuntime;
  dir: TempDir;
  workspace: string;
  runtimeId: string;
  projectId: string;
  cleanup(): Promise<void>;
};

export async function createProject(h: Harness, auth: Auth, workspacePath: string): Promise<string> {
  const res = await command(h, auth, "project.create", { name: `Project ${randomUUID().slice(0, 8)}`, workspacePath });
  const parsed = apiResultSchema(createProjectDataSchema).parse(res.body);
  if (!parsed.ok) throw new Error(`project.create failed: ${parsed.error.code}`);
  return parsed.data.project.projectId;
}

export async function setupSessions(
  options: { sessions?: SessionModuleOptions; fake?: FakeSessionRuntime; persistent?: boolean } = {},
): Promise<SessionEnv> {
  const dir = makeTempDir("agent-os-sessions-");
  const workspace = `${dir.root}/ws`;
  fs.mkdirSync(workspace);
  const dataDir = `${dir.root}/data`;
  const fake = options.fake ?? new FakeSessionRuntime();
  const h = await startHarness({
    sessions: { port: fake, supervisor: { flushIntervalMs: 5 }, ...options.sessions },
    ...(options.persistent === true ? { dbPath: `${dataDir}/agent-os.db`, dataDir } : {}),
  });
  const auth = await h.login();
  const runtimeId = seedRuntime(h);
  const projectId = await createProject(h, auth, workspace);
  return {
    h,
    auth,
    fake,
    dir,
    workspace,
    runtimeId,
    projectId,
    cleanup: async () => {
      await h.close();
      dir.cleanup();
    },
  };
}

export async function runCommand(env: Pick<SessionEnv, "h" | "auth">, operation: string, payload: unknown, commandId?: string) {
  return command(env.h, env.auth, operation, payload, commandId);
}

export function expectSession(body: ApiResult<unknown>): Session {
  const parsed = sessionResult.parse(body);
  if (!parsed.ok) throw new Error(`expected a session, got ${parsed.error.code}`);
  return parsed.data;
}

export function errorCodeOf(body: ApiResult<unknown>): string {
  if (body.ok) throw new Error("expected a failure");
  return body.error.code;
}

/** Starts a session through the API and waits until the supervisor finished the start phase. */
export async function startSession(
  env: SessionEnv,
  extra: Record<string, unknown> = {},
  commandId?: string,
): Promise<Session> {
  const res = await runCommand(
    env,
    "session.start",
    { runtimeId: env.runtimeId, projectId: env.projectId, ...extra },
    commandId,
  );
  const created = expectSession(res.body);
  await env.h.container.sessions.supervisor.whenStarted();
  return created;
}

export async function readSession(env: Pick<SessionEnv, "h" | "auth">, sessionId: string): Promise<Session> {
  const res = await get(env.h, env.auth, `/api/sessions/${sessionId}`);
  return expectSession(res.body);
}

export async function waitForLifecycle(
  env: Pick<SessionEnv, "h" | "auth">,
  sessionId: string,
  lifecycle: SessionLifecycle,
): Promise<Session> {
  await vi.waitFor(async () => {
    expect((await readSession(env, sessionId)).lifecycle).toBe(lifecycle);
  }, { timeout: 15_000, interval: 10 });
  return readSession(env, sessionId);
}

export async function readOutput(env: Pick<SessionEnv, "h" | "auth">, sessionId: string, query = "") {
  const res = await get(env.h, env.auth, `/api/sessions/${sessionId}/output${query}`);
  const parsed = outputPageResult.parse(res.body);
  if (!parsed.ok) throw new Error(`output failed: ${parsed.error.code}`);
  return parsed.data;
}

export async function waitForOutputCount(env: Pick<SessionEnv, "h" | "auth">, sessionId: string, count: number) {
  await vi.waitFor(() => {
    const stored = env.h.container.db
      .prepare("SELECT COUNT(*) AS n FROM session_output WHERE session_id = ?")
      .get(sessionId) as { n: number };
    expect(stored.n).toBe(count);
  }, { timeout: 15_000, interval: 10 });
}

export function countRows(env: Pick<SessionEnv, "h">, table: string): number {
  return (env.h.container.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}
