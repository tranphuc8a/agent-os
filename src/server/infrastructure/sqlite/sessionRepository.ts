import { z } from "zod";
import {
  evidenceRefSchema,
  type EvidenceRef,
  type SessionLifecycle,
  type SessionOutputLine,
} from "../../../shared/contracts/index.js";
import type { Db } from "./database.js";

/** Server-side session record. `nativePid`/`pidStartedAt`/`nativeHandleId` never leave the backend. */
export type StoredSession = {
  seq: number;
  sessionId: string;
  runtimeId: string;
  agentId: string | null;
  agentSnapshotId: string | null;
  projectId: string | null;
  taskId: string | null;
  runId: string | null;
  name: string | null;
  lifecycle: SessionLifecycle;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string | null;
  failureCode: string | null;
  nativeHandleId: string | null;
  nativePid: number | null;
  pidStartedAt: string | null;
  outputCursor: number;
  outputBytes: number;
  outputTruncated: boolean;
};

type SessionRow = {
  seq: number;
  session_id: string;
  runtime_id: string;
  agent_id: string | null;
  agent_snapshot_id: string | null;
  project_id: string | null;
  task_id: string | null;
  run_id: string | null;
  name: string | null;
  lifecycle: SessionLifecycle;
  created_at: string;
  updated_at: string;
  last_activity_at: string | null;
  failure_code: string | null;
  native_handle_id: string | null;
  native_pid: number | null;
  pid_started_at: string | null;
  output_cursor: number;
  output_bytes: number;
  output_truncated: number;
};

const evidenceListSchema = z.array(evidenceRefSchema);

function toSession(row: SessionRow): StoredSession {
  return {
    seq: row.seq,
    sessionId: row.session_id,
    runtimeId: row.runtime_id,
    agentId: row.agent_id,
    agentSnapshotId: row.agent_snapshot_id,
    projectId: row.project_id,
    taskId: row.task_id,
    runId: row.run_id,
    name: row.name,
    lifecycle: row.lifecycle,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActivityAt: row.last_activity_at,
    failureCode: row.failure_code,
    nativeHandleId: row.native_handle_id,
    nativePid: row.native_pid,
    pidStartedAt: row.pid_started_at,
    outputCursor: row.output_cursor,
    outputBytes: row.output_bytes,
    outputTruncated: row.output_truncated === 1,
  };
}

export type NewSession = {
  sessionId: string;
  runtimeId: string;
  agentId?: string;
  agentSnapshotId?: string;
  projectId?: string;
  taskId?: string;
  runId?: string;
  createdAt: string;
};

export function insertSession(db: Db, session: NewSession): void {
  db.prepare(
    `INSERT INTO sessions (session_id, runtime_id, agent_id, agent_snapshot_id, project_id, task_id, run_id,
       lifecycle, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'creating', ?, ?)`,
  ).run(
    session.sessionId,
    session.runtimeId,
    session.agentId ?? null,
    session.agentSnapshotId ?? null,
    session.projectId ?? null,
    session.taskId ?? null,
    session.runId ?? null,
    session.createdAt,
    session.createdAt,
  );
}

export function findSession(db: Db, sessionId: string): StoredSession | undefined {
  const row = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionId) as SessionRow | undefined;
  return row === undefined ? undefined : toSession(row);
}

export type SessionFilter = {
  projectId?: string;
  taskId?: string;
  lifecycle?: SessionLifecycle;
  /** Only sessions with seq strictly below this (newest-first paging). */
  beforeSeq?: number;
  limit: number;
};

/** Newest first; `limit` rows exactly (the caller asks for one extra to learn whether more follow). */
export function listSessions(db: Db, filter: SessionFilter): StoredSession[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.projectId !== undefined) {
    where.push("project_id = ?");
    args.push(filter.projectId);
  }
  if (filter.taskId !== undefined) {
    where.push("task_id = ?");
    args.push(filter.taskId);
  }
  if (filter.lifecycle !== undefined) {
    where.push("lifecycle = ?");
    args.push(filter.lifecycle);
  }
  if (filter.beforeSeq !== undefined) {
    where.push("seq < ?");
    args.push(filter.beforeSeq);
  }
  const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
  const rows = db
    .prepare(`SELECT * FROM sessions ${clause} ORDER BY seq DESC LIMIT ?`)
    .all(...args, filter.limit) as SessionRow[];
  return rows.map(toSession);
}

export function listSessionsInLifecycles(db: Db, lifecycles: readonly SessionLifecycle[]): StoredSession[] {
  const marks = lifecycles.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT * FROM sessions WHERE lifecycle IN (${marks}) ORDER BY seq`)
    .all(...lifecycles) as SessionRow[];
  return rows.map(toSession);
}

export type LifecycleUpdate = {
  sessionId: string;
  lifecycle: SessionLifecycle;
  updatedAt: string;
  /** Set on a move to `failed`; cleared (NULL) otherwise. */
  failureCode?: string;
};

export function updateLifecycle(db: Db, update: LifecycleUpdate): void {
  db.prepare("UPDATE sessions SET lifecycle = ?, updated_at = ?, failure_code = ? WHERE session_id = ?").run(
    update.lifecycle,
    update.updatedAt,
    update.failureCode ?? null,
    update.sessionId,
  );
}

export function updateName(db: Db, sessionId: string, name: string, updatedAt: string): void {
  db.prepare("UPDATE sessions SET name = ?, updated_at = ? WHERE session_id = ?").run(name, updatedAt, sessionId);
}

export function recordNativeHandle(
  db: Db,
  sessionId: string,
  handle: { nativeHandleId: string; pid?: number; pidStartedAt?: string },
): void {
  db.prepare("UPDATE sessions SET native_handle_id = ?, native_pid = ?, pid_started_at = ? WHERE session_id = ?").run(
    handle.nativeHandleId,
    handle.pid ?? null,
    handle.pidStartedAt ?? null,
    sessionId,
  );
}

export function touchActivity(db: Db, sessionId: string, at: string): void {
  db.prepare("UPDATE sessions SET last_activity_at = ?, updated_at = ? WHERE session_id = ?").run(at, at, sessionId);
}

export function saveOutputCounters(
  db: Db,
  sessionId: string,
  counters: { outputCursor: number; outputBytes: number; outputTruncated: boolean; activityAt: string },
): void {
  db.prepare(
    `UPDATE sessions SET output_cursor = ?, output_bytes = ?, output_truncated = ?, last_activity_at = ?,
       updated_at = ? WHERE session_id = ?`,
  ).run(
    counters.outputCursor,
    counters.outputBytes,
    counters.outputTruncated ? 1 : 0,
    counters.activityAt,
    counters.activityAt,
    sessionId,
  );
}

export type NewHistory = {
  sessionId: string;
  from: SessionLifecycle | null;
  to: SessionLifecycle;
  reasonCode?: string;
  evidence: EvidenceRef[];
  /** Server-internal facts (pid, pid start time); never serialized to the client. */
  detail?: Record<string, string | number | null>;
  correlationId: string;
  at: string;
};

export function insertHistory(db: Db, entry: NewHistory): void {
  db.prepare(
    `INSERT INTO session_state_history (session_id, from_lifecycle, to_lifecycle, reason_code, evidence_json,
       detail_json, correlation_id, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.sessionId,
    entry.from,
    entry.to,
    entry.reasonCode ?? null,
    JSON.stringify(entry.evidence),
    entry.detail === undefined ? null : JSON.stringify(entry.detail),
    entry.correlationId,
    entry.at,
  );
}

export type StoredHistory = {
  historyId: number;
  from: SessionLifecycle | null;
  to: SessionLifecycle;
  reasonCode: string | null;
  evidence: EvidenceRef[];
  detail: Record<string, string | number | null> | null;
  at: string;
};

export function listHistory(db: Db, sessionId: string): StoredHistory[] {
  const rows = db
    .prepare("SELECT * FROM session_state_history WHERE session_id = ? ORDER BY history_id")
    .all(sessionId) as {
    history_id: number;
    from_lifecycle: SessionLifecycle | null;
    to_lifecycle: SessionLifecycle;
    reason_code: string | null;
    evidence_json: string;
    detail_json: string | null;
    at: string;
  }[];
  return rows.map((row) => ({
    historyId: row.history_id,
    from: row.from_lifecycle,
    to: row.to_lifecycle,
    reasonCode: row.reason_code,
    evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
    detail: row.detail_json === null ? null : (JSON.parse(row.detail_json) as Record<string, string | number | null>),
    at: row.at,
  }));
}

/** Evidence of the newest state-history row that carries any (the owner proof behind the current state). */
export function latestEvidence(db: Db, sessionId: string): EvidenceRef[] {
  const row = db
    .prepare("SELECT evidence_json FROM session_state_history WHERE session_id = ? ORDER BY history_id DESC LIMIT 1")
    .get(sessionId) as { evidence_json: string } | undefined;
  return row === undefined ? [] : evidenceListSchema.parse(JSON.parse(row.evidence_json));
}

/** The reason code recorded with the newest transition into `stopped` (why it was stopped); undefined when none was. */
export function stoppedReasonCode(db: Db, sessionId: string): string | undefined {
  const row = db
    .prepare("SELECT reason_code FROM session_state_history WHERE session_id = ? AND to_lifecycle = 'stopped' ORDER BY history_id DESC LIMIT 1")
    .get(sessionId) as { reason_code: string | null } | undefined;
  return row?.reason_code ?? undefined;
}

export type NewOutputLine = {
  sessionId: string;
  sequence: number;
  eventId: string;
  outputType: SessionOutputLine["outputType"];
  text: string;
  occurredAt: string;
  truncated: boolean;
};

export function insertOutputLine(db: Db, line: NewOutputLine): void {
  db.prepare(
    `INSERT INTO session_output (session_id, sequence, event_id, output_type, text, occurred_at, truncated)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(line.sessionId, line.sequence, line.eventId, line.outputType, line.text, line.occurredAt, line.truncated ? 1 : 0);
}

export function hasOutputEvent(db: Db, sessionId: string, eventId: string): boolean {
  return (
    db.prepare("SELECT 1 FROM session_output WHERE session_id = ? AND event_id = ?").get(sessionId, eventId) !==
    undefined
  );
}

type OutputRow = {
  sequence: number;
  output_type: SessionOutputLine["outputType"];
  text: string;
  occurred_at: string;
  truncated: number;
};

function toLine(row: OutputRow): SessionOutputLine {
  return {
    sequence: row.sequence,
    outputType: row.output_type,
    text: row.text,
    occurredAt: row.occurred_at,
    ...(row.truncated === 1 ? { truncated: true } : {}),
  };
}

/** Lines with sequence > `after`, ascending, at most `limit` rows. */
export function readOutputAfter(db: Db, sessionId: string, after: number, limit: number): SessionOutputLine[] {
  const rows = db
    .prepare(
      `SELECT sequence, output_type, text, occurred_at, truncated FROM session_output
       WHERE session_id = ? AND sequence > ? ORDER BY sequence LIMIT ?`,
    )
    .all(sessionId, after, limit) as OutputRow[];
  return rows.map(toLine);
}
