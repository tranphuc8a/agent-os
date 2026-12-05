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
];
