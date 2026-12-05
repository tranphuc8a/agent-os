import { randomUUID } from "node:crypto";
import {
  apiResultSchema,
  handoffDetailSchema,
  messageDetailSchema,
  messageListSchema,
  messageRecordSchema,
  type ApiResult,
  type HandoffDetail,
  type MessageDetail,
  type MessageList,
  type MessageRecord,
} from "../../../src/shared/contracts/index.js";
import type { CollaborationService } from "../../../src/server/application/collaboration/index.js";
import { withTransaction } from "../../../src/server/application/unitOfWork.js";
import { insertSession } from "../../../src/server/infrastructure/sqlite/sessionRepository.js";
import { command, createAgent, get } from "./agentsKit.js";
import { startHarness, type Auth, type Harness, type HarnessOptions } from "./harness.js";
import { seedRuntime } from "./sessionsKit.js";
import { createTask, seedProject } from "./tasksKit.js";

export { command, envelope, get } from "./agentsKit.js";

export const messageResult = apiResultSchema(messageRecordSchema);
export const handoffResult = apiResultSchema(handoffDetailSchema);
export const detailResult = apiResultSchema(messageDetailSchema);
export const listResult = apiResultSchema(messageListSchema);

export type CollabEnv = {
  h: Harness;
  auth: Auth;
  projectId: string;
  owner: string;
  contributor: string;
  reviewer: string;
  /** An existing agent with no role on the task. */
  outsider: string;
  taskId: string;
  /** A session of the contributor on the task. */
  sessionId: string;
  service: CollaborationService;
  send(payload: Record<string, unknown>, commandId?: string): Promise<{ status: number; body: ApiResult<MessageRecord>; headers: Record<string, unknown> }>;
  handoff(payload: Record<string, unknown>, commandId?: string): Promise<{ status: number; body: ApiResult<HandoffDetail>; headers: Record<string, unknown> }>;
  deliver(handoffId: string, commandId?: string): Promise<{ status: number; body: ApiResult<HandoffDetail> }>;
  message(messageId: string): Promise<{ status: number; body: ApiResult<MessageDetail> }>;
  list(query?: string): Promise<{ status: number; body: ApiResult<MessageList> }>;
  handoffDetail(handoffId: string): Promise<{ status: number; body: ApiResult<HandoffDetail> }>;
  /** Runs `fn` as an owner module would: inside the backend, in one unit of work. */
  inTx<T>(fn: (tx: Parameters<Parameters<typeof withTransaction>[1]>[0], ctx: { now(): string; correlationId: string }) => T): T;
  close(): Promise<void>;
};

export const ownerContext = () => ({ now: () => new Date().toISOString(), correlationId: randomUUID() });

export async function setupCollaboration(options: HarnessOptions = {}): Promise<CollabEnv> {
  const h = await startHarness(options);
  const auth = await h.login();
  const projectId = seedProject(h);
  const owner = (await createAgent(h, auth, { name: "Owner" })).agentId;
  const contributor = (await createAgent(h, auth, { name: "Contributor" })).agentId;
  const reviewer = (await createAgent(h, auth, { name: "Reviewer" })).agentId;
  const outsider = (await createAgent(h, auth, { name: "Outsider" })).agentId;
  const task = await createTask(h, auth, projectId, {
    ownerAgentId: owner,
    contributorAgentIds: [contributor],
    reviewerAgentIds: [reviewer],
    acceptanceCriteria: [{ description: "Tests pass", required: true }],
  });
  const sessionId = randomUUID();
  insertSession(h.container.db, {
    sessionId,
    runtimeId: seedRuntime(h),
    agentId: contributor,
    projectId,
    taskId: task.task.taskId,
    createdAt: new Date().toISOString(),
  });
  return {
    h,
    auth,
    projectId,
    owner,
    contributor,
    reviewer,
    outsider,
    taskId: task.task.taskId,
    sessionId,
    service: h.container.collaboration.service,
    send: async (payload, commandId) => {
      const res = await command(h, auth, "collaboration.message.create", payload, commandId);
      return { status: res.status, headers: res.headers, body: res.body as ApiResult<MessageRecord> };
    },
    handoff: async (payload, commandId) => {
      const res = await command(h, auth, "collaboration.handoff.create", payload, commandId);
      return { status: res.status, headers: res.headers, body: res.body as ApiResult<HandoffDetail> };
    },
    deliver: async (handoffId, commandId) => {
      const res = await command(h, auth, "collaboration.handoff.deliver", { handoffId }, commandId);
      return { status: res.status, body: res.body as ApiResult<HandoffDetail> };
    },
    message: async (messageId) => {
      const res = await get(h, auth, `/api/collaboration/messages/${messageId}`);
      return { status: res.status, body: res.body as ApiResult<MessageDetail> };
    },
    list: async (query = "") => {
      const res = await get(h, auth, `/api/collaboration/messages${query === "" ? "" : `?${query}`}`);
      return { status: res.status, body: res.body as ApiResult<MessageList> };
    },
    handoffDetail: async (handoffId) => {
      const res = await get(h, auth, `/api/collaboration/handoffs/${handoffId}`);
      return { status: res.status, body: res.body as ApiResult<HandoffDetail> };
    },
    inTx: (fn) => withTransaction(h.container, (tx) => fn(tx, ownerContext())),
    close: () => h.close(),
  };
}

export function unwrap<T>(result: ApiResult<T>): T {
  if (!result.ok) throw new Error(`expected success, got ${result.error.code}: ${result.error.message}`);
  return result.data;
}

export function errorOf(result: ApiResult<unknown>) {
  if (result.ok) throw new Error("expected a failure");
  return result.error;
}

