export type Migration = { version: number; name: string; sql: string };

/**
 * Forward-only migrations, defined in TypeScript so they ship inside the compiled output.
 * NEVER edit a migration that has shipped: its checksum is recorded and a change is refused
 * at startup. Add a new migration with the next version number instead.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "events_and_commands",
    sql: `
CREATE TABLE events (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id       TEXT NOT NULL UNIQUE,
  entity_type    TEXT NOT NULL,
  entity_id      TEXT NOT NULL,
  event_type     TEXT NOT NULL,
  occurred_at    TEXT NOT NULL,
  source         TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  sequence       INTEGER NULL,
  payload_json   TEXT NOT NULL
);
CREATE INDEX idx_events_entity ON events (entity_type, entity_id);
CREATE INDEX idx_events_correlation ON events (correlation_id);

CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN
  SELECT RAISE(ABORT, 'events is append-only: UPDATE rejected');
END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN
  SELECT RAISE(ABORT, 'events is append-only: DELETE rejected');
END;

CREATE TABLE commands (
  command_id     TEXT PRIMARY KEY,
  operation      TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
  result_json    TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: "commands_payload_hash",
    // sha256 (hex) of the canonical JSON of the validated payload. '' marks rows written before
    // this migration: they have no recorded payload, so replays of them skip the payload check.
    sql: `
ALTER TABLE commands ADD COLUMN payload_hash TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 3,
    name: "projects_and_workspace_grants",
    // search_text: lower-cased, diacritic-folded name + metadata keys/values (substring search).
    // At most one live grant (pending/granted) per project; older grants stay as history.
    sql: `
CREATE TABLE projects (
  project_id                TEXT PRIMARY KEY,
  name                      TEXT NOT NULL,
  workspace_path            TEXT NOT NULL,
  metadata_json             TEXT NOT NULL,
  lifecycle                 TEXT NOT NULL CHECK (lifecycle IN ('draft', 'active', 'archived')),
  accessibility             TEXT NOT NULL CHECK (accessibility IN
                              ('available', 'invalid', 'inaccessible', 'outside_granted_scope', 'unknown')),
  accessibility_checked_at  TEXT NOT NULL,
  accessibility_evidence_json TEXT NOT NULL,
  search_text               TEXT NOT NULL,
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL,
  archived_at               TEXT NULL
);
CREATE INDEX idx_projects_name ON projects (name COLLATE NOCASE);
CREATE INDEX idx_projects_lifecycle_updated ON projects (lifecycle, updated_at DESC);

CREATE TABLE workspace_grants (
  grant_id                  TEXT PRIMARY KEY,
  project_id                TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  canonical_workspace_root  TEXT NOT NULL,
  scope                     TEXT NOT NULL CHECK (scope IN ('project_workspace')),
  lifecycle                 TEXT NOT NULL CHECK (lifecycle IN ('pending', 'granted', 'denied', 'revoked', 'expired')),
  granted_at                TEXT NULL,
  checked_at                TEXT NOT NULL,
  evidence_json             TEXT NOT NULL,
  created_at                TEXT NOT NULL
);
CREATE INDEX idx_workspace_grants_project ON workspace_grants (project_id, created_at);
CREATE UNIQUE INDEX idx_workspace_grants_live ON workspace_grants (project_id)
  WHERE lifecycle IN ('pending', 'granted');
`,
  },
  {
    version: 4,
    name: "agents_and_snapshots",
    // name_key = NFC + lower-cased name; unique among agents that are not deleted. Agents are
    // never physically deleted (logical delete keeps snapshots). agent_snapshots is immutable.
    // default_project_id has no foreign key: the application checks it exists and is not archived.
    sql: `
CREATE TABLE agents (
  agent_id           TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  name_key           TEXT NOT NULL,
  role_description   TEXT NOT NULL,
  instructions       TEXT NOT NULL,
  runtime_id         TEXT NOT NULL,
  model              TEXT NULL,
  default_project_id TEXT NULL,
  limits_json        TEXT NULL,
  lifecycle          TEXT NOT NULL CHECK (lifecycle IN ('draft', 'active', 'disabled', 'deleted')),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_agents_name_key_live ON agents (name_key) WHERE lifecycle <> 'deleted';
CREATE INDEX idx_agents_lifecycle ON agents (lifecycle);

CREATE TRIGGER agents_no_delete BEFORE DELETE ON agents
BEGIN
  SELECT RAISE(ABORT, 'agents are logically deleted: DELETE rejected');
END;

CREATE TABLE agent_snapshots (
  snapshot_id          TEXT PRIMARY KEY,
  agent_id             TEXT NOT NULL REFERENCES agents (agent_id),
  created_at           TEXT NOT NULL,
  lifecycle            TEXT NOT NULL CHECK (lifecycle IN ('created', 'immutable')),
  name                 TEXT NOT NULL,
  role_description     TEXT NOT NULL,
  instructions         TEXT NOT NULL,
  runtime_id           TEXT NOT NULL,
  model                TEXT NULL,
  default_project_id   TEXT NULL,
  limits_json          TEXT NULL,
  runtime_evidence_json TEXT NOT NULL
);
CREATE INDEX idx_agent_snapshots_agent ON agent_snapshots (agent_id, created_at);

CREATE TRIGGER agent_snapshots_no_update BEFORE UPDATE ON agent_snapshots
BEGIN
  SELECT RAISE(ABORT, 'agent_snapshots is immutable: UPDATE rejected');
END;
CREATE TRIGGER agent_snapshots_no_delete BEFORE DELETE ON agent_snapshots
BEGIN
  SELECT RAISE(ABORT, 'agent_snapshots is immutable: DELETE rejected');
END;
`,
  },
  {
    version: 5,
    name: "tasks_dependencies_acceptance",
    // Task lifecycle follows contracts.md. Dependency lifecycle is NOT stored: it is evaluated from
    // the predecessor's committed state on read. task_roles: one owner per task (partial unique
    // index), contributors/reviewers unique per role. task_status_history is append-only (TK-007).
    // Same-project dependencies are enforced by the application; project_id is copied onto each
    // edge so the whole project graph is one indexed read.
    sql: `
CREATE TABLE tasks (
  task_id          TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  title            TEXT NOT NULL,
  description      TEXT NULL,
  priority         TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high')),
  lifecycle        TEXT NOT NULL CHECK (lifecycle IN
                     ('pending', 'blocked', 'running', 'waiting', 'failed', 'completed', 'cancelled')),
  search_text      TEXT NOT NULL,
  session_ids_json TEXT NOT NULL DEFAULT '[]',
  run_ids_json     TEXT NOT NULL DEFAULT '[]',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_tasks_project ON tasks (project_id, created_at, task_id);
CREATE INDEX idx_tasks_project_lifecycle ON tasks (project_id, lifecycle);

CREATE TRIGGER tasks_no_delete BEFORE DELETE ON tasks
BEGIN
  SELECT RAISE(ABORT, 'tasks are never physically deleted: DELETE rejected');
END;

CREATE TABLE task_roles (
  task_id   TEXT NOT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  role      TEXT NOT NULL CHECK (role IN ('owner', 'contributor', 'reviewer')),
  agent_id  TEXT NOT NULL REFERENCES agents (agent_id),
  position  INTEGER NOT NULL,
  PRIMARY KEY (task_id, role, agent_id)
);
CREATE UNIQUE INDEX idx_task_roles_one_owner ON task_roles (task_id) WHERE role = 'owner';
CREATE INDEX idx_task_roles_agent ON task_roles (agent_id);

CREATE TABLE task_dependencies (
  dependency_id       TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  predecessor_task_id TEXT NOT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  successor_task_id   TEXT NOT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  created_at          TEXT NOT NULL,
  CHECK (predecessor_task_id <> successor_task_id),
  UNIQUE (predecessor_task_id, successor_task_id)
);
CREATE INDEX idx_task_dependencies_project ON task_dependencies (project_id);
CREATE INDEX idx_task_dependencies_successor ON task_dependencies (successor_task_id);

CREATE TRIGGER task_dependencies_no_update BEFORE UPDATE ON task_dependencies
BEGIN
  SELECT RAISE(ABORT, 'task_dependencies is append-only: UPDATE rejected');
END;
CREATE TRIGGER task_dependencies_no_delete BEFORE DELETE ON task_dependencies
BEGIN
  SELECT RAISE(ABORT, 'task_dependencies is append-only: DELETE rejected');
END;

CREATE TABLE acceptance_criteria (
  criterion_id  TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  position      INTEGER NOT NULL,
  description   TEXT NOT NULL,
  required      INTEGER NOT NULL CHECK (required IN (0, 1)),
  lifecycle     TEXT NOT NULL CHECK (lifecycle IN ('pending', 'verified', 'failed', 'unavailable')),
  evidence_json TEXT NOT NULL,
  verified_at   TEXT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_acceptance_criteria_task ON acceptance_criteria (task_id, position);

CREATE TABLE task_status_history (
  history_id        TEXT PRIMARY KEY,
  task_id           TEXT NOT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  from_lifecycle    TEXT NULL,
  to_lifecycle      TEXT NOT NULL,
  occurred_at       TEXT NOT NULL,
  source            TEXT NOT NULL CHECK (source IN ('user', 'dependency', 'execution', 'recovery')),
  event_id          TEXT NOT NULL,
  reason            TEXT NULL,
  agent_id          TEXT NULL,
  run_id            TEXT NULL,
  session_id        TEXT NULL,
  related_task_id   TEXT NULL,
  correlation_id    TEXT NOT NULL
);
CREATE INDEX idx_task_status_history_task ON task_status_history (task_id, occurred_at);

CREATE TRIGGER task_status_history_no_update BEFORE UPDATE ON task_status_history
BEGIN
  SELECT RAISE(ABORT, 'task_status_history is append-only: UPDATE rejected');
END;
CREATE TRIGGER task_status_history_no_delete BEFORE DELETE ON task_status_history
BEGIN
  SELECT RAISE(ABORT, 'task_status_history is append-only: DELETE rejected');
END;
`,
  },
  {
    version: 6,
    name: "runtimes_checks_capability_evidence",
    // runtimes: one row per (kind, path_key); executable_path NULL = "searched, not found" placeholder
    // (at most one per kind) that a later discovery or registration fills in place.
    // probe_state = 'authenticated' (last probe: executable runs and login valid; ready/unready then follow
    // the capability evidence) or the terminal lifecycle that probe produced; NULL = never probed.
    // runtime_checks and capability_evidence are append-only (RM-007, RM-003/004): newer rows supersede, never edit.
    sql: `
CREATE TABLE runtimes (
  runtime_id           TEXT PRIMARY KEY,
  kind                 TEXT NOT NULL CHECK (kind IN ('claude-code', 'gemini-cli', 'antigravity-cli')),
  name                 TEXT NOT NULL,
  executable_path      TEXT NULL,
  path_key             TEXT NULL,
  installed_version    TEXT NULL,
  lifecycle            TEXT NOT NULL CHECK (lifecycle IN
                         ('unregistered', 'registered', 'discovered', 'ready', 'unready', 'not_installed',
                          'authentication_required', 'unknown', 'error', 'disabled')),
  source               TEXT NOT NULL CHECK (source IN ('discovered', 'manual')),
  authentication_state TEXT NOT NULL DEFAULT 'unknown' CHECK (authentication_state IN
                         ('valid', 'required', 'expired', 'unknown')),
  probe_state          TEXT NULL,
  reason_code          TEXT NULL,
  reason_message       TEXT NULL,
  reason_next_action   TEXT NULL,
  evidence_json        TEXT NOT NULL,
  checked_at           TEXT NOT NULL,
  created_at           TEXT NOT NULL,
  CHECK ((executable_path IS NULL) = (path_key IS NULL))
);
CREATE UNIQUE INDEX idx_runtimes_kind_path ON runtimes (kind, path_key) WHERE path_key IS NOT NULL;
CREATE UNIQUE INDEX idx_runtimes_kind_placeholder ON runtimes (kind) WHERE path_key IS NULL;

CREATE TRIGGER runtimes_no_delete BEFORE DELETE ON runtimes
BEGIN
  SELECT RAISE(ABORT, 'runtimes are never physically deleted: DELETE rejected');
END;

CREATE TABLE runtime_checks (
  check_id             TEXT PRIMARY KEY,
  runtime_id           TEXT NOT NULL REFERENCES runtimes (runtime_id) ON DELETE RESTRICT,
  check_type           TEXT NOT NULL CHECK (check_type IN ('discover', 'register', 'probe', 'capability', 'restart')),
  from_lifecycle       TEXT NULL,
  to_lifecycle         TEXT NOT NULL,
  reason_code          TEXT NULL,
  reason_message       TEXT NULL,
  installed_version    TEXT NULL,
  authentication_state TEXT NULL,
  event_id             TEXT NOT NULL,
  correlation_id       TEXT NOT NULL,
  checked_at           TEXT NOT NULL
);
CREATE INDEX idx_runtime_checks_runtime ON runtime_checks (runtime_id, checked_at);

CREATE TRIGGER runtime_checks_no_update BEFORE UPDATE ON runtime_checks
BEGIN
  SELECT RAISE(ABORT, 'runtime_checks is append-only: UPDATE rejected');
END;
CREATE TRIGGER runtime_checks_no_delete BEFORE DELETE ON runtime_checks
BEGIN
  SELECT RAISE(ABORT, 'runtime_checks is append-only: DELETE rejected');
END;

CREATE TABLE capability_evidence (
  evidence_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  runtime_id     TEXT NOT NULL REFERENCES runtimes (runtime_id) ON DELETE RESTRICT,
  capability     TEXT NOT NULL CHECK (capability IN ('start', 'output', 'stop')),
  state          TEXT NOT NULL CHECK (state IN ('supported', 'unsupported', 'unknown')),
  evidence_json  TEXT NOT NULL,
  note           TEXT NULL,
  observed_at    TEXT NOT NULL,
  event_id       TEXT NOT NULL,
  correlation_id TEXT NOT NULL
);
CREATE INDEX idx_capability_evidence_latest ON capability_evidence (runtime_id, capability, observed_at, evidence_id);

CREATE TRIGGER capability_evidence_no_update BEFORE UPDATE ON capability_evidence
BEGIN
  SELECT RAISE(ABORT, 'capability_evidence is append-only: UPDATE rejected');
END;
CREATE TRIGGER capability_evidence_no_delete BEFORE DELETE ON capability_evidence
BEGIN
  SELECT RAISE(ABORT, 'capability_evidence is append-only: DELETE rejected');
END;
`,
  },
  {
    version: 7,
    name: "sessions_output_state_history",
    // sessions: one mutable row per session (never physically deleted). native_pid/pid_started_at and
    // native_handle_id are server-internal (restart recovery, MOD-16): no API or event ever carries them.
    // output_cursor = sequence of the newest stored output line; output_bytes/output_truncated implement
    // the per-session output budget. seq orders listings (stable cursor).
    // session_output and session_state_history are append-only (SS-003/SS-004): rows are never edited.
    // session_output.event_id + UNIQUE(session_id, event_id) is the persisted dedupe key of runtime events.
    // session_state_history rows with from_lifecycle = to_lifecycle record an outcome that did not change the
    // lifecycle (an unverified stop, for example); detail_json holds server-internal facts (pid, pid start).
    sql: `
CREATE TABLE sessions (
  seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id          TEXT NOT NULL UNIQUE,
  runtime_id          TEXT NOT NULL REFERENCES runtimes (runtime_id) ON DELETE RESTRICT,
  agent_id            TEXT NULL REFERENCES agents (agent_id) ON DELETE RESTRICT,
  agent_snapshot_id   TEXT NULL REFERENCES agent_snapshots (snapshot_id) ON DELETE RESTRICT,
  project_id          TEXT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  task_id             TEXT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  run_id              TEXT NULL,
  name                TEXT NULL,
  lifecycle           TEXT NOT NULL CHECK (lifecycle IN
                        ('creating', 'running', 'waiting', 'stopped', 'failed', 'cancelled', 'archived')),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  last_activity_at    TEXT NULL,
  failure_code        TEXT NULL,
  native_handle_id    TEXT NULL,
  native_pid          INTEGER NULL,
  pid_started_at      TEXT NULL,
  output_cursor       INTEGER NOT NULL DEFAULT 0,
  output_bytes        INTEGER NOT NULL DEFAULT 0,
  output_truncated    INTEGER NOT NULL DEFAULT 0 CHECK (output_truncated IN (0, 1))
);
CREATE INDEX idx_sessions_project ON sessions (project_id, seq);
CREATE INDEX idx_sessions_task ON sessions (task_id, seq);
CREATE INDEX idx_sessions_lifecycle ON sessions (lifecycle, seq);

CREATE TRIGGER sessions_no_delete BEFORE DELETE ON sessions
BEGIN
  SELECT RAISE(ABORT, 'sessions are never physically deleted: DELETE rejected');
END;

CREATE TABLE session_output (
  session_id   TEXT NOT NULL REFERENCES sessions (session_id) ON DELETE RESTRICT,
  sequence     INTEGER NOT NULL CHECK (sequence > 0),
  event_id     TEXT NOT NULL,
  output_type  TEXT NOT NULL CHECK (output_type IN ('stdout', 'stderr', 'state', 'error')),
  text         TEXT NOT NULL,
  occurred_at  TEXT NOT NULL,
  truncated    INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  PRIMARY KEY (session_id, sequence),
  UNIQUE (session_id, event_id)
);

CREATE TRIGGER session_output_no_update BEFORE UPDATE ON session_output
BEGIN
  SELECT RAISE(ABORT, 'session_output is append-only: UPDATE rejected');
END;
CREATE TRIGGER session_output_no_delete BEFORE DELETE ON session_output
BEGIN
  SELECT RAISE(ABORT, 'session_output is append-only: DELETE rejected');
END;

CREATE TABLE session_state_history (
  history_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id     TEXT NOT NULL REFERENCES sessions (session_id) ON DELETE RESTRICT,
  from_lifecycle TEXT NULL,
  to_lifecycle   TEXT NOT NULL,
  reason_code    TEXT NULL,
  evidence_json  TEXT NOT NULL,
  detail_json    TEXT NULL,
  correlation_id TEXT NOT NULL,
  at             TEXT NOT NULL
);
CREATE INDEX idx_session_state_history_session ON session_state_history (session_id, history_id);

CREATE TRIGGER session_state_history_no_update BEFORE UPDATE ON session_state_history
BEGIN
  SELECT RAISE(ABORT, 'session_state_history is append-only: UPDATE rejected');
END;
CREATE TRIGGER session_state_history_no_delete BEFORE DELETE ON session_state_history
BEGIN
  SELECT RAISE(ABORT, 'session_state_history is append-only: DELETE rejected');
END;
`,
  },
  {
    version: 8,
    name: "approvals_decisions_consumptions_audit",
    // approvals is the immutable request and its exact binding (binding_hash); the lifecycle is DERIVED, never
    // stored: no decision row = pending; the row in approval_decisions (at most one per approval: PRIMARY KEY)
    // gives approved/denied/expired/cancelled. A second decision, a decision that contradicts the clock
    // (approving at/after expires_at, expiring before it) and consuming an approval that is not approved and
    // inside its usable window are refused by triggers, not only by the application. approval_consumptions
    // records the single use of an approved approval. approval_audit is the append-only audit trail (FR-046).
    // All four tables reject UPDATE, DELETE and (recursive_triggers) INSERT OR REPLACE.
    // At most one pending approval per binding_hash. Timestamps are UTC ISO-8601 of one format, so text
    // comparison is time comparison.
    sql: `
CREATE TABLE approvals (
  seq                    INTEGER PRIMARY KEY AUTOINCREMENT,
  approval_id            TEXT NOT NULL UNIQUE,
  project_id             TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  agent_id               TEXT NULL REFERENCES agents (agent_id) ON DELETE RESTRICT,
  run_id                 TEXT NULL,
  session_id             TEXT NULL REFERENCES sessions (session_id) ON DELETE RESTRICT,
  action                 TEXT NOT NULL CHECK (action IN ('read', 'write', 'create', 'destructive', 'outside_workspace')),
  cause                  TEXT NOT NULL CHECK (cause IN ('outside_scope', 'destructive_action')),
  target                 TEXT NOT NULL,
  scope                  TEXT NOT NULL,
  binding_hash           TEXT NOT NULL CHECK (length(binding_hash) = 64),
  reason                 TEXT NOT NULL,
  consequences_json      TEXT NOT NULL,
  supersedes_approval_id TEXT NULL REFERENCES approvals (approval_id) ON DELETE RESTRICT,
  requested_by           TEXT NOT NULL,
  correlation_id         TEXT NOT NULL,
  created_at             TEXT NOT NULL,
  expires_at             TEXT NOT NULL CHECK (expires_at > created_at)
);
CREATE INDEX idx_approvals_binding ON approvals (binding_hash, seq);
CREATE INDEX idx_approvals_project ON approvals (project_id, seq);
CREATE INDEX idx_approvals_run ON approvals (run_id, seq);

CREATE TRIGGER approvals_no_update BEFORE UPDATE ON approvals
BEGIN
  SELECT RAISE(ABORT, 'approvals is immutable: UPDATE rejected');
END;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals
BEGIN
  SELECT RAISE(ABORT, 'approvals is immutable: DELETE rejected');
END;
CREATE TRIGGER approvals_one_pending_per_binding BEFORE INSERT ON approvals
WHEN EXISTS (
  SELECT 1 FROM approvals a
  WHERE a.binding_hash = NEW.binding_hash
    AND NOT EXISTS (SELECT 1 FROM approval_decisions d WHERE d.approval_id = a.approval_id)
)
BEGIN
  SELECT RAISE(ABORT, 'a pending approval already exists for this binding');
END;

CREATE TABLE approval_decisions (
  approval_id    TEXT PRIMARY KEY REFERENCES approvals (approval_id) ON DELETE RESTRICT,
  outcome        TEXT NOT NULL CHECK (outcome IN ('approved', 'denied', 'expired', 'cancelled')),
  actor          TEXT NOT NULL,
  reason_code    TEXT NULL,
  comment        TEXT NULL,
  usable_until   TEXT NULL,
  correlation_id TEXT NOT NULL,
  decided_at     TEXT NOT NULL,
  CHECK (outcome NOT IN ('approved', 'denied') OR actor = 'user'),
  CHECK ((outcome = 'approved') = (usable_until IS NOT NULL)),
  CHECK (usable_until IS NULL OR usable_until > decided_at)
);

CREATE TRIGGER approval_decisions_no_update BEFORE UPDATE ON approval_decisions
BEGIN
  SELECT RAISE(ABORT, 'approval_decisions is append-only: UPDATE rejected');
END;
CREATE TRIGGER approval_decisions_no_delete BEFORE DELETE ON approval_decisions
BEGIN
  SELECT RAISE(ABORT, 'approval_decisions is append-only: DELETE rejected');
END;
CREATE TRIGGER approval_decisions_approve_before_expiry BEFORE INSERT ON approval_decisions
WHEN NEW.outcome = 'approved'
  AND NEW.decided_at >= (SELECT expires_at FROM approvals WHERE approval_id = NEW.approval_id)
BEGIN
  SELECT RAISE(ABORT, 'an expired approval request cannot be approved');
END;
CREATE TRIGGER approval_decisions_expire_only_when_due BEFORE INSERT ON approval_decisions
WHEN NEW.outcome = 'expired'
  AND NEW.decided_at < (SELECT expires_at FROM approvals WHERE approval_id = NEW.approval_id)
BEGIN
  SELECT RAISE(ABORT, 'an approval request cannot expire before its expiry time');
END;

CREATE TABLE approval_consumptions (
  approval_id    TEXT PRIMARY KEY REFERENCES approvals (approval_id) ON DELETE RESTRICT,
  consumed_at    TEXT NOT NULL,
  correlation_id TEXT NOT NULL
);

CREATE TRIGGER approval_consumptions_no_update BEFORE UPDATE ON approval_consumptions
BEGIN
  SELECT RAISE(ABORT, 'approval_consumptions is append-only: UPDATE rejected');
END;
CREATE TRIGGER approval_consumptions_no_delete BEFORE DELETE ON approval_consumptions
BEGIN
  SELECT RAISE(ABORT, 'approval_consumptions is append-only: DELETE rejected');
END;
CREATE TRIGGER approval_consumptions_only_usable BEFORE INSERT ON approval_consumptions
WHEN NOT EXISTS (
  SELECT 1 FROM approval_decisions d
  WHERE d.approval_id = NEW.approval_id AND d.outcome = 'approved' AND d.usable_until > NEW.consumed_at
)
BEGIN
  SELECT RAISE(ABORT, 'only an approved approval inside its usable window can be consumed');
END;

CREATE TABLE approval_audit (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id        TEXT NOT NULL UNIQUE,
  actor           TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('approval', 'denial', 'permission_change', 'impactful_action')),
  kind            TEXT NOT NULL CHECK (kind IN
                    ('approval_requested', 'approval_approved', 'approval_denied', 'approval_expired',
                     'approval_cancelled', 'approval_consumed', 'permission_granted', 'permission_denied',
                     'permission_unknown', 'run_policy_blocked')),
  approval_id     TEXT NULL REFERENCES approvals (approval_id) ON DELETE RESTRICT,
  project_id      TEXT NULL,
  action          TEXT NULL,
  target          TEXT NULL,
  scope           TEXT NULL,
  reason_code     TEXT NULL,
  run_id          TEXT NULL,
  session_id      TEXT NULL,
  outcome         TEXT NOT NULL CHECK (outcome = 'recorded'),
  evidence_json   TEXT NOT NULL,
  correlation_id  TEXT NOT NULL,
  occurred_at     TEXT NOT NULL
);
CREATE INDEX idx_approval_audit_approval ON approval_audit (approval_id, seq);
CREATE INDEX idx_approval_audit_project ON approval_audit (project_id, seq);

CREATE TRIGGER approval_audit_no_update BEFORE UPDATE ON approval_audit
BEGIN
  SELECT RAISE(ABORT, 'approval_audit is append-only: UPDATE rejected');
END;
CREATE TRIGGER approval_audit_no_delete BEFORE DELETE ON approval_audit
BEGIN
  SELECT RAISE(ABORT, 'approval_audit is append-only: DELETE rejected');
END;
`,
  },
  {
    version: 9,
    name: "approval_grant_binding_revocation_grant_audit",
    // Review C2. (1) approvals.grant_id: an approval is bound to the live grant it was requested under, so a
    // grant revoked and re-issued for the same root (A -> B -> A) never revives an older approval. Rows written
    // before this migration have NULL and are therefore never usable (fail-closed): the user is asked again.
    // (2) approval_revocations: the user can withdraw an approved, not yet consumed approval; the lifecycle
    // is derived (approved + revocation = cancelled), the decision row stays untouched. (3) approval_audit is
    // rebuilt (a CHECK cannot be altered) to accept the grant_* kinds of FR-046 and to carry grant_id and a
    // small detail_json and agent_id; rows and seq numbers are copied as they are. The old triggers go with the old table
    // and are recreated on the new one.
    sql: `
ALTER TABLE approvals ADD COLUMN grant_id TEXT NULL;

CREATE TABLE approval_revocations (
  approval_id    TEXT PRIMARY KEY REFERENCES approvals (approval_id) ON DELETE RESTRICT,
  actor          TEXT NOT NULL CHECK (actor = 'user'),
  correlation_id TEXT NOT NULL,
  revoked_at     TEXT NOT NULL
);

CREATE TRIGGER approval_revocations_no_update BEFORE UPDATE ON approval_revocations
BEGIN
  SELECT RAISE(ABORT, 'approval_revocations is append-only: UPDATE rejected');
END;
CREATE TRIGGER approval_revocations_no_delete BEFORE DELETE ON approval_revocations
BEGIN
  SELECT RAISE(ABORT, 'approval_revocations is append-only: DELETE rejected');
END;
CREATE TRIGGER approval_revocations_only_unconsumed_approved BEFORE INSERT ON approval_revocations
WHEN NOT EXISTS (
  SELECT 1 FROM approval_decisions d WHERE d.approval_id = NEW.approval_id AND d.outcome = 'approved'
)
OR EXISTS (SELECT 1 FROM approval_consumptions c WHERE c.approval_id = NEW.approval_id)
BEGIN
  SELECT RAISE(ABORT, 'only an approved, unconsumed approval can be revoked');
END;
CREATE TRIGGER approval_consumptions_not_revoked BEFORE INSERT ON approval_consumptions
WHEN EXISTS (SELECT 1 FROM approval_revocations r WHERE r.approval_id = NEW.approval_id)
BEGIN
  SELECT RAISE(ABORT, 'a revoked approval cannot be consumed');
END;

CREATE TABLE approval_audit_v9 (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id        TEXT NOT NULL UNIQUE,
  actor           TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('approval', 'denial', 'permission_change', 'impactful_action')),
  kind            TEXT NOT NULL CHECK (kind IN
                    ('approval_requested', 'approval_approved', 'approval_denied', 'approval_expired',
                     'approval_cancelled', 'approval_consumed', 'permission_granted', 'permission_denied',
                     'permission_unknown', 'run_policy_blocked', 'grant_created', 'grant_promoted',
                     'grant_revoked')),
  approval_id     TEXT NULL REFERENCES approvals (approval_id) ON DELETE RESTRICT,
  project_id      TEXT NULL,
  action          TEXT NULL,
  target          TEXT NULL,
  scope           TEXT NULL,
  reason_code     TEXT NULL,
  run_id          TEXT NULL,
  session_id      TEXT NULL,
  outcome         TEXT NOT NULL CHECK (outcome = 'recorded'),
  evidence_json   TEXT NOT NULL,
  correlation_id  TEXT NOT NULL,
  occurred_at     TEXT NOT NULL,
  grant_id        TEXT NULL,
  detail_json     TEXT NULL,
  agent_id        TEXT NULL
);
INSERT INTO approval_audit_v9
  (seq, audit_id, actor, category, kind, approval_id, project_id, action, target, scope, reason_code, run_id,
   session_id, outcome, evidence_json, correlation_id, occurred_at)
SELECT seq, audit_id, actor, category, kind, approval_id, project_id, action, target, scope, reason_code, run_id,
   session_id, outcome, evidence_json, correlation_id, occurred_at
FROM approval_audit;
DROP TABLE approval_audit;
ALTER TABLE approval_audit_v9 RENAME TO approval_audit;
CREATE INDEX idx_approval_audit_approval ON approval_audit (approval_id, seq);
CREATE INDEX idx_approval_audit_project ON approval_audit (project_id, seq);
CREATE INDEX idx_approval_audit_category ON approval_audit (category, seq);

CREATE TRIGGER approval_audit_no_update BEFORE UPDATE ON approval_audit
BEGIN
  SELECT RAISE(ABORT, 'approval_audit is append-only: UPDATE rejected');
END;
CREATE TRIGGER approval_audit_no_delete BEFORE DELETE ON approval_audit
BEGIN
  SELECT RAISE(ABORT, 'approval_audit is append-only: DELETE rejected');
END;
`,
  },
  {
    version: 10,
    name: "runtime_executable_identity_pin",
    // Review C3 (H2). executable_identity = `dev:ino:size:mtimeNs` of the file the runtime path resolved to when it was
    // last registered, discovered or probed. It is compared again right before every spawn (probe, verification,
    // session start); a different value refuses the run until the runtime is probed again. Rows written before this
    // migration have NULL and therefore never start a session or a verification (fail-closed): the user probes again.
    // This is an identity check of the file, not a statement about its content.
    sql: `
ALTER TABLE runtimes ADD COLUMN executable_identity TEXT NULL;
`,
  },
  {
    version: 11,
    name: "collaboration_messages_handoffs_transport_evidence",
    // MOD-06. messages and handoffs are immutable: neither stores a transport state or a handoff state. The transport
    // state is DERIVED from message_transport_events (append-only evidence), the handoff state from the message state
    // plus message_attempts and supersedes_handoff_id, so no flag can be overwritten or drift from the evidence (CE-004,
    // CE-006). message_attempts: attempt 1 is the original send, attempt n > 1 is a retry LINKED to n - 1 (retry_of_attempt),
    // never a second message. message_transport_events: UNIQUE (message_id, evidence_id) is the persisted dedupe key of
    // transport events; `stored` (the owner outbox row) and `timed_out` (no answer arrived) both read as state `unknown`,
    // `queued` is written only when the dispatcher really handed the attempt to a transport. CHECKs and triggers keep
    // the two rules that matter most inside the database as well: a message that came from the browser has the one
    // local user as sender (sender spoofing), and nothing here can be updated or deleted. run_id has no foreign key
    // (MOD-07 does not exist yet) and is only ever written after a RunLookupPort verified it.
    sql: `
CREATE TABLE messages (
  seq                INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id         TEXT NOT NULL UNIQUE,
  kind               TEXT NOT NULL CHECK (kind IN ('request', 'question', 'response', 'report', 'handoff', 'error')),
  origin             TEXT NOT NULL CHECK (origin IN ('browser', 'agent')),
  sender_id          TEXT NOT NULL,
  sender_kind        TEXT NOT NULL CHECK (sender_kind IN ('user', 'agent')),
  sender_role        TEXT NULL CHECK (sender_role IN ('owner', 'contributor', 'reviewer')),
  recipient_id       TEXT NOT NULL,
  recipient_kind     TEXT NOT NULL CHECK (recipient_kind IN ('user', 'agent')),
  recipient_role     TEXT NULL CHECK (recipient_role IN ('owner', 'contributor', 'reviewer')),
  content            TEXT NOT NULL,
  correlation_id     TEXT NOT NULL,
  task_id            TEXT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  run_id             TEXT NULL,
  session_id         TEXT NULL REFERENCES sessions (session_id) ON DELETE RESTRICT,
  related_message_id TEXT NULL REFERENCES messages (message_id) ON DELETE RESTRICT,
  idempotency_key    TEXT NULL,
  request_hash       TEXT NOT NULL CHECK (length(request_hash) = 64),
  created_event_id   TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  CHECK ((sender_kind = 'user') = (sender_id = '00000000-0000-4000-8000-000000000001')),
  CHECK ((recipient_kind = 'user') = (recipient_id = '00000000-0000-4000-8000-000000000001')),
  CHECK (origin <> 'browser' OR sender_kind = 'user'),
  CHECK (sender_id <> recipient_id)
);
CREATE UNIQUE INDEX idx_messages_idempotency ON messages (sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_messages_task ON messages (task_id, seq);
CREATE INDEX idx_messages_run ON messages (run_id, seq);
CREATE INDEX idx_messages_session ON messages (session_id, seq);
CREATE INDEX idx_messages_correlation ON messages (correlation_id, seq);
CREATE INDEX idx_messages_related ON messages (related_message_id, seq);
CREATE INDEX idx_messages_recipient ON messages (recipient_id, seq);

CREATE TRIGGER messages_no_update BEFORE UPDATE ON messages
BEGIN
  SELECT RAISE(ABORT, 'messages is immutable: UPDATE rejected');
END;
CREATE TRIGGER messages_no_delete BEFORE DELETE ON messages
BEGIN
  SELECT RAISE(ABORT, 'messages is immutable: DELETE rejected');
END;

CREATE TABLE handoffs (
  seq                    INTEGER PRIMARY KEY AUTOINCREMENT,
  handoff_id             TEXT NOT NULL UNIQUE,
  message_id             TEXT NOT NULL UNIQUE REFERENCES messages (message_id) ON DELETE RESTRICT,
  summary                TEXT NULL,
  artifact_refs_json     TEXT NOT NULL,
  decisions_json         TEXT NOT NULL,
  open_issues_json       TEXT NOT NULL,
  next_action            TEXT NULL,
  missing_fields_json    TEXT NOT NULL,
  supersedes_handoff_id  TEXT NULL REFERENCES handoffs (handoff_id) ON DELETE RESTRICT,
  created_at             TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_handoffs_supersedes ON handoffs (supersedes_handoff_id) WHERE supersedes_handoff_id IS NOT NULL;

CREATE TRIGGER handoffs_no_update BEFORE UPDATE ON handoffs
BEGIN
  SELECT RAISE(ABORT, 'handoffs is immutable: UPDATE rejected');
END;
CREATE TRIGGER handoffs_no_delete BEFORE DELETE ON handoffs
BEGIN
  SELECT RAISE(ABORT, 'handoffs is immutable: DELETE rejected');
END;
CREATE TRIGGER handoffs_only_for_handoff_messages BEFORE INSERT ON handoffs
WHEN (SELECT kind FROM messages WHERE message_id = NEW.message_id) IS NOT 'handoff'
BEGIN
  SELECT RAISE(ABORT, 'a handoff must belong to a message of kind handoff');
END;

CREATE TABLE message_attempts (
  message_id       TEXT NOT NULL REFERENCES messages (message_id) ON DELETE RESTRICT,
  attempt          INTEGER NOT NULL CHECK (attempt >= 1),
  retry_of_attempt INTEGER NULL,
  requested_by     TEXT NOT NULL,
  correlation_id   TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  PRIMARY KEY (message_id, attempt),
  CHECK ((attempt = 1 AND retry_of_attempt IS NULL) OR (attempt > 1 AND retry_of_attempt IS NOT NULL AND retry_of_attempt = attempt - 1)),
  FOREIGN KEY (message_id, retry_of_attempt) REFERENCES message_attempts (message_id, attempt) ON DELETE RESTRICT
);

CREATE TRIGGER message_attempts_no_update BEFORE UPDATE ON message_attempts
BEGIN
  SELECT RAISE(ABORT, 'message_attempts is append-only: UPDATE rejected');
END;
CREATE TRIGGER message_attempts_no_delete BEFORE DELETE ON message_attempts
BEGIN
  SELECT RAISE(ABORT, 'message_attempts is append-only: DELETE rejected');
END;

CREATE TABLE message_transport_events (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id       TEXT NOT NULL REFERENCES messages (message_id) ON DELETE RESTRICT,
  attempt          INTEGER NOT NULL,
  evidence_id      TEXT NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 200),
  outcome          TEXT NOT NULL CHECK (outcome IN ('stored', 'queued', 'sent', 'received', 'failed', 'timed_out')),
  source           TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 64),
  source_sequence  INTEGER NULL,
  reason_code      TEXT NULL,
  observed_at      TEXT NOT NULL,
  recorded_at      TEXT NOT NULL,
  journal_event_id TEXT NOT NULL,
  correlation_id   TEXT NOT NULL,
  UNIQUE (message_id, evidence_id),
  FOREIGN KEY (message_id, attempt) REFERENCES message_attempts (message_id, attempt) ON DELETE RESTRICT
);
CREATE INDEX idx_message_transport_events_message ON message_transport_events (message_id, attempt, seq);
CREATE INDEX idx_message_transport_events_open ON message_transport_events (outcome, recorded_at)
  WHERE outcome IN ('stored', 'queued');

CREATE TRIGGER message_transport_events_no_update BEFORE UPDATE ON message_transport_events
BEGIN
  SELECT RAISE(ABORT, 'message_transport_events is append-only: UPDATE rejected');
END;
CREATE TRIGGER message_transport_events_no_delete BEFORE DELETE ON message_transport_events
BEGIN
  SELECT RAISE(ABORT, 'message_transport_events is append-only: DELETE rejected');
END;
`,
  },
  {
    version: 12,
    name: "orchestration_workflows_runs_snapshots",
    // MOD-07 step 7a. Three objects with their own ids and lifecycles (WO-005): the definition (workflow_definitions +
    // append-only workflow_versions: an edit is a NEW version, WO-007), the snapshot (run_snapshots, immutable) and the
    // run (runs, immutable; its nodes in run_nodes). Nothing here has a mutable state column: the state of a run (and
    // of a node) is the `to_state` of the LAST row of its append-only history, and the database itself enforces the
    // chain: steps are consecutive, `from_state` equals the previous `to_state`, only the transitions of
    // docs/design/contracts.md exist (a terminal state has none), every transition has a source and at least one
    // evidence item, and `completed` needs verified evidence and, for a run, every required node completed with
    // verified evidence. Every CHECK is written so a NULL cannot make it pass (the columns are NOT NULL, or the test is
    // an IS [NOT] NULL). Cross-table rules (a task and a run belong to the same project, an agent snapshot belongs to
    // the node's agent, a run's project equals its workflow's, a run's goal/limits equal its snapshot's) are triggers.
    // A history row also needs a real journal event and well-formed evidence items; run_nodes are written before the
    // run's first state and never after; a node of an ended run can only be cancelled or failed; and a task is held by
    // at most one run that has not ended (active_run_tasks, maintained by triggers: it is the database's own answer to
    // "which runs are active" and the uniqueness the application also checks). node_attempts is declared but unused in
    // 7a (no row is written); its state storage belongs to 7b. No existing table or row is touched
    // (messages.run_id and approvals' run ids stay plain text; the application verifies them through the run ports).
    sql: `
CREATE TABLE workflow_definitions (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id TEXT NOT NULL UNIQUE,
  project_id  TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  created_at  TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z')
);
CREATE INDEX idx_workflow_definitions_project ON workflow_definitions (project_id, seq);

CREATE TABLE workflow_versions (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id    TEXT NOT NULL REFERENCES workflow_definitions (workflow_id) ON DELETE RESTRICT,
  version        INTEGER NOT NULL CHECK (version >= 1),
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description    TEXT NULL CHECK (description IS NULL OR length(description) <= 2000),
  goal           TEXT NOT NULL CHECK (length(goal) BETWEEN 1 AND 2000),
  content_json   TEXT NOT NULL CHECK (json_valid(content_json) AND json_type(content_json) = 'object'),
  content_hash   TEXT NOT NULL CHECK (length(content_hash) = 64),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  created_at     TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (workflow_id, version)
);

CREATE TABLE workflow_archivals (
  workflow_id    TEXT PRIMARY KEY REFERENCES workflow_definitions (workflow_id) ON DELETE RESTRICT,
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  archived_at    TEXT NOT NULL CHECK (archived_at GLOB '????-??-??T??:??:??*Z')
);

CREATE TRIGGER workflow_versions_next_version BEFORE INSERT ON workflow_versions
WHEN NEW.version <> COALESCE((SELECT MAX(version) FROM workflow_versions WHERE workflow_id = NEW.workflow_id), 0) + 1
BEGIN
  SELECT RAISE(ABORT, 'a workflow version must be the next version');
END;
CREATE TRIGGER workflow_versions_not_archived BEFORE INSERT ON workflow_versions
WHEN EXISTS (SELECT 1 FROM workflow_archivals WHERE workflow_id = NEW.workflow_id)
BEGIN
  SELECT RAISE(ABORT, 'an archived workflow gets no new version');
END;

CREATE TABLE run_snapshots (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id      TEXT NOT NULL UNIQUE,
  workflow_id      TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  project_id       TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  content_json     TEXT NOT NULL CHECK (json_valid(content_json) AND json_type(content_json) = 'object'),
  content_hash     TEXT NOT NULL CHECK (length(content_hash) = 64),
  plan_hash        TEXT NOT NULL CHECK (length(plan_hash) = 64),
  created_at       TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  FOREIGN KEY (workflow_id, workflow_version) REFERENCES workflow_versions (workflow_id, version) ON DELETE RESTRICT
);
CREATE TRIGGER run_snapshots_same_project BEFORE INSERT ON run_snapshots
WHEN (SELECT project_id FROM workflow_definitions WHERE workflow_id = NEW.workflow_id) IS NOT NEW.project_id
BEGIN
  SELECT RAISE(ABORT, 'a snapshot belongs to the project of its workflow');
END;

CREATE TABLE runs (
  seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id              TEXT NOT NULL UNIQUE,
  workflow_id         TEXT NOT NULL,
  workflow_version    INTEGER NOT NULL,
  project_id          TEXT NOT NULL REFERENCES projects (project_id) ON DELETE RESTRICT,
  snapshot_id         TEXT NOT NULL UNIQUE REFERENCES run_snapshots (snapshot_id) ON DELETE RESTRICT,
  goal                TEXT NOT NULL CHECK (length(goal) BETWEEN 1 AND 2000),
  concurrency_limit   INTEGER NOT NULL CHECK (concurrency_limit BETWEEN 1 AND 64),
  max_retries_per_node INTEGER NOT NULL CHECK (max_retries_per_node BETWEEN 0 AND 100),
  time_limit_ms       INTEGER NULL CHECK (time_limit_ms IS NULL OR time_limit_ms >= 1000),
  confirmed_at        TEXT NOT NULL CHECK (confirmed_at GLOB '????-??-??T??:??:??*Z'),
  plan_hash           TEXT NOT NULL CHECK (length(plan_hash) = 64),
  correlation_id      TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  created_at          TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  FOREIGN KEY (workflow_id, workflow_version) REFERENCES workflow_versions (workflow_id, version) ON DELETE RESTRICT
);
CREATE INDEX idx_runs_project ON runs (project_id, seq);
CREATE INDEX idx_runs_workflow ON runs (workflow_id, seq);
CREATE TRIGGER runs_same_project_and_snapshot BEFORE INSERT ON runs
WHEN (SELECT project_id FROM workflow_definitions WHERE workflow_id = NEW.workflow_id) IS NOT NEW.project_id
  OR NOT EXISTS (
    SELECT 1 FROM run_snapshots s
    WHERE s.snapshot_id = NEW.snapshot_id AND s.workflow_id = NEW.workflow_id AND s.workflow_version = NEW.workflow_version
      AND s.project_id = NEW.project_id AND s.plan_hash = NEW.plan_hash
  )
BEGIN
  SELECT RAISE(ABORT, 'a run belongs to the project, workflow version and plan of its snapshot');
END;

CREATE TRIGGER runs_match_snapshot BEFORE INSERT ON runs
WHEN EXISTS (
  SELECT 1 FROM run_snapshots s
  WHERE s.snapshot_id = NEW.snapshot_id AND (
    json_extract(s.content_json, '$.runGoal') IS NOT NEW.goal
    OR json_extract(s.content_json, '$.policy.concurrencyLimit') IS NOT NEW.concurrency_limit
    OR json_extract(s.content_json, '$.policy.retryPolicy.maxRetriesPerNode') IS NOT NEW.max_retries_per_node
    OR json_extract(s.content_json, '$.policy.timeLimitMs') IS NOT NEW.time_limit_ms
    OR json_extract(s.content_json, '$.confirmation.confirmedAt') IS NOT NEW.confirmed_at
    OR json_extract(s.content_json, '$.confirmation.planHash') IS NOT NEW.plan_hash
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a run states the goal, limits and confirmation of its snapshot, not its own');
END;

CREATE TABLE run_nodes (
  seq               INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id           TEXT NOT NULL UNIQUE,
  run_id            TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT,
  node_key          TEXT NOT NULL CHECK (length(node_key) BETWEEN 1 AND 64),
  position          INTEGER NOT NULL CHECK (position >= 0),
  title             TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  task_id           TEXT NOT NULL REFERENCES tasks (task_id) ON DELETE RESTRICT,
  agent_id          TEXT NOT NULL REFERENCES agents (agent_id) ON DELETE RESTRICT,
  agent_snapshot_id TEXT NOT NULL REFERENCES agent_snapshots (snapshot_id) ON DELETE RESTRICT,
  agent_role        TEXT NOT NULL CHECK (agent_role IN ('owner', 'contributor', 'reviewer')),
  required          INTEGER NOT NULL CHECK (required IN (0, 1)),
  UNIQUE (run_id, node_key),
  UNIQUE (run_id, position),
  UNIQUE (run_id, task_id)
);
CREATE TRIGGER run_nodes_consistent BEFORE INSERT ON run_nodes
WHEN (SELECT project_id FROM tasks WHERE task_id = NEW.task_id) IS NOT (SELECT project_id FROM runs WHERE run_id = NEW.run_id)
  OR (SELECT agent_id FROM agent_snapshots WHERE snapshot_id = NEW.agent_snapshot_id) IS NOT NEW.agent_id
BEGIN
  SELECT RAISE(ABORT, 'a run node uses a task of the run project and a snapshot of its own agent');
END;

CREATE TRIGGER run_nodes_frozen BEFORE INSERT ON run_nodes
WHEN EXISTS (SELECT 1 FROM run_state_history WHERE run_id = NEW.run_id)
BEGIN
  SELECT RAISE(ABORT, 'run nodes are written when the run is created, before its first state, and never after');
END;

CREATE TABLE active_run_tasks (
  task_id TEXT NOT NULL PRIMARY KEY REFERENCES tasks (task_id) ON DELETE RESTRICT,
  run_id  TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT
);
CREATE INDEX idx_active_run_tasks_run ON active_run_tasks (run_id);
CREATE TRIGGER active_run_tasks_claim AFTER INSERT ON run_nodes
BEGIN
  INSERT INTO active_run_tasks (task_id, run_id) VALUES (NEW.task_id, NEW.run_id);
END;
CREATE TRIGGER active_run_tasks_claim_valid BEFORE INSERT ON active_run_tasks
WHEN NOT EXISTS (SELECT 1 FROM run_nodes WHERE run_id = NEW.run_id AND task_id = NEW.task_id)
  OR EXISTS (SELECT 1 FROM run_state_history WHERE run_id = NEW.run_id AND to_state IN ('completed', 'failed', 'cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'a task is claimed only by a node of a run that has not ended');
END;
CREATE TRIGGER active_run_tasks_no_update BEFORE UPDATE ON active_run_tasks
BEGIN SELECT RAISE(ABORT, 'active_run_tasks cannot be updated'); END;
CREATE TRIGGER active_run_tasks_release_ended BEFORE DELETE ON active_run_tasks
WHEN NOT EXISTS (SELECT 1 FROM run_state_history WHERE run_id = OLD.run_id AND to_state IN ('completed', 'failed', 'cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'a task is released only when its run has ended');
END;

CREATE TABLE node_attempts (
  seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id          TEXT NOT NULL UNIQUE,
  node_id             TEXT NOT NULL REFERENCES run_nodes (node_id) ON DELETE RESTRICT,
  attempt_number      INTEGER NOT NULL CHECK (attempt_number >= 1),
  retry_of_attempt_id TEXT NULL REFERENCES node_attempts (attempt_id) ON DELETE RESTRICT,
  session_id          TEXT NULL REFERENCES sessions (session_id) ON DELETE RESTRICT,
  created_at          TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (node_id, attempt_number),
  CHECK ((attempt_number = 1) = (retry_of_attempt_id IS NULL))
);
CREATE TRIGGER node_attempts_retry_link BEFORE INSERT ON node_attempts
WHEN NEW.retry_of_attempt_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM node_attempts p
  WHERE p.attempt_id = NEW.retry_of_attempt_id AND p.node_id = NEW.node_id AND p.attempt_number = NEW.attempt_number - 1
)
BEGIN
  SELECT RAISE(ABORT, 'a retry links to the previous attempt of the same node');
END;

CREATE TABLE run_state_history (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id         TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT,
  step           INTEGER NOT NULL CHECK (step >= 1),
  from_state     TEXT NULL CHECK (from_state IS NULL OR from_state IN
                   ('queued', 'planning', 'running', 'waiting', 'awaiting_approval', 'blocked', 'paused', 'completed', 'failed', 'cancelled')),
  to_state       TEXT NOT NULL CHECK (to_state IN
                   ('queued', 'planning', 'running', 'waiting', 'awaiting_approval', 'blocked', 'paused', 'completed', 'failed', 'cancelled')),
  source         TEXT NOT NULL CHECK (source IN ('user', 'scheduler', 'approval', 'runtime', 'recovery')),
  evidence_json  TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array' AND json_array_length(evidence_json) >= 1),
  reason         TEXT NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  event_id       TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  occurred_at    TEXT NOT NULL CHECK (occurred_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (run_id, step),
  CHECK ((from_state IS NULL) = (step = 1)),
  CHECK (step <> 1 OR (to_state = 'queued' AND source = 'user')),
  CHECK (
    from_state IS NULL
    OR (from_state = 'queued' AND to_state IN ('planning', 'running', 'cancelled', 'failed'))
    OR (from_state = 'planning' AND to_state IN ('queued', 'running', 'awaiting_approval', 'blocked', 'cancelled', 'failed'))
    OR (from_state = 'running' AND to_state IN ('waiting', 'awaiting_approval', 'blocked', 'paused', 'completed', 'failed', 'cancelled'))
    OR (from_state IN ('waiting', 'paused', 'blocked', 'awaiting_approval') AND to_state IN ('running', 'cancelled', 'failed', 'completed'))
  )
);
CREATE INDEX idx_run_state_history_state ON run_state_history (to_state, run_id);

CREATE TRIGGER run_state_history_chain BEFORE INSERT ON run_state_history
WHEN NEW.step <> COALESCE((SELECT MAX(step) FROM run_state_history WHERE run_id = NEW.run_id), 0) + 1
  OR NEW.from_state IS NOT (SELECT to_state FROM run_state_history WHERE run_id = NEW.run_id AND step = NEW.step - 1)
BEGIN
  SELECT RAISE(ABORT, 'a run state change continues the previous state of the same run');
END;
CREATE TRIGGER run_state_history_evidence BEFORE INSERT ON run_state_history
WHEN (
  NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR (json_valid(NEW.evidence_json) AND EXISTS (
    SELECT 1 FROM json_each(NEW.evidence_json)
    WHERE CASE
      WHEN type <> 'object' THEN 1
      WHEN json_type(value, '$.source') IS NOT 'text' OR length(json_extract(value, '$.source')) < 1 THEN 1
      WHEN json_type(value, '$.occurredAt') IS NOT 'text' THEN 1
      WHEN COALESCE(json_extract(value, '$.status'), '') NOT IN ('verified', 'pending', 'unknown') THEN 1
      ELSE 0
    END = 1
  ))
)
BEGIN
  SELECT RAISE(ABORT, 'a state change names an event of the journal and carries well-formed evidence items');
END;
CREATE TRIGGER run_state_history_completion BEFORE INSERT ON run_state_history
WHEN NEW.to_state = 'completed' AND (
  NOT EXISTS (SELECT 1 FROM run_nodes WHERE run_id = NEW.run_id AND required = 1)
  OR NOT EXISTS (SELECT 1 FROM json_each(NEW.evidence_json) WHERE json_extract(value, '$.status') = 'verified')
  OR EXISTS (
    SELECT 1 FROM run_nodes n
    WHERE n.run_id = NEW.run_id AND n.required = 1 AND NOT EXISTS (
      SELECT 1 FROM run_node_state_history h
      WHERE h.node_id = n.node_id
        AND h.step = (SELECT MAX(step) FROM run_node_state_history WHERE node_id = n.node_id)
        AND h.to_state = 'completed'
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a run completes only with verified evidence and every required node completed');
END;

CREATE TABLE run_node_state_history (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id        TEXT NOT NULL REFERENCES run_nodes (node_id) ON DELETE RESTRICT,
  step           INTEGER NOT NULL CHECK (step >= 1),
  from_state     TEXT NULL CHECK (from_state IS NULL OR from_state IN
                   ('pending', 'queued', 'running', 'awaiting_approval', 'waiting', 'blocked', 'paused', 'completed', 'failed', 'cancelled')),
  to_state       TEXT NOT NULL CHECK (to_state IN
                   ('pending', 'queued', 'running', 'awaiting_approval', 'waiting', 'blocked', 'paused', 'completed', 'failed', 'cancelled')),
  source         TEXT NOT NULL CHECK (source IN ('user', 'scheduler', 'approval', 'runtime', 'recovery')),
  evidence_json  TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array' AND json_array_length(evidence_json) >= 1),
  reason         TEXT NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  event_id       TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  occurred_at    TEXT NOT NULL CHECK (occurred_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (node_id, step),
  CHECK ((from_state IS NULL) = (step = 1)),
  CHECK (step <> 1 OR (to_state = 'pending' AND source = 'user')),
  CHECK (
    from_state IS NULL
    OR (from_state = 'pending' AND to_state IN ('queued', 'cancelled', 'blocked'))
    OR (from_state = 'queued' AND to_state IN ('running', 'cancelled', 'blocked'))
    OR (from_state = 'running' AND to_state IN ('awaiting_approval', 'waiting', 'blocked', 'completed', 'failed', 'cancelled', 'paused'))
    OR (from_state IN ('awaiting_approval', 'waiting', 'blocked', 'paused') AND to_state IN ('queued', 'running', 'cancelled', 'failed'))
  )
);

CREATE TRIGGER run_node_state_history_chain BEFORE INSERT ON run_node_state_history
WHEN NEW.step <> COALESCE((SELECT MAX(step) FROM run_node_state_history WHERE node_id = NEW.node_id), 0) + 1
  OR NEW.from_state IS NOT (SELECT to_state FROM run_node_state_history WHERE node_id = NEW.node_id AND step = NEW.step - 1)
BEGIN
  SELECT RAISE(ABORT, 'a node state change continues the previous state of the same node');
END;
CREATE TRIGGER active_run_tasks_release AFTER INSERT ON run_state_history
WHEN NEW.to_state IN ('completed', 'failed', 'cancelled')
BEGIN
  DELETE FROM active_run_tasks WHERE run_id = NEW.run_id;
END;

CREATE TRIGGER run_node_state_history_evidence BEFORE INSERT ON run_node_state_history
WHEN (
  NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR (json_valid(NEW.evidence_json) AND EXISTS (
    SELECT 1 FROM json_each(NEW.evidence_json)
    WHERE CASE
      WHEN type <> 'object' THEN 1
      WHEN json_type(value, '$.source') IS NOT 'text' OR length(json_extract(value, '$.source')) < 1 THEN 1
      WHEN json_type(value, '$.occurredAt') IS NOT 'text' THEN 1
      WHEN COALESCE(json_extract(value, '$.status'), '') NOT IN ('verified', 'pending', 'unknown') THEN 1
      ELSE 0
    END = 1
  ))
)
BEGIN
  SELECT RAISE(ABORT, 'a state change names an event of the journal and carries well-formed evidence items');
END;
CREATE TRIGGER run_node_state_history_run_live BEFORE INSERT ON run_node_state_history
WHEN NEW.to_state NOT IN ('cancelled', 'failed')
  AND (
    SELECT h.to_state FROM run_state_history h JOIN run_nodes n ON n.run_id = h.run_id
    WHERE n.node_id = NEW.node_id ORDER BY h.step DESC LIMIT 1
  ) IN ('completed', 'failed', 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'a node of an ended run can only be cancelled or failed');
END;
CREATE TRIGGER run_node_state_history_completion BEFORE INSERT ON run_node_state_history
WHEN NEW.to_state = 'completed'
  AND NOT EXISTS (SELECT 1 FROM json_each(NEW.evidence_json) WHERE json_extract(value, '$.status') = 'verified')
BEGIN
  SELECT RAISE(ABORT, 'a node completes only with verified evidence');
END;

CREATE TRIGGER workflow_definitions_no_update BEFORE UPDATE ON workflow_definitions
BEGIN SELECT RAISE(ABORT, 'workflow_definitions is immutable: UPDATE rejected'); END;
CREATE TRIGGER workflow_definitions_no_delete BEFORE DELETE ON workflow_definitions
BEGIN SELECT RAISE(ABORT, 'workflow_definitions is immutable: DELETE rejected'); END;
CREATE TRIGGER workflow_versions_no_update BEFORE UPDATE ON workflow_versions
BEGIN SELECT RAISE(ABORT, 'workflow_versions is append-only: UPDATE rejected'); END;
CREATE TRIGGER workflow_versions_no_delete BEFORE DELETE ON workflow_versions
BEGIN SELECT RAISE(ABORT, 'workflow_versions is append-only: DELETE rejected'); END;
CREATE TRIGGER workflow_archivals_no_update BEFORE UPDATE ON workflow_archivals
BEGIN SELECT RAISE(ABORT, 'workflow_archivals is append-only: UPDATE rejected'); END;
CREATE TRIGGER workflow_archivals_no_delete BEFORE DELETE ON workflow_archivals
BEGIN SELECT RAISE(ABORT, 'workflow_archivals is append-only: DELETE rejected'); END;
CREATE TRIGGER run_snapshots_no_update BEFORE UPDATE ON run_snapshots
BEGIN SELECT RAISE(ABORT, 'run_snapshots is immutable: UPDATE rejected'); END;
CREATE TRIGGER run_snapshots_no_delete BEFORE DELETE ON run_snapshots
BEGIN SELECT RAISE(ABORT, 'run_snapshots is immutable: DELETE rejected'); END;
CREATE TRIGGER runs_no_update BEFORE UPDATE ON runs
BEGIN SELECT RAISE(ABORT, 'runs is immutable: UPDATE rejected'); END;
CREATE TRIGGER runs_no_delete BEFORE DELETE ON runs
BEGIN SELECT RAISE(ABORT, 'runs is immutable: DELETE rejected'); END;
CREATE TRIGGER run_nodes_no_update BEFORE UPDATE ON run_nodes
BEGIN SELECT RAISE(ABORT, 'run_nodes is immutable: UPDATE rejected'); END;
CREATE TRIGGER run_nodes_no_delete BEFORE DELETE ON run_nodes
BEGIN SELECT RAISE(ABORT, 'run_nodes is immutable: DELETE rejected'); END;
CREATE TRIGGER node_attempts_no_update BEFORE UPDATE ON node_attempts
BEGIN SELECT RAISE(ABORT, 'node_attempts is immutable: UPDATE rejected'); END;
CREATE TRIGGER node_attempts_no_delete BEFORE DELETE ON node_attempts
BEGIN SELECT RAISE(ABORT, 'node_attempts is immutable: DELETE rejected'); END;
CREATE TRIGGER run_state_history_no_update BEFORE UPDATE ON run_state_history
BEGIN SELECT RAISE(ABORT, 'run_state_history is append-only: UPDATE rejected'); END;
CREATE TRIGGER run_state_history_no_delete BEFORE DELETE ON run_state_history
BEGIN SELECT RAISE(ABORT, 'run_state_history is append-only: DELETE rejected'); END;
CREATE TRIGGER run_node_state_history_no_update BEFORE UPDATE ON run_node_state_history
BEGIN SELECT RAISE(ABORT, 'run_node_state_history is append-only: UPDATE rejected'); END;
CREATE TRIGGER run_node_state_history_no_delete BEFORE DELETE ON run_node_state_history
BEGIN SELECT RAISE(ABORT, 'run_node_state_history is append-only: DELETE rejected'); END;
`,
  },
  {
    version: 13,
    name: "orchestration_scheduler_attempts_gates_controls",
    // MOD-07 step 7b-1 (the scheduler core). Migration 12 is not touched; this one adds what the scheduler needs and
    // tightens what it may write, again with nothing a statement could overwrite: attempts, the dispatch gate and the
    // controls are append-only chains whose current value is the LAST row.
    // - node_attempts (declared in 12, written here for the first time): an attempt is ONE dispatch, so it must name
    //   the session it started (session_id is NULL-checked by a trigger because the column exists since 12 and cannot
    //   gain NOT NULL), a session belongs to at most one attempt (unique index), and that session must carry the run
    //   id, task, agent and agent snapshot of the node. node_attempt_state_history chains pending -> running ->
    //   completed|failed|cancelled like the other histories. active_run_attempts (kept by triggers, like
    //   active_run_tasks) holds the attempts that are pending or running: UNIQUE(node_id) is the database's "one live
    //   attempt per node", and a BEFORE INSERT trigger on node_attempts refuses an attempt beyond the run's confirmed
    //   concurrency limit, for a run that is not queued/running, with the gate closed, or for a node that ended.
    // - run_dispatch_gate_history: the dispatch gate is the last row (no row = never closed = open, evidenced by the
    //   run's confirmation). Each row names the control that caused it. run_controls (requests, immutable) and
    //   run_control_outcomes (pending -> confirmed|unknown|rejected, unknown -> confirmed|rejected): `confirmed`
    //   needs the gate row of that control in the state the operation asks for, and a run is `paused` only after a
    //   confirmed pause (and resumes only after a confirmed resume).
    // - node states: a node enters `queued` only for a live run (queued/running) with the gate open and an active
    //   attempt; `running` needs an active attempt, except the step a `waiting` node whose attempt completed takes on
    //   its way to `completed` (the table has no waiting -> completed); `completed` needs that completed attempt AND
    //   every required acceptance criterion of the task verified (at least one exists), read from MOD-04's own table.
    // - cause_json (nullable object) is added to both state histories: why a node is blocked, why a step is a bridge.
    // - a run is cancelled only when none of its attempts is alive: the way out of a run that is queued, waiting or
    //   paused is cancel, and it must not strand a live session without a run (stopping sessions is 7b-2).
    // - run_node_blocker_history: a blocked node cannot change its recorded cause (blocked -> blocked is not in the
    //   transition table), so a refusal that differs from the cause it was blocked with is APPENDED here, tied to the
    //   node's current blocked state (node_state_step); the effective cause of a node is its latest note of that state.
    sql: `
ALTER TABLE run_node_state_history ADD COLUMN cause_json TEXT NULL CHECK (cause_json IS NULL OR (json_valid(cause_json) AND json_type(cause_json) = 'object'));
ALTER TABLE run_state_history ADD COLUMN cause_json TEXT NULL CHECK (cause_json IS NULL OR (json_valid(cause_json) AND json_type(cause_json) = 'object'));

CREATE UNIQUE INDEX uq_node_attempts_session ON node_attempts (session_id);

CREATE TRIGGER node_attempts_session_required BEFORE INSERT ON node_attempts
WHEN NEW.session_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'an attempt is one dispatch and names the session it started');
END;
CREATE TRIGGER node_attempts_session_matches BEFORE INSERT ON node_attempts
WHEN NOT EXISTS (
  SELECT 1 FROM sessions s
  JOIN run_nodes n ON n.node_id = NEW.node_id
  JOIN runs r ON r.run_id = n.run_id
  WHERE s.session_id = NEW.session_id AND s.run_id = n.run_id AND s.task_id = n.task_id
    AND s.agent_id = n.agent_id AND s.agent_snapshot_id = n.agent_snapshot_id AND s.project_id = r.project_id
)
BEGIN
  SELECT RAISE(ABORT, 'the session of an attempt carries the run, task, agent and agent snapshot of its node');
END;
CREATE TRIGGER node_attempts_live_run BEFORE INSERT ON node_attempts
WHEN COALESCE((
    SELECT h.to_state FROM run_state_history h JOIN run_nodes n ON n.run_id = h.run_id
    WHERE n.node_id = NEW.node_id ORDER BY h.step DESC LIMIT 1
  ), 'none') NOT IN ('queued', 'running')
  OR COALESCE((
    SELECT g.to_state FROM run_dispatch_gate_history g JOIN run_nodes n ON n.run_id = g.run_id
    WHERE n.node_id = NEW.node_id ORDER BY g.step DESC LIMIT 1
  ), 'open') <> 'open'
BEGIN
  SELECT RAISE(ABORT, 'an attempt is dispatched only for a queued or running run whose dispatch gate is open');
END;
CREATE TRIGGER node_attempts_node_live BEFORE INSERT ON node_attempts
WHEN COALESCE((
    SELECT h.to_state FROM run_node_state_history h WHERE h.node_id = NEW.node_id ORDER BY h.step DESC LIMIT 1
  ), 'none') IN ('none', 'completed', 'failed', 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'an attempt is dispatched only for a node that has not ended');
END;
CREATE TRIGGER node_attempts_concurrency BEFORE INSERT ON node_attempts
WHEN (SELECT COUNT(*) FROM active_run_attempts WHERE run_id = (SELECT run_id FROM run_nodes WHERE node_id = NEW.node_id))
     >= (SELECT r.concurrency_limit FROM runs r JOIN run_nodes n ON n.run_id = r.run_id WHERE n.node_id = NEW.node_id)
BEGIN
  SELECT RAISE(ABORT, 'a run never has more live attempts than its confirmed concurrency limit');
END;

CREATE TABLE node_attempt_state_history (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id     TEXT NOT NULL REFERENCES node_attempts (attempt_id) ON DELETE RESTRICT,
  step           INTEGER NOT NULL CHECK (step >= 1),
  from_state     TEXT NULL CHECK (from_state IS NULL OR from_state IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  to_state       TEXT NOT NULL CHECK (to_state IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  source         TEXT NOT NULL CHECK (source IN ('user', 'scheduler', 'approval', 'runtime', 'recovery')),
  evidence_json  TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array' AND json_array_length(evidence_json) >= 1),
  reason         TEXT NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  event_id       TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  occurred_at    TEXT NOT NULL CHECK (occurred_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (attempt_id, step),
  CHECK ((from_state IS NULL) = (step = 1)),
  CHECK (step <> 1 OR (to_state = 'pending' AND source = 'scheduler')),
  CHECK (
    from_state IS NULL
    OR (from_state = 'pending' AND to_state IN ('running', 'completed', 'failed', 'cancelled'))
    OR (from_state = 'running' AND to_state IN ('completed', 'failed', 'cancelled'))
  )
);
CREATE TRIGGER node_attempt_state_history_chain BEFORE INSERT ON node_attempt_state_history
WHEN NEW.step <> COALESCE((SELECT MAX(step) FROM node_attempt_state_history WHERE attempt_id = NEW.attempt_id), 0) + 1
  OR NEW.from_state IS NOT (SELECT to_state FROM node_attempt_state_history WHERE attempt_id = NEW.attempt_id AND step = NEW.step - 1)
BEGIN
  SELECT RAISE(ABORT, 'an attempt state change continues the previous state of the same attempt');
END;
CREATE TRIGGER node_attempt_state_history_evidence BEFORE INSERT ON node_attempt_state_history
WHEN (
  NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR (json_valid(NEW.evidence_json) AND EXISTS (
    SELECT 1 FROM json_each(NEW.evidence_json)
    WHERE CASE
      WHEN type <> 'object' THEN 1
      WHEN json_type(value, '$.source') IS NOT 'text' OR length(json_extract(value, '$.source')) < 1 THEN 1
      WHEN json_type(value, '$.occurredAt') IS NOT 'text' THEN 1
      WHEN COALESCE(json_extract(value, '$.status'), '') NOT IN ('verified', 'pending', 'unknown') THEN 1
      ELSE 0
    END = 1
  ))
)
BEGIN
  SELECT RAISE(ABORT, 'a state change names an event of the journal and carries well-formed evidence items');
END;
CREATE TRIGGER node_attempt_state_history_completion BEFORE INSERT ON node_attempt_state_history
WHEN NEW.to_state = 'completed'
  AND NOT EXISTS (SELECT 1 FROM json_each(NEW.evidence_json) WHERE json_extract(value, '$.status') = 'verified')
BEGIN
  SELECT RAISE(ABORT, 'an attempt completes only with verified evidence that its session ended');
END;
CREATE TRIGGER node_attempt_state_history_no_update BEFORE UPDATE ON node_attempt_state_history
BEGIN SELECT RAISE(ABORT, 'node_attempt_state_history is append-only: UPDATE rejected'); END;
CREATE TRIGGER node_attempt_state_history_no_delete BEFORE DELETE ON node_attempt_state_history
BEGIN SELECT RAISE(ABORT, 'node_attempt_state_history is append-only: DELETE rejected'); END;

CREATE TABLE active_run_attempts (
  attempt_id TEXT NOT NULL PRIMARY KEY REFERENCES node_attempts (attempt_id) ON DELETE RESTRICT,
  node_id    TEXT NOT NULL UNIQUE REFERENCES run_nodes (node_id) ON DELETE RESTRICT,
  run_id     TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT
);
CREATE INDEX idx_active_run_attempts_run ON active_run_attempts (run_id);
CREATE TRIGGER active_run_attempts_claim AFTER INSERT ON node_attempts
BEGIN
  INSERT INTO active_run_attempts (attempt_id, node_id, run_id)
  SELECT NEW.attempt_id, NEW.node_id, n.run_id FROM run_nodes n WHERE n.node_id = NEW.node_id;
END;
CREATE TRIGGER active_run_attempts_no_update BEFORE UPDATE ON active_run_attempts
BEGIN SELECT RAISE(ABORT, 'active_run_attempts cannot be updated'); END;
CREATE TRIGGER active_run_attempts_release_ended BEFORE DELETE ON active_run_attempts
WHEN NOT EXISTS (SELECT 1 FROM node_attempt_state_history WHERE attempt_id = OLD.attempt_id AND to_state IN ('completed', 'failed', 'cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'an attempt is released only when it has ended');
END;
CREATE TRIGGER active_run_attempts_release AFTER INSERT ON node_attempt_state_history
WHEN NEW.to_state IN ('completed', 'failed', 'cancelled')
BEGIN
  DELETE FROM active_run_attempts WHERE attempt_id = NEW.attempt_id;
END;

CREATE TABLE run_controls (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  control_id     TEXT NOT NULL UNIQUE,
  run_id         TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT,
  operation      TEXT NOT NULL CHECK (operation IN ('pause', 'resume', 'stop')),
  requested_by   TEXT NOT NULL CHECK (requested_by = 'user'),
  reason         TEXT NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  event_id       TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  requested_at   TEXT NOT NULL CHECK (requested_at GLOB '????-??-??T??:??:??*Z')
);
CREATE INDEX idx_run_controls_run ON run_controls (run_id, seq);
CREATE TRIGGER run_controls_valid BEFORE INSERT ON run_controls
WHEN NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR COALESCE((SELECT h.to_state FROM run_state_history h WHERE h.run_id = NEW.run_id ORDER BY h.step DESC LIMIT 1), 'completed')
     IN ('completed', 'failed', 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'a control names an event of the journal and is asked of a run that has not ended');
END;

CREATE TABLE run_control_outcomes (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  control_id     TEXT NOT NULL REFERENCES run_controls (control_id) ON DELETE RESTRICT,
  step           INTEGER NOT NULL CHECK (step >= 1),
  from_outcome   TEXT NULL CHECK (from_outcome IS NULL OR from_outcome IN ('pending', 'confirmed', 'unknown', 'rejected')),
  outcome        TEXT NOT NULL CHECK (outcome IN ('pending', 'confirmed', 'unknown', 'rejected')),
  gate_step      INTEGER NULL CHECK (gate_step IS NULL OR gate_step >= 1),
  evidence_json  TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array' AND json_array_length(evidence_json) >= 1),
  reason         TEXT NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  event_id       TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  occurred_at    TEXT NOT NULL CHECK (occurred_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (control_id, step),
  CHECK ((from_outcome IS NULL) = (step = 1)),
  CHECK (step <> 1 OR outcome = 'pending'),
  CHECK (from_outcome IS NULL
    OR (from_outcome = 'pending' AND outcome IN ('confirmed', 'unknown', 'rejected'))
    OR (from_outcome = 'unknown' AND outcome IN ('confirmed', 'rejected'))),
  CHECK ((outcome = 'confirmed') = (gate_step IS NOT NULL))
);
CREATE TRIGGER run_control_outcomes_chain BEFORE INSERT ON run_control_outcomes
WHEN NEW.step <> COALESCE((SELECT MAX(step) FROM run_control_outcomes WHERE control_id = NEW.control_id), 0) + 1
  OR NEW.from_outcome IS NOT (SELECT outcome FROM run_control_outcomes WHERE control_id = NEW.control_id AND step = NEW.step - 1)
BEGIN
  SELECT RAISE(ABORT, 'a control outcome continues the previous outcome of the same control');
END;
CREATE TRIGGER run_control_outcomes_evidence BEFORE INSERT ON run_control_outcomes
WHEN (
  NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR (json_valid(NEW.evidence_json) AND EXISTS (
    SELECT 1 FROM json_each(NEW.evidence_json)
    WHERE CASE
      WHEN type <> 'object' THEN 1
      WHEN json_type(value, '$.source') IS NOT 'text' OR length(json_extract(value, '$.source')) < 1 THEN 1
      WHEN json_type(value, '$.occurredAt') IS NOT 'text' THEN 1
      WHEN COALESCE(json_extract(value, '$.status'), '') NOT IN ('verified', 'pending', 'unknown') THEN 1
      ELSE 0
    END = 1
  ))
)
BEGIN
  SELECT RAISE(ABORT, 'a control outcome names an event of the journal and carries well-formed evidence items');
END;
CREATE TRIGGER run_control_outcomes_confirmed BEFORE INSERT ON run_control_outcomes
WHEN NEW.outcome = 'confirmed' AND (
  NOT EXISTS (SELECT 1 FROM json_each(NEW.evidence_json) WHERE json_extract(value, '$.status') = 'verified')
  OR NOT EXISTS (
    SELECT 1 FROM run_dispatch_gate_history g
    JOIN run_controls c ON c.control_id = NEW.control_id
    WHERE g.run_id = c.run_id AND g.step = NEW.gate_step AND g.control_id = c.control_id
      AND g.to_state = CASE c.operation WHEN 'resume' THEN 'open' ELSE 'closed' END
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a control is confirmed only by verified evidence of the dispatch gate in the state it asks for');
END;
CREATE TRIGGER run_controls_no_update BEFORE UPDATE ON run_controls
BEGIN SELECT RAISE(ABORT, 'run_controls is immutable: UPDATE rejected'); END;
CREATE TRIGGER run_controls_no_delete BEFORE DELETE ON run_controls
BEGIN SELECT RAISE(ABORT, 'run_controls is immutable: DELETE rejected'); END;
CREATE TRIGGER run_control_outcomes_no_update BEFORE UPDATE ON run_control_outcomes
BEGIN SELECT RAISE(ABORT, 'run_control_outcomes is append-only: UPDATE rejected'); END;
CREATE TRIGGER run_control_outcomes_no_delete BEFORE DELETE ON run_control_outcomes
BEGIN SELECT RAISE(ABORT, 'run_control_outcomes is append-only: DELETE rejected'); END;

CREATE TABLE run_dispatch_gate_history (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id         TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT,
  step           INTEGER NOT NULL CHECK (step >= 1),
  from_state     TEXT NULL CHECK (from_state IS NULL OR from_state IN ('open', 'closed')),
  to_state       TEXT NOT NULL CHECK (to_state IN ('open', 'closed')),
  control_id     TEXT NOT NULL REFERENCES run_controls (control_id) ON DELETE RESTRICT,
  source         TEXT NOT NULL CHECK (source IN ('user', 'scheduler', 'recovery')),
  evidence_json  TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array' AND json_array_length(evidence_json) >= 1),
  event_id       TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  occurred_at    TEXT NOT NULL CHECK (occurred_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (run_id, step),
  CHECK ((from_state IS NULL) = (step = 1)),
  CHECK (step <> 1 OR to_state = 'closed'),
  CHECK (from_state IS NULL OR from_state <> to_state)
);
CREATE TRIGGER run_dispatch_gate_history_chain BEFORE INSERT ON run_dispatch_gate_history
WHEN NEW.step <> COALESCE((SELECT MAX(step) FROM run_dispatch_gate_history WHERE run_id = NEW.run_id), 0) + 1
  OR NEW.from_state IS NOT (SELECT to_state FROM run_dispatch_gate_history WHERE run_id = NEW.run_id AND step = NEW.step - 1)
BEGIN
  SELECT RAISE(ABORT, 'a gate change continues the previous state of the same gate');
END;
CREATE TRIGGER run_dispatch_gate_history_control BEFORE INSERT ON run_dispatch_gate_history
WHEN NOT EXISTS (
    SELECT 1 FROM run_controls c
    WHERE c.control_id = NEW.control_id AND c.run_id = NEW.run_id
      AND c.operation = CASE NEW.to_state WHEN 'open' THEN 'resume' ELSE c.operation END
      AND (NEW.to_state = 'open' OR c.operation IN ('pause', 'stop'))
  )
  OR NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR COALESCE((SELECT h.to_state FROM run_state_history h WHERE h.run_id = NEW.run_id ORDER BY h.step DESC LIMIT 1), 'completed')
     IN ('completed', 'failed', 'cancelled')
  OR (json_valid(NEW.evidence_json) AND EXISTS (
    SELECT 1 FROM json_each(NEW.evidence_json)
    WHERE CASE
      WHEN type <> 'object' THEN 1
      WHEN json_type(value, '$.source') IS NOT 'text' OR length(json_extract(value, '$.source')) < 1 THEN 1
      WHEN json_type(value, '$.occurredAt') IS NOT 'text' THEN 1
      WHEN COALESCE(json_extract(value, '$.status'), '') NOT IN ('verified', 'pending', 'unknown') THEN 1
      ELSE 0
    END = 1
  ))
BEGIN
  SELECT RAISE(ABORT, 'a gate change is caused by a control of its run (closing by pause or stop, opening by resume), names an event of the journal, carries well-formed evidence and concerns a run that has not ended');
END;
CREATE TRIGGER run_dispatch_gate_history_no_update BEFORE UPDATE ON run_dispatch_gate_history
BEGIN SELECT RAISE(ABORT, 'run_dispatch_gate_history is append-only: UPDATE rejected'); END;
CREATE TRIGGER run_dispatch_gate_history_no_delete BEFORE DELETE ON run_dispatch_gate_history
BEGIN SELECT RAISE(ABORT, 'run_dispatch_gate_history is append-only: DELETE rejected'); END;

CREATE TRIGGER run_state_history_paused BEFORE INSERT ON run_state_history
WHEN NEW.to_state = 'paused' AND NOT EXISTS (
  SELECT 1 FROM run_controls c
  WHERE c.run_id = NEW.run_id
    AND c.seq = (SELECT MAX(seq) FROM run_controls WHERE run_id = NEW.run_id)
    AND c.operation = 'pause'
    AND (SELECT o.outcome FROM run_control_outcomes o WHERE o.control_id = c.control_id ORDER BY o.step DESC LIMIT 1) = 'confirmed'
    AND (SELECT g.control_id FROM run_dispatch_gate_history g WHERE g.run_id = NEW.run_id ORDER BY g.step DESC LIMIT 1) = c.control_id
    AND (SELECT g.to_state FROM run_dispatch_gate_history g WHERE g.run_id = NEW.run_id ORDER BY g.step DESC LIMIT 1) = 'closed'
)
BEGIN
  SELECT RAISE(ABORT, 'a run is paused only after a confirmed pause whose dispatch gate is closed');
END;
CREATE TRIGGER run_state_history_resumed BEFORE INSERT ON run_state_history
WHEN NEW.from_state = 'paused' AND NEW.to_state = 'running' AND NOT EXISTS (
  SELECT 1 FROM run_controls c
  WHERE c.run_id = NEW.run_id
    AND c.seq = (SELECT MAX(seq) FROM run_controls WHERE run_id = NEW.run_id)
    AND c.operation = 'resume'
    AND (SELECT o.outcome FROM run_control_outcomes o WHERE o.control_id = c.control_id ORDER BY o.step DESC LIMIT 1) = 'confirmed'
    AND (SELECT g.control_id FROM run_dispatch_gate_history g WHERE g.run_id = NEW.run_id ORDER BY g.step DESC LIMIT 1) = c.control_id
    AND (SELECT g.to_state FROM run_dispatch_gate_history g WHERE g.run_id = NEW.run_id ORDER BY g.step DESC LIMIT 1) = 'open'
)
BEGIN
  SELECT RAISE(ABORT, 'a paused run resumes only after a confirmed resume whose dispatch gate is open');
END;

CREATE TRIGGER run_node_state_history_dispatch BEFORE INSERT ON run_node_state_history
WHEN NEW.to_state = 'queued' AND (
  NOT EXISTS (SELECT 1 FROM active_run_attempts WHERE node_id = NEW.node_id)
  OR COALESCE((
       SELECT h.to_state FROM run_state_history h JOIN run_nodes n ON n.run_id = h.run_id
       WHERE n.node_id = NEW.node_id ORDER BY h.step DESC LIMIT 1
     ), 'none') NOT IN ('queued', 'running')
  OR COALESCE((
       SELECT g.to_state FROM run_dispatch_gate_history g JOIN run_nodes n ON n.run_id = g.run_id
       WHERE n.node_id = NEW.node_id ORDER BY g.step DESC LIMIT 1
     ), 'open') <> 'open'
)
BEGIN
  SELECT RAISE(ABORT, 'a node is queued only with a live attempt, for a queued or running run whose dispatch gate is open');
END;
CREATE TRIGGER run_node_state_history_running BEFORE INSERT ON run_node_state_history
WHEN NEW.to_state = 'running'
  AND NOT EXISTS (SELECT 1 FROM active_run_attempts WHERE node_id = NEW.node_id)
  AND NOT (
    NEW.from_state = 'waiting'
    AND (
      SELECT h.to_state FROM node_attempts a JOIN node_attempt_state_history h ON h.attempt_id = a.attempt_id
      WHERE a.node_id = NEW.node_id ORDER BY a.attempt_number DESC, h.step DESC LIMIT 1
    ) IS 'completed'
  )
BEGIN
  SELECT RAISE(ABORT, 'a node runs only with a live attempt (or on its way to completed after its attempt completed)');
END;
CREATE TRIGGER run_node_state_history_completed_by_attempt BEFORE INSERT ON run_node_state_history
WHEN NEW.to_state = 'completed' AND (
  (
    SELECT h.to_state FROM node_attempts a JOIN node_attempt_state_history h ON h.attempt_id = a.attempt_id
    WHERE a.node_id = NEW.node_id ORDER BY a.attempt_number DESC, h.step DESC LIMIT 1
  ) IS NOT 'completed'
  OR NOT EXISTS (
    SELECT 1 FROM acceptance_criteria c JOIN run_nodes n ON n.task_id = c.task_id
    WHERE n.node_id = NEW.node_id AND c.required = 1
  )
  OR EXISTS (
    SELECT 1 FROM acceptance_criteria c JOIN run_nodes n ON n.task_id = c.task_id
    WHERE n.node_id = NEW.node_id AND c.required = 1 AND c.lifecycle <> 'verified'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a node completes only after its latest attempt completed and every required acceptance criterion of its task is verified');
END;

CREATE TRIGGER run_state_history_cancel_without_live_attempt BEFORE INSERT ON run_state_history
WHEN NEW.to_state = 'cancelled' AND EXISTS (SELECT 1 FROM active_run_attempts WHERE run_id = NEW.run_id)
BEGIN
  SELECT RAISE(ABORT, 'a run is cancelled only when none of its attempts is alive');
END;

CREATE TABLE run_node_blocker_history (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id         TEXT NOT NULL REFERENCES run_nodes (node_id) ON DELETE RESTRICT,
  step            INTEGER NOT NULL CHECK (step >= 1),
  node_state_step INTEGER NOT NULL CHECK (node_state_step >= 1),
  cause_json      TEXT NOT NULL CHECK (json_valid(cause_json) AND json_type(cause_json) = 'object'
                    AND json_extract(cause_json, '$.kind') IN ('dispatch_refused', 'approval_pending')),
  event_id        TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id  TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  occurred_at     TEXT NOT NULL CHECK (occurred_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (node_id, step)
);
CREATE TRIGGER run_node_blocker_history_valid BEFORE INSERT ON run_node_blocker_history
WHEN NEW.step <> COALESCE((SELECT MAX(step) FROM run_node_blocker_history WHERE node_id = NEW.node_id), 0) + 1
  OR NEW.node_state_step IS NOT (SELECT MAX(step) FROM run_node_state_history WHERE node_id = NEW.node_id)
  OR (SELECT to_state FROM run_node_state_history WHERE node_id = NEW.node_id AND step = NEW.node_state_step) IS NOT 'blocked'
  OR NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
BEGIN
  SELECT RAISE(ABORT, 'a blocker note continues the notes of its node, belongs to the node''s current blocked state and names an event of the journal');
END;
CREATE TRIGGER run_node_blocker_history_no_update BEFORE UPDATE ON run_node_blocker_history
BEGIN SELECT RAISE(ABORT, 'run_node_blocker_history is append-only: UPDATE rejected'); END;
CREATE TRIGGER run_node_blocker_history_no_delete BEFORE DELETE ON run_node_blocker_history
BEGIN SELECT RAISE(ABORT, 'run_node_blocker_history is append-only: DELETE rejected'); END;
`,
  },
  {
    version: 14,
    name: "orchestration_stop_retry_time_limit_instructions",
    // MOD-07 step 7b-2 (run controls beyond pause/resume). Migrations 1-13 are not touched; triggers of 13 that need a
    // stricter rule are dropped and re-created here.
    // - stop: a `stop` control (already allowed by 13) is confirmed only when the dispatch gate is closed AND no attempt
    //   of the run is alive (active_run_attempts is empty): stopping a run is never claimed while a session may still run.
    //   A paused run's gate is already closed by the pause, so a stop accepts the latest gate row of any control.
    // - time limit: run_controls.origin ('user' | 'time_limit'). A time-limit control is a stop the scheduler asks once
    //   the run's confirmed time limit has passed (the clock is the control's own requested_at); `requested_by` stays 'user'
    //   because the limit is the user's confirmed run policy. A run is `failed` (like `cancelled`) only with no live
    //   attempt; that it follows a confirmed time-limit stop is the application's rule (the stop is the only thing that
    //   fails a run).
    // - retry: node_retry_authorizations (append-only) records the user's confirmed retry of the LATEST attempt of a node,
    //   once per attempt (UNIQUE previous_attempt_id), only when it failed or was cancelled, and only while the attempts so far do not exceed the run's max_retries_per_node. An attempt that links
    //   to a previous one exists only after such an authorization, and never beyond the retry policy: the DB re-checks
    //   what the application decided.
    // - instructions (WO-014): node_instructions (append-only) keeps WHO/WHEN/WHICH attempt and the sha256 and length of
    //   an additional instruction, never its text; `sent` needs verified evidence.
    sql: `
ALTER TABLE run_controls ADD COLUMN origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'time_limit'));
CREATE TRIGGER run_controls_origin_valid BEFORE INSERT ON run_controls
WHEN NEW.origin = 'time_limit' AND (
  NEW.operation <> 'stop'
  OR NOT EXISTS (
    SELECT 1 FROM runs r
    WHERE r.run_id = NEW.run_id AND r.time_limit_ms IS NOT NULL
      AND (julianday(NEW.requested_at) - julianday(r.confirmed_at)) * 86400000.0 >= r.time_limit_ms - 1
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a time-limit control is a stop asked only after the confirmed time limit of the run has passed');
END;

DROP TRIGGER run_control_outcomes_confirmed;
CREATE TRIGGER run_control_outcomes_confirmed BEFORE INSERT ON run_control_outcomes
WHEN NEW.outcome = 'confirmed' AND (
  NOT EXISTS (SELECT 1 FROM json_each(NEW.evidence_json) WHERE json_extract(value, '$.status') = 'verified')
  OR NOT EXISTS (
    SELECT 1 FROM run_dispatch_gate_history g
    JOIN run_controls c ON c.control_id = NEW.control_id
    WHERE g.run_id = c.run_id AND g.step = NEW.gate_step
      AND g.to_state = CASE c.operation WHEN 'resume' THEN 'open' ELSE 'closed' END
      AND (
        c.operation = 'stop'
          AND g.step = (SELECT MAX(step) FROM run_dispatch_gate_history WHERE run_id = c.run_id)
        OR g.control_id = c.control_id
      )
  )
  OR EXISTS (
    SELECT 1 FROM run_controls c JOIN active_run_attempts a ON a.run_id = c.run_id
    WHERE c.control_id = NEW.control_id AND c.operation = 'stop'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'a control is confirmed only by verified evidence of the dispatch gate in the state it asks for, and a stop only when no attempt of the run is alive');
END;

CREATE TRIGGER run_state_history_failed_without_live_attempt BEFORE INSERT ON run_state_history
WHEN NEW.to_state = 'failed' AND EXISTS (SELECT 1 FROM active_run_attempts WHERE run_id = NEW.run_id)
BEGIN
  SELECT RAISE(ABORT, 'a run fails only when none of its attempts is alive');
END;

CREATE TABLE node_retry_authorizations (
  seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
  retry_id            TEXT NOT NULL UNIQUE,
  run_id              TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT,
  node_id             TEXT NOT NULL REFERENCES run_nodes (node_id) ON DELETE RESTRICT,
  previous_attempt_id TEXT NOT NULL UNIQUE REFERENCES node_attempts (attempt_id) ON DELETE RESTRICT,
  requested_by        TEXT NOT NULL CHECK (requested_by = 'user'),
  reason              TEXT NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  event_id            TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id      TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  requested_at        TEXT NOT NULL CHECK (requested_at GLOB '????-??-??T??:??:??*Z')
);
CREATE INDEX idx_node_retry_authorizations_run ON node_retry_authorizations (run_id, seq);
CREATE TRIGGER node_retry_authorizations_valid BEFORE INSERT ON node_retry_authorizations
WHEN NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR NOT EXISTS (
    SELECT 1 FROM node_attempts p JOIN run_nodes n ON n.node_id = p.node_id
    WHERE p.attempt_id = NEW.previous_attempt_id AND p.node_id = NEW.node_id AND n.run_id = NEW.run_id
  )
  OR NEW.previous_attempt_id IS NOT (SELECT attempt_id FROM node_attempts WHERE node_id = NEW.node_id ORDER BY attempt_number DESC LIMIT 1)
  OR COALESCE((SELECT h.to_state FROM node_attempt_state_history h WHERE h.attempt_id = NEW.previous_attempt_id ORDER BY h.step DESC LIMIT 1), 'none')
     NOT IN ('failed', 'cancelled')
  OR COALESCE((SELECT h.to_state FROM run_state_history h WHERE h.run_id = NEW.run_id ORDER BY h.step DESC LIMIT 1), 'completed')
     IN ('completed', 'failed', 'cancelled')
  OR (SELECT COUNT(*) FROM node_attempts WHERE node_id = NEW.node_id) > (SELECT r.max_retries_per_node FROM runs r WHERE r.run_id = NEW.run_id)
BEGIN
  SELECT RAISE(ABORT, 'a retry is confirmed once, for the latest attempt of a node when that attempt failed or was cancelled, for a run that has not ended and within its retry policy');
END;
CREATE TRIGGER node_retry_authorizations_no_update BEFORE UPDATE ON node_retry_authorizations
BEGIN SELECT RAISE(ABORT, 'node_retry_authorizations is append-only: UPDATE rejected'); END;
CREATE TRIGGER node_retry_authorizations_no_delete BEFORE DELETE ON node_retry_authorizations
BEGIN SELECT RAISE(ABORT, 'node_retry_authorizations is append-only: DELETE rejected'); END;

CREATE TRIGGER node_attempts_retry_authorized BEFORE INSERT ON node_attempts
WHEN NEW.retry_of_attempt_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM node_retry_authorizations a WHERE a.previous_attempt_id = NEW.retry_of_attempt_id AND a.node_id = NEW.node_id
)
BEGIN
  SELECT RAISE(ABORT, 'a retry attempt exists only after the user confirmed that retry');
END;
CREATE TRIGGER node_attempts_retry_within_policy BEFORE INSERT ON node_attempts
WHEN NEW.attempt_number - 1 > (SELECT r.max_retries_per_node FROM runs r JOIN run_nodes n ON n.run_id = r.run_id WHERE n.node_id = NEW.node_id)
BEGIN
  SELECT RAISE(ABORT, 'a node never has more retries than the retry policy of its run');
END;

CREATE TABLE node_instructions (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  instruction_id TEXT NOT NULL UNIQUE,
  run_id         TEXT NOT NULL REFERENCES runs (run_id) ON DELETE RESTRICT,
  node_id        TEXT NOT NULL REFERENCES run_nodes (node_id) ON DELETE RESTRICT,
  attempt_id     TEXT NOT NULL REFERENCES node_attempts (attempt_id) ON DELETE RESTRICT,
  session_id     TEXT NOT NULL REFERENCES sessions (session_id) ON DELETE RESTRICT,
  delivery       TEXT NOT NULL CHECK (delivery IN ('sent', 'failed', 'unknown')),
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  length         INTEGER NOT NULL CHECK (length BETWEEN 1 AND 4000),
  evidence_json  TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array' AND json_array_length(evidence_json) >= 1),
  event_id       TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  recorded_at    TEXT NOT NULL CHECK (recorded_at GLOB '????-??-??T??:??:??*Z')
);
CREATE INDEX idx_node_instructions_run ON node_instructions (run_id, seq);
CREATE TRIGGER node_instructions_valid BEFORE INSERT ON node_instructions
WHEN NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR NOT EXISTS (
    SELECT 1 FROM node_attempts a JOIN run_nodes n ON n.node_id = a.node_id
    WHERE a.attempt_id = NEW.attempt_id AND a.node_id = NEW.node_id AND n.run_id = NEW.run_id AND a.session_id = NEW.session_id
  )
  OR (NEW.delivery = 'sent' AND NOT EXISTS (SELECT 1 FROM json_each(NEW.evidence_json) WHERE json_extract(value, '$.status') = 'verified'))
BEGIN
  SELECT RAISE(ABORT, 'an instruction names an event, an attempt of its node and that attempt''s session; it is sent only with verified evidence');
END;
CREATE TRIGGER node_instructions_no_update BEFORE UPDATE ON node_instructions
BEGIN SELECT RAISE(ABORT, 'node_instructions is append-only: UPDATE rejected'); END;
CREATE TRIGGER node_instructions_no_delete BEFORE DELETE ON node_instructions
BEGIN SELECT RAISE(ABORT, 'node_instructions is append-only: DELETE rejected'); END;
`,
  },
  {
    version: 15,
    name: "orchestration_abandon_unverified_stop",
    // MOD-07 step 7c (recovery). Migrations 1-14 are not touched; nothing is dropped or rewritten.
    // - run_abandonments (append-only, at most one per run): the user's recorded decision to close a run whose process
    //   nothing proves ended. Two cases, and the database refuses anything else:
    //   (a) a STOP: `control_id` is the NEWEST control of the run, a `stop` whose latest outcome is still `pending` or
    //       `unknown` and that has gone without a verdict for at least 120000 ms (the application's
    //       ORCHESTRATION_ABANDON_MIN_UNSETTLED_MS; 1 ms is let go for the rounding of julianday, as in 14);
    //   (b) no stop waits (`control_id` NULL): the newest control is not an unsettled stop and no attempt is alive.
    //   In both the run has not ended, `unresolved_attempts` equals the attempts really alive, `lost_attempts` equals the
    //   attempts lost on a restart (the LATEST attempt of a node, `failed` with SESSION_BACKEND_RESTARTED), and the two
    //   together are at least 1. The row says the user acknowledged it (`acknowledged_unverified_stop` must be 1), and an
    //   `abandoned_at` that is not a date is refused (julianday of garbage is NULL, and NULL comparisons never refuse).
    // - run_state_history: the cause `abandoned_unverified` is written only to a `cancelled` run that has such a row; an
    //   attempt reason `abandoned_unverified` (an attempt cancelled by the abandonment, NOT stopped) likewise needs the row
    //   of its run. So neither an end of this kind nor its mark can be written without the recorded acknowledgement.
    // No new attempt state: the abandoned attempt is `cancelled` with that reason and `unknown` evidence, so the attempt
    // history keeps its three ends and every trigger of 13/14 that reads them stays true.
    sql: `
CREATE TABLE run_abandonments (
  seq                          INTEGER PRIMARY KEY AUTOINCREMENT,
  abandonment_id               TEXT NOT NULL UNIQUE,
  run_id                       TEXT NOT NULL UNIQUE REFERENCES runs (run_id) ON DELETE RESTRICT,
  control_id                   TEXT NULL REFERENCES run_controls (control_id) ON DELETE RESTRICT,
  requested_by                 TEXT NOT NULL CHECK (requested_by = 'user'),
  acknowledged_unverified_stop INTEGER NOT NULL CHECK (acknowledged_unverified_stop = 1),
  unresolved_attempts          INTEGER NOT NULL CHECK (unresolved_attempts >= 0),
  lost_attempts                INTEGER NOT NULL CHECK (lost_attempts >= 0),
  reason                       TEXT NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  evidence_json                TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array' AND json_array_length(evidence_json) >= 1),
  event_id                     TEXT NOT NULL CHECK (length(event_id) >= 1),
  correlation_id               TEXT NOT NULL CHECK (length(correlation_id) >= 1),
  abandoned_at                 TEXT NOT NULL CHECK (abandoned_at GLOB '????-??-??T??:??:??*Z'),
  CHECK (unresolved_attempts + lost_attempts >= 1)
);
CREATE TRIGGER run_abandonments_valid BEFORE INSERT ON run_abandonments
WHEN NOT EXISTS (SELECT 1 FROM events WHERE event_id = NEW.event_id)
  OR julianday(NEW.abandoned_at) IS NULL
  OR COALESCE((SELECT h.to_state FROM run_state_history h WHERE h.run_id = NEW.run_id ORDER BY h.step DESC LIMIT 1), 'completed')
     IN ('completed', 'failed', 'cancelled')
  OR (SELECT COUNT(*) FROM active_run_attempts WHERE run_id = NEW.run_id) IS NOT NEW.unresolved_attempts
  OR (
    SELECT COUNT(*) FROM run_nodes n
     WHERE n.run_id = NEW.run_id
       AND EXISTS (
         SELECT 1 FROM node_attempts a
          WHERE a.node_id = n.node_id
            AND a.seq = (SELECT MAX(x.seq) FROM node_attempts x WHERE x.node_id = n.node_id)
            AND (SELECT h.to_state FROM node_attempt_state_history h WHERE h.attempt_id = a.attempt_id ORDER BY h.step DESC LIMIT 1) = 'failed'
            AND (SELECT h.reason FROM node_attempt_state_history h WHERE h.attempt_id = a.attempt_id ORDER BY h.step DESC LIMIT 1) = 'SESSION_BACKEND_RESTARTED'
       )
  ) IS NOT NEW.lost_attempts
  OR (
    NEW.control_id IS NOT NULL AND (
      NEW.control_id IS NOT (SELECT c.control_id FROM run_controls c WHERE c.run_id = NEW.run_id ORDER BY c.seq DESC LIMIT 1)
      OR (SELECT c.operation FROM run_controls c WHERE c.control_id = NEW.control_id) IS NOT 'stop'
      OR COALESCE((SELECT o.outcome FROM run_control_outcomes o WHERE o.control_id = NEW.control_id ORDER BY o.step DESC LIMIT 1), 'none')
         NOT IN ('pending', 'unknown')
      OR julianday((SELECT c.requested_at FROM run_controls c WHERE c.control_id = NEW.control_id)) IS NULL
      OR (julianday(NEW.abandoned_at) - julianday((SELECT c.requested_at FROM run_controls c WHERE c.control_id = NEW.control_id))) * 86400000.0 < 120000 - 1
    )
  )
  OR (
    NEW.control_id IS NULL AND (
      NEW.unresolved_attempts <> 0
      OR EXISTS (
        SELECT 1 FROM run_controls c
         WHERE c.control_id = (SELECT c2.control_id FROM run_controls c2 WHERE c2.run_id = NEW.run_id ORDER BY c2.seq DESC LIMIT 1)
           AND c.operation = 'stop'
           AND COALESCE((SELECT o.outcome FROM run_control_outcomes o WHERE o.control_id = c.control_id ORDER BY o.step DESC LIMIT 1), 'none') IN ('pending', 'unknown')
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'a run is abandoned only for its newest stop that has had no verdict for the whole wait, or for attempts lost on a restart while no stop waits, and the user acknowledged it');
END;
CREATE TRIGGER run_abandonments_no_update BEFORE UPDATE ON run_abandonments
BEGIN SELECT RAISE(ABORT, 'run_abandonments is append-only: UPDATE rejected'); END;
CREATE TRIGGER run_abandonments_no_delete BEFORE DELETE ON run_abandonments
BEGIN SELECT RAISE(ABORT, 'run_abandonments is append-only: DELETE rejected'); END;

CREATE TRIGGER run_state_history_abandoned_cause BEFORE INSERT ON run_state_history
WHEN NEW.cause_json IS NOT NULL AND json_valid(NEW.cause_json) AND json_extract(NEW.cause_json, '$.kind') = 'abandoned_unverified'
  AND (NEW.to_state <> 'cancelled' OR NOT EXISTS (SELECT 1 FROM run_abandonments WHERE run_id = NEW.run_id))
BEGIN
  SELECT RAISE(ABORT, 'the cause abandoned_unverified belongs to a cancelled run whose abandonment the user recorded');
END;
CREATE TRIGGER node_attempt_state_history_abandoned_reason BEFORE INSERT ON node_attempt_state_history
WHEN NEW.reason = 'abandoned_unverified' AND (
  NEW.to_state <> 'cancelled'
  OR NOT EXISTS (
    SELECT 1 FROM node_attempts a JOIN run_nodes n ON n.node_id = a.node_id JOIN run_abandonments b ON b.run_id = n.run_id
    WHERE a.attempt_id = NEW.attempt_id
  )
)
BEGIN
  SELECT RAISE(ABORT, 'an attempt is abandoned_unverified only as cancelled and only in a run whose abandonment the user recorded');
END;
`,
  },
];
