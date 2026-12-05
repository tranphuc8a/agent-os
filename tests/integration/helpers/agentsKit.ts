import { randomUUID } from "node:crypto";
import {
  agentConfigSchema,
  agentListSchema,
  agentSnapshotListSchema,
  apiResultSchema,
  type AgentConfig,
  type ApiResult,
} from "../../../src/shared/contracts/index.js";
import { withTransaction } from "../../../src/server/application/unitOfWork.js";
import { createAgentSnapshot } from "../../../src/server/application/agents/agentSnapshots.js";
import { insertProject } from "../../../src/server/infrastructure/sqlite/projectRepository.js";
import { HOST_HEADER, type Auth, type Harness } from "./harness.js";

export const agentResult = apiResultSchema(agentConfigSchema);
export const agentListResult = apiResultSchema(agentListSchema);
export const snapshotListResult = apiResultSchema(agentSnapshotListSchema);

export type AgentInput = {
  name: string;
  roleDescription: string;
  instructions: string;
  runtimeId: string;
  lifecycle: "draft" | "active";
  model?: string;
  defaultProjectId?: string;
  limits?: { outputFormat?: string };
};

export function validInput(overrides: Partial<AgentInput> = {}): AgentInput {
  return {
    name: "Reviewer",
    roleDescription: "Reviews pull requests",
    instructions: "Be thorough and concise.",
    runtimeId: "runtime-a",
    lifecycle: "active",
    ...overrides,
  };
}

export function envelope(payload: unknown, commandId: string = randomUUID()) {
  return { commandId, correlationId: randomUUID(), payload };
}

export async function command(h: Harness, auth: Auth, operation: string, payload: unknown, commandId?: string) {
  const res = await h.post(auth, operation, envelope(payload, commandId));
  return { status: res.statusCode, headers: res.headers, body: res.json<ApiResult<unknown>>() };
}

export async function createAgent(h: Harness, auth: Auth, overrides: Partial<AgentInput> = {}): Promise<AgentConfig> {
  const res = await h.post(auth, "agent.create", envelope(validInput(overrides)));
  const parsed = agentResult.parse(res.json());
  if (!parsed.ok) throw new Error(`create failed: ${parsed.error.code}`);
  return parsed.data;
}

export async function get(h: Harness, auth: Auth | null, url: string) {
  const res = await h.app.inject({
    method: "GET",
    url,
    headers: { host: HOST_HEADER, ...(auth === null ? {} : { cookie: auth.cookie }) },
  });
  return { status: res.statusCode, body: res.json<ApiResult<unknown>>() };
}

export function snapshotNow(h: Harness, agentId: string, runtimeEvidence: unknown[] = []) {
  return withTransaction(h.container, (tx) =>
    createAgentSnapshot(
      tx,
      { agentId, runtimeEvidence: runtimeEvidence as never },
      { now: () => new Date().toISOString(), correlationId: randomUUID() },
    ),
  );
}

/** Inserts a project row directly (MOD-03 has its own tests) and returns its id. */
export function seedProject(h: Harness, lifecycle: "draft" | "active" | "archived" = "active"): string {
  const projectId = randomUUID();
  const at = "2026-01-01T00:00:00.000Z";
  insertProject(h.container.db, {
    project: {
      projectId,
      name: "Seeded project",
      workspacePath: "/seeded",
      metadata: {},
      lifecycle,
      accessibility: "available",
      accessibilityCheckedAt: at,
      accessibilityEvidence: [],
      createdAt: at,
      updatedAt: at,
    },
    searchText: "seeded project",
  });
  return projectId;
}
