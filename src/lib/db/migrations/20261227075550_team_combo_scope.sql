-- Team combo scope: a Team can own the combo allowlist of its member API keys.
--
-- `enabled = 1` means the Team's choice is written to `api_keys.allowed_combos` of every
-- active member (see src/lib/db/teamCombos.ts): `combo/*` when `all_combos = 1`, else the
-- current names of the combos in `team_combos`. The request path reads the key column only.
--
-- Combos are kept by id, so a renamed combo stays in the list and a combo recreated under
-- a deleted combo's name does not enter it.

CREATE TABLE IF NOT EXISTS team_combo_scopes (
  team_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  all_combos INTEGER NOT NULL DEFAULT 1 CHECK (all_combos IN (0, 1)),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS team_combos (
  team_id TEXT NOT NULL,
  combo_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (team_id, combo_id),
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_team_combos_combo ON team_combos(combo_id);
