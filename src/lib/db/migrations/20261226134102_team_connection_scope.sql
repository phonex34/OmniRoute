-- Team connection scope: a Team can own the connection allowlist of its member API keys.
--
-- `team_connection_scopes.enabled = 1` means the Team's list in `team_connections` is
-- written to `api_keys.allowed_connections` of every active member (see
-- src/lib/db/teamConnections.ts). The request path keeps reading the key column only, so
-- a Team without a scope row, or with `enabled = 0`, changes nothing for its members.
--
-- Connection ids are not foreign keys: SQLite connections here do not enable
-- `PRAGMA foreign_keys`, and a deleted connection must simply stop matching.

CREATE TABLE IF NOT EXISTS team_connection_scopes (
  team_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS team_connections (
  team_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (team_id, connection_id),
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_team_connections_connection
  ON team_connections(connection_id);
