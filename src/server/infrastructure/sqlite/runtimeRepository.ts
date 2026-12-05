import { z } from "zod";
import {
  CAPABILITY_NAMES,
  evidenceRefSchema,
  type AuthenticationState,
  type CapabilityName,
  type CapabilityState,
  type EvidenceRef,
  type RuntimeKind,
  type RuntimeLifecycle,
  type RuntimeReason,
} from "../../../shared/contracts/index.js";
import { ALL_UNKNOWN, type CapabilityStates } from "../../domain/runtime/lifecycle.js";
import type { Db } from "./database.js";

export type StoredRuntime = {
  runtimeId: string;
  kind: RuntimeKind;
  name: string;
  executablePath: string | null;
  pathKey: string | null;
  /** `dev:ino:size:mtimeNs` of the resolved file when last registered/discovered/probed; null = never pinned (must be probed). */
  executableIdentity: string | null;
  installedVersion: string | null;
  lifecycle: RuntimeLifecycle;
  source: "discovered" | "manual";
  authenticationState: AuthenticationState;
  /** 'authenticated' or the terminal lifecycle of the last probe; null = never probed. */
  probeState: string | null;
  reason: RuntimeReason | null;
  evidence: EvidenceRef[];
  checkedAt: string;
  createdAt: string;
};

type RuntimeRow = {
  runtime_id: string;
  kind: RuntimeKind;
  name: string;
  executable_path: string | null;
  path_key: string | null;
  executable_identity: string | null;
  installed_version: string | null;
  lifecycle: RuntimeLifecycle;
  source: "discovered" | "manual";
  authentication_state: AuthenticationState;
  probe_state: string | null;
  reason_code: string | null;
  reason_message: string | null;
  reason_next_action: string | null;
  evidence_json: string;
  checked_at: string;
  created_at: string;
};

const evidenceListSchema = z.array(evidenceRefSchema);

function toRuntime(row: RuntimeRow): StoredRuntime {
  return {
    runtimeId: row.runtime_id,
    kind: row.kind,
    name: row.name,
    executablePath: row.executable_path,
    pathKey: row.path_key,
    executableIdentity: row.executable_identity,
    installedVersion: row.installed_version,
    lifecycle: row.lifecycle,
    source: row.source,
    authenticationState: row.authentication_state,
    probeState: row.probe_state,
    reason:
      row.reason_code === null || row.reason_message === null
        ? null
        : {
            code: row.reason_code,
            message: row.reason_message,
            ...(row.reason_next_action === null ? {} : { nextAction: row.reason_next_action }),
          },
    evidence: evidenceListSchema.parse(JSON.parse(row.evidence_json)),
    checkedAt: row.checked_at,
    createdAt: row.created_at,
  };
}

export function findRuntime(db: Db, runtimeId: string): StoredRuntime | undefined {
  const row = db.prepare("SELECT * FROM runtimes WHERE runtime_id = ?").get(runtimeId) as RuntimeRow | undefined;
  return row === undefined ? undefined : toRuntime(row);
}

export function listRuntimes(db: Db): StoredRuntime[] {
  const rows = db.prepare("SELECT * FROM runtimes ORDER BY kind, created_at, runtime_id").all() as RuntimeRow[];
  return rows.map(toRuntime);
}

export function findRuntimeByPath(db: Db, kind: RuntimeKind, pathKey: string): StoredRuntime | undefined {
  const row = db.prepare("SELECT * FROM runtimes WHERE kind = ? AND path_key = ?").get(kind, pathKey) as
    | RuntimeRow
    | undefined;
  return row === undefined ? undefined : toRuntime(row);
}

export function findPlaceholder(db: Db, kind: RuntimeKind): StoredRuntime | undefined {
  const row = db.prepare("SELECT * FROM runtimes WHERE kind = ? AND path_key IS NULL").get(kind) as
    | RuntimeRow
    | undefined;
  return row === undefined ? undefined : toRuntime(row);
}

export function hasRuntimeWithPath(db: Db, kind: RuntimeKind): boolean {
  return db.prepare("SELECT 1 FROM runtimes WHERE kind = ? AND path_key IS NOT NULL LIMIT 1").get(kind) !== undefined;
}

function params(runtime: StoredRuntime) {
  return [
    runtime.kind,
    runtime.name,
    runtime.executablePath,
    runtime.pathKey,
    runtime.executableIdentity,
    runtime.installedVersion,
    runtime.lifecycle,
    runtime.source,
    runtime.authenticationState,
    runtime.probeState,
    runtime.reason?.code ?? null,
    runtime.reason?.message ?? null,
    runtime.reason?.nextAction ?? null,
    JSON.stringify(runtime.evidence),
    runtime.checkedAt,
  ] as const;
}

export function insertRuntime(db: Db, runtime: StoredRuntime): void {
  db.prepare(
    `INSERT INTO runtimes (runtime_id, kind, name, executable_path, path_key, executable_identity, installed_version,
       lifecycle, source, authentication_state, probe_state, reason_code, reason_message, reason_next_action,
       evidence_json, checked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(runtime.runtimeId, ...params(runtime), runtime.createdAt);
}

export function updateRuntime(db: Db, runtime: StoredRuntime): void {
  db.prepare(
    `UPDATE runtimes SET kind = ?, name = ?, executable_path = ?, path_key = ?, executable_identity = ?,
       installed_version = ?, lifecycle = ?, source = ?, authentication_state = ?, probe_state = ?, reason_code = ?,
       reason_message = ?, reason_next_action = ?, evidence_json = ?, checked_at = ?
     WHERE runtime_id = ?`,
  ).run(...params(runtime), runtime.runtimeId);
}

export type NewRuntimeCheck = {
  checkId: string;
  runtimeId: string;
  checkType: "discover" | "register" | "probe" | "capability" | "restart";
  fromLifecycle: RuntimeLifecycle | null;
  toLifecycle: RuntimeLifecycle;
  reason: RuntimeReason | null;
  installedVersion: string | null;
  authenticationState: AuthenticationState | null;
  eventId: string;
  correlationId: string;
  checkedAt: string;
};

export function insertRuntimeCheck(db: Db, check: NewRuntimeCheck): void {
  db.prepare(
    `INSERT INTO runtime_checks (check_id, runtime_id, check_type, from_lifecycle, to_lifecycle, reason_code,
       reason_message, installed_version, authentication_state, event_id, correlation_id, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    check.checkId,
    check.runtimeId,
    check.checkType,
    check.fromLifecycle,
    check.toLifecycle,
    check.reason?.code ?? null,
    check.reason?.message ?? null,
    check.installedVersion,
    check.authenticationState,
    check.eventId,
    check.correlationId,
    check.checkedAt,
  );
}

export type RuntimeCheckRow = NewRuntimeCheck;

export type NewCapabilityEvidence = {
  runtimeId: string;
  capability: CapabilityName;
  state: CapabilityState;
  evidence: EvidenceRef[];
  note: string | null;
  observedAt: string;
  eventId: string;
  correlationId: string;
};

export function insertCapabilityEvidence(db: Db, row: NewCapabilityEvidence): number {
  const info = db
    .prepare(
      `INSERT INTO capability_evidence (runtime_id, capability, state, evidence_json, note, observed_at, event_id, correlation_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.runtimeId,
      row.capability,
      row.state,
      JSON.stringify(row.evidence),
      row.note,
      row.observedAt,
      row.eventId,
      row.correlationId,
    );
  return Number(info.lastInsertRowid);
}

type EvidenceRow = {
  capability: CapabilityName;
  state: CapabilityState;
  evidence_json: string;
  observed_at: string;
};

export type LatestCapabilities = {
  states: CapabilityStates;
  evidence: EvidenceRef[];
  /** Latest observation time across the three capabilities; undefined when nothing was ever recorded. */
  observedAt: string | undefined;
};

/**
 * Newest observation per capability. A `supported` or `unsupported` row only counts when it carries
 * a verified EvidenceRef (defence in depth: recording enforces it too); otherwise it reads as unknown.
 */
export function latestCapabilities(db: Db, runtimeId: string): LatestCapabilities {
  const rows = db
    .prepare(
      `SELECT capability, state, evidence_json, observed_at FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY capability ORDER BY observed_at DESC, evidence_id DESC) AS rn
         FROM capability_evidence WHERE runtime_id = ?
       ) WHERE rn = 1`,
    )
    .all(runtimeId) as EvidenceRow[];
  const states: CapabilityStates = { ...ALL_UNKNOWN };
  const evidence: EvidenceRef[] = [];
  let observedAt: string | undefined;
  for (const row of rows) {
    if (!CAPABILITY_NAMES.includes(row.capability)) continue;
    const refs = evidenceListSchema.parse(JSON.parse(row.evidence_json));
    const counts = refs.some((ref) => ref.status === "verified");
    states[row.capability] = row.state === "unknown" || !counts ? "unknown" : row.state;
    evidence.push(...refs);
    if (observedAt === undefined || row.observed_at > observedAt) observedAt = row.observed_at;
  }
  return { states, evidence, observedAt };
}

export function listRuntimeChecks(db: Db, runtimeId: string): RuntimeCheckRow[] {
  const rows = db
    .prepare("SELECT * FROM runtime_checks WHERE runtime_id = ? ORDER BY checked_at, rowid")
    .all(runtimeId) as {
    check_id: string;
    runtime_id: string;
    check_type: NewRuntimeCheck["checkType"];
    from_lifecycle: RuntimeLifecycle | null;
    to_lifecycle: RuntimeLifecycle;
    reason_code: string | null;
    reason_message: string | null;
    installed_version: string | null;
    authentication_state: AuthenticationState | null;
    event_id: string;
    correlation_id: string;
    checked_at: string;
  }[];
  return rows.map((row) => ({
    checkId: row.check_id,
    runtimeId: row.runtime_id,
    checkType: row.check_type,
    fromLifecycle: row.from_lifecycle,
    toLifecycle: row.to_lifecycle,
    reason:
      row.reason_code === null || row.reason_message === null
        ? null
        : { code: row.reason_code, message: row.reason_message },
    installedVersion: row.installed_version,
    authenticationState: row.authentication_state,
    eventId: row.event_id,
    correlationId: row.correlation_id,
    checkedAt: row.checked_at,
  }));
}
