import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  apiResultSchema,
  approvalDetailSchema,
  approvalListSchema,
  approvalRequestSchema,
  createProjectDataSchema,
  requestApprovalDataSchema,
  type ApiResult,
  type ApprovalRequest,
  type RequestApprovalData,
  type WorkspaceAction,
} from "../../../src/shared/contracts/index.js";
import type { RunPolicyPort, RunPolicyStatus } from "../../../src/server/application/permissions/index.js";
import type { OwnerContext } from "../../../src/server/application/permissions/approvalSupport.js";
import type { AuthorizeInput, EnforceOutcome } from "../../../src/server/application/permissions/authorization.js";
import { withTransaction } from "../../../src/server/application/unitOfWork.js";
import type { StoredEvent } from "../../../src/server/infrastructure/sqlite/eventJournal.js";
import { makeTempDir, type TempDir } from "../../helpers/fsKit.js";
import { command, get } from "./agentsKit.js";
import { startHarness, type Auth, type Harness, type HarnessOptions } from "./harness.js";

export { command, get } from "./agentsKit.js";

export const requestResult = apiResultSchema(requestApprovalDataSchema);
export const approvalResult = apiResultSchema(approvalRequestSchema);
export const detailResult = apiResultSchema(approvalDetailSchema);
export const listResult = apiResultSchema(approvalListSchema);

export const T0 = Date.parse("2026-12-05T10:00:00.000Z");

export type Clock = { ms: number; advance(ms: number): void };

export type ApprovalEnv = {
  h: Harness;
  auth: Auth;
  dir: TempDir;
  workspace: string;
  outside: string;
  projectId: string;
  clock: Clock;
  confirmedRuns: Set<string>;
  published: StoredEvent[];
  /** `approval.request` over HTTP; the payload defaults to a destructive action on src/a.txt. */
  request(payload?: Partial<{ action: WorkspaceAction; requestedPath: string } & Record<string, unknown>>): Promise<{
    status: number;
    body: ApiResult<RequestApprovalData>;
  }>;
  /** Requests a destructive action on `src/<name>`, expecting a pending approval. */
  pending(name?: string, extra?: Record<string, unknown>): Promise<ApprovalRequest>;
  decide(operation: "approve" | "deny" | "cancel", approval: Pick<ApprovalRequest, "approvalId" | "bindingHash">, commandId?: string, extra?: Record<string, unknown>): Promise<{
    status: number;
    body: ApiResult<ApprovalRequest>;
    headers: Record<string, unknown>;
  }>;
  detail(approvalId: string): Promise<{ status: number; body: ApiResult<unknown> }>;
  enforce(input: Partial<AuthorizeInput> & { requestedPath: string; action: WorkspaceAction }): EnforceOutcome;
  ctx(): OwnerContext;
  close(): Promise<void>;
};

export type ApprovalEnvOptions = {
  harness?: Partial<HarnessOptions>;
  persistent?: boolean;
  dir?: TempDir;
  /** Reopen an existing persistent database: reuse this project instead of creating one. */
  projectId?: string;
  startMs?: number;
};

export function makeClock(): Clock {
  const clock = { ms: T0, advance: (ms: number) => void (clock.ms += ms) };
  return clock;
}

/** Real server (HTTP, session, CSRF), real SQLite, a real temporary workspace, a fake clock. */
export async function setupApprovals(options: ApprovalEnvOptions = {}): Promise<ApprovalEnv> {
  const dir = options.dir ?? makeTempDir("agent-os-approvals-");
  const workspace = path.join(dir.root, "ws");
  const outside = path.join(dir.root, "outside");
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  for (const name of ["a.txt", "b.txt", "c.txt"]) fs.writeFileSync(path.join(workspace, "src", name), name);
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  const dataDir = path.join(dir.root, "data");
  const clock = makeClock();
  if (options.startMs !== undefined) clock.ms = options.startMs;
  const confirmedRuns = new Set<string>();
  const runPolicy: RunPolicyPort = {
    statusOf: (runId): RunPolicyStatus => (confirmedRuns.has(runId) ? "confirmed" : "not_confirmed"),
  };
  const h = await startHarness({
    approvals: { clock: () => clock.ms, runPolicy },
    ...(options.persistent === true ? { dbPath: path.join(dataDir, "agent-os.db"), dataDir } : {}),
    ...options.harness,
    app: { clock: () => clock.ms, ...options.harness?.app },
  });
  const published: StoredEvent[] = [];
  h.container.bus.subscribe((event) => {
    published.push(event);
  });
  const auth = await h.login();
  let projectId = options.projectId;
  if (projectId === undefined) {
    const created = await command(h, auth, "project.create", { name: "Approvals", workspacePath: workspace });
    const parsed = apiResultSchema(createProjectDataSchema).parse(created.body);
    if (!parsed.ok) throw new Error(`project.create failed: ${parsed.error.code}`);
    projectId = parsed.data.project.projectId;
  }
  const knownProjectId = projectId;

  const ctx = (): OwnerContext => ({ now: () => new Date(clock.ms).toISOString(), correlationId: randomUUID() });
  const env: ApprovalEnv = {
    h,
    auth,
    dir,
    workspace,
    outside,
    projectId: knownProjectId,
    clock,
    confirmedRuns,
    published,
    request: async (payload = {}) => {
      const res = await command(h, auth, "approval.request", {
        projectId: knownProjectId,
        action: "destructive",
        requestedPath: path.join("src", "a.txt"),
        ...payload,
      });
      return { status: res.status, body: requestResult.parse(res.body) };
    },
    pending: async (name = "a.txt", extra = {}) => {
      const { body } = await env.request({ requestedPath: path.join("src", name), ...extra });
      if (!body.ok || body.data.approval === undefined) throw new Error("expected a pending approval");
      return body.data.approval;
    },
    decide: async (operation, approval, commandId, extra = {}) => {
      const res = await command(
        h,
        auth,
        `approval.${operation}`,
        { approvalId: approval.approvalId, bindingHash: approval.bindingHash, ...extra },
        commandId,
      );
      return { status: res.status, body: approvalResult.parse(res.body), headers: res.headers };
    },
    detail: (approvalId) => get(h, auth, `/api/approvals/${approvalId}`),
    enforce: (input) =>
      withTransaction(h.container, (tx) =>
        h.container.approvals.service.enforce(tx, ctx(), { projectId: knownProjectId, ...input }),
      ),
    ctx,
    close: async () => {
      await h.close();
    },
  };
  return env;
}

export function cleanup(env: ApprovalEnv): Promise<void> {
  return env.close().finally(() => env.dir.cleanup());
}

export const rows = <T>(env: ApprovalEnv, sql: string, ...params: unknown[]): T[] =>
  env.h.container.db.prepare(sql).all(...params) as T[];

/** The id of the project's live (granted) workspace grant. */
export const liveGrantId = (env: ApprovalEnv): string => {
  const row = rows<{ grant_id: string }>(env, "SELECT grant_id FROM workspace_grants WHERE lifecycle = 'granted'")[0];
  if (row === undefined) throw new Error("no live grant");
  return row.grant_id;
};

export const errorCode = (body: ApiResult<unknown>): string | undefined => (body.ok ? undefined : body.error.code);
