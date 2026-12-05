import {
  agentLimitsSchema,
  evidenceRefSchema,
  type AgentConfig,
  type AgentLifecycle,
  type AgentSnapshot,
} from "../../../shared/contracts/index.js";
import { z } from "zod";
import { nameKeyOf } from "../../domain/agents/agentRules.js";
import type { Db } from "./database.js";

type AgentRow = {
  agent_id: string;
  name: string;
  role_description: string;
  instructions: string;
  runtime_id: string;
  model: string | null;
  default_project_id: string | null;
  limits_json: string | null;
  lifecycle: AgentLifecycle;
  created_at: string;
  updated_at: string;
};

type SnapshotRow = {
  snapshot_id: string;
  agent_id: string;
  created_at: string;
  lifecycle: "created" | "immutable";
  name: string;
  role_description: string;
  instructions: string;
  runtime_id: string;
  model: string | null;
  default_project_id: string | null;
  limits_json: string | null;
  runtime_evidence_json: string;
};

const evidenceListSchema = z.array(evidenceRefSchema);

function limitsFrom(json: string | null): AgentConfig["limits"] {
  return json === null ? undefined : agentLimitsSchema.parse(JSON.parse(json));
}

function toAgent(row: AgentRow): AgentConfig {
  const agent: AgentConfig = {
    agentId: row.agent_id,
    name: row.name,
    roleDescription: row.role_description,
    instructions: row.instructions,
    runtimeId: row.runtime_id,
    lifecycle: row.lifecycle,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.model !== null) agent.model = row.model;
  if (row.default_project_id !== null) agent.defaultProjectId = row.default_project_id;
  const limits = limitsFrom(row.limits_json);
  if (limits !== undefined) agent.limits = limits;
  return agent;
}

function toSnapshot(row: SnapshotRow): AgentSnapshot {
  const snapshot: AgentSnapshot = {
    snapshotId: row.snapshot_id,
    agentId: row.agent_id,
    createdAt: row.created_at,
    lifecycle: row.lifecycle,
    name: row.name,
    roleDescription: row.role_description,
    instructions: row.instructions,
    runtimeId: row.runtime_id,
    runtimeEvidence: evidenceListSchema.parse(JSON.parse(row.runtime_evidence_json)),
  };
  if (row.model !== null) snapshot.model = row.model;
  if (row.default_project_id !== null) snapshot.defaultProjectId = row.default_project_id;
  const limits = limitsFrom(row.limits_json);
  if (limits !== undefined) snapshot.limits = limits;
  return snapshot;
}

const limitsJson = (limits: AgentConfig["limits"]): string | null =>
  limits === undefined ? null : JSON.stringify(limits);

export function insertAgent(db: Db, agent: AgentConfig): void {
  db.prepare(
    `INSERT INTO agents (agent_id, name, name_key, role_description, instructions, runtime_id, model,
       default_project_id, limits_json, lifecycle, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    agent.agentId,
    agent.name,
    nameKeyOf(agent.name),
    agent.roleDescription,
    agent.instructions,
    agent.runtimeId,
    agent.model ?? null,
    agent.defaultProjectId ?? null,
    limitsJson(agent.limits),
    agent.lifecycle,
    agent.createdAt,
    agent.updatedAt,
  );
}

/** Rewrites the mutable columns of an existing agent (identity and createdAt never change). */
export function saveAgent(db: Db, agent: AgentConfig): void {
  const info = db
    .prepare(
      `UPDATE agents SET name = ?, name_key = ?, role_description = ?, instructions = ?, runtime_id = ?,
         model = ?, default_project_id = ?, limits_json = ?, lifecycle = ?, updated_at = ?
       WHERE agent_id = ?`,
    )
    .run(
      agent.name,
      nameKeyOf(agent.name),
      agent.roleDescription,
      agent.instructions,
      agent.runtimeId,
      agent.model ?? null,
      agent.defaultProjectId ?? null,
      limitsJson(agent.limits),
      agent.lifecycle,
      agent.updatedAt,
      agent.agentId,
    );
  if (info.changes !== 1) throw new Error(`agent ${agent.agentId} not found for update`);
}

export function findAgent(db: Db, agentId: string): AgentConfig | undefined {
  const row = db.prepare("SELECT * FROM agents WHERE agent_id = ?").get(agentId) as AgentRow | undefined;
  return row === undefined ? undefined : toAgent(row);
}

/** True when a not-deleted agent other than `exceptAgentId` already uses this name (case-insensitive). */
export function isNameTaken(db: Db, name: string, exceptAgentId?: string): boolean {
  const row = db
    .prepare("SELECT 1 AS taken FROM agents WHERE name_key = ? AND lifecycle <> 'deleted' AND agent_id <> ?")
    .get(nameKeyOf(name), exceptAgentId ?? "") as { taken: number } | undefined;
  return row !== undefined;
}

export type AgentFilter = { lifecycle?: AgentLifecycle; q?: string };

/** Without a lifecycle filter, deleted agents are not listed. `q` matches name or role (case-insensitive). */
export function listAgents(db: Db, filter: AgentFilter = {}): AgentConfig[] {
  const rows =
    filter.lifecycle === undefined
      ? (db.prepare("SELECT * FROM agents WHERE lifecycle <> 'deleted' ORDER BY name_key, agent_id").all() as AgentRow[])
      : (db
          .prepare("SELECT * FROM agents WHERE lifecycle = ? ORDER BY name_key, agent_id")
          .all(filter.lifecycle) as AgentRow[]);
  const agents = rows.map(toAgent);
  if (filter.q === undefined) return agents;
  const needle = nameKeyOf(filter.q);
  return agents.filter(
    (agent) => nameKeyOf(agent.name).includes(needle) || nameKeyOf(agent.roleDescription).includes(needle),
  );
}

export function insertSnapshot(db: Db, snapshot: AgentSnapshot): void {
  db.prepare(
    `INSERT INTO agent_snapshots (snapshot_id, agent_id, created_at, lifecycle, name, role_description,
       instructions, runtime_id, model, default_project_id, limits_json, runtime_evidence_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    snapshot.snapshotId,
    snapshot.agentId,
    snapshot.createdAt,
    snapshot.lifecycle,
    snapshot.name,
    snapshot.roleDescription,
    snapshot.instructions,
    snapshot.runtimeId,
    snapshot.model ?? null,
    snapshot.defaultProjectId ?? null,
    limitsJson(snapshot.limits),
    JSON.stringify(snapshot.runtimeEvidence),
  );
}

export function findSnapshot(db: Db, snapshotId: string): AgentSnapshot | undefined {
  const row = db.prepare("SELECT * FROM agent_snapshots WHERE snapshot_id = ?").get(snapshotId) as
    | SnapshotRow
    | undefined;
  return row === undefined ? undefined : toSnapshot(row);
}

/** Oldest first; remains readable for disabled and deleted agents. */
export function listSnapshots(db: Db, agentId: string): AgentSnapshot[] {
  const rows = db
    .prepare("SELECT * FROM agent_snapshots WHERE agent_id = ? ORDER BY created_at, rowid")
    .all(agentId) as SnapshotRow[];
  return rows.map(toSnapshot);
}
