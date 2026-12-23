/**
 * db/teamConnections.ts — a Team's connection scope and its projection onto member keys.
 *
 * The request path reads `api_keys.allowed_connections` and nothing else. A Team with an
 * enabled scope therefore does not add a lookup there: its list is written to the column of
 * every active member key. Two consequences this module relies on:
 *
 *  - A key that leaves its Team (unassigned, or the Team archived) keeps the list it had.
 *    Nothing has to be copied at that moment, and the key never falls back to an empty
 *    list, which the request path reads as "every connection".
 *  - An enabled scope with no connection is written as a single id that matches no
 *    connection, never as an empty list, for the same reason.
 */

import { getDbInstance } from "./core";
import { updateApiKeyPermissions } from "./apiKeys";
import { parseAllowedConnections } from "./apiKeys/rowParsers";
import { getTeam } from "./teams";
import {
  listMemberKeyRows,
  listScopeTeams,
  sameIdSet,
  writeMemberKeys,
  type TeamScopeSyncResult,
} from "./teamScopeSync";

/** A well-formed id no connection carries: an allowlist holding it admits nothing. */
export const TEAM_SCOPE_NO_CONNECTION_ID = "00000000-0000-4000-8000-000000000000";

export const TEAM_CONNECTIONS_MAX = 100;

export interface TeamConnectionScope {
  teamId: string;
  enabled: boolean;
  /** Ids of connections that still exist, in provider/priority order. */
  connectionIds: string[];
}

export interface TeamConnectionScopeInput {
  enabled?: boolean;
  connectionIds?: string[];
}

export interface TeamScopeConnection {
  id: string;
  provider: string;
  /** The custom provider node's name when the connection belongs to one. */
  providerLabel: string;
  name: string;
  isActive: boolean;
}

export interface TeamScopeMatrixTeam extends TeamConnectionScope {
  name: string;
  memberCount: number;
  /** Members whose own allowlist differs from what the scope would write. */
  driftedKeys: Array<{ apiKeyId: string; apiKeyName: string }>;
}

export interface TeamScopeMatrix {
  teams: TeamScopeMatrixTeam[];
  connections: TeamScopeConnection[];
}

function readScope(teamId: string): TeamConnectionScope {
  const db = getDbInstance();
  const row = db
    .prepare("SELECT enabled FROM team_connection_scopes WHERE team_id = ?")
    .get(teamId) as { enabled: number } | undefined;
  const rows = db
    .prepare(
      `SELECT c.id
       FROM team_connections tc
       JOIN provider_connections c ON c.id = tc.connection_id
       WHERE tc.team_id = ?
       ORDER BY c.provider COLLATE NOCASE, c.priority, c.name COLLATE NOCASE, c.id`
    )
    .all(teamId) as Array<{ id: string }>;
  return { teamId, enabled: row?.enabled === 1, connectionIds: rows.map((entry) => entry.id) };
}

export function getTeamConnectionScope(teamId: string): TeamConnectionScope | null {
  return getTeam(teamId) ? readScope(teamId) : null;
}

/**
 * The allowlist an enabled scope writes to its member keys; null when the scope is off and
 * the Team therefore says nothing about connections.
 */
export function resolveTeamAllowlist(scope: TeamConnectionScope): string[] | null {
  if (!scope.enabled) return null;
  return scope.connectionIds.length > 0 ? [...scope.connectionIds] : [TEAM_SCOPE_NO_CONNECTION_ID];
}

function assertKnownConnections(ids: readonly string[]): void {
  if (ids.length === 0) return;
  if (ids.length > TEAM_CONNECTIONS_MAX) {
    throw new Error(`A team scope holds at most ${TEAM_CONNECTIONS_MAX} connections`);
  }
  const placeholders = ids.map(() => "?").join(",");
  const known = new Set(
    (
      getDbInstance()
        .prepare(`SELECT id FROM provider_connections WHERE id IN (${placeholders})`)
        .all(...ids) as Array<{ id: string }>
    ).map((row) => row.id)
  );
  if (ids.some((id) => !known.has(id))) throw new Error("Unknown connection in team scope");
}

/** Store the scope. Member keys are not touched here; call {@link syncTeamMemberKeys}. */
export function setTeamConnectionScope(
  teamId: string,
  input: TeamConnectionScopeInput
): TeamConnectionScope | null {
  const team = getTeam(teamId);
  if (!team) return null;
  if (team.status !== "active") throw new Error("Archived teams cannot be updated");

  const db = getDbInstance();
  const now = new Date().toISOString();
  const nextIds =
    input.connectionIds === undefined
      ? null
      : [...new Set(input.connectionIds.map((id) => id.trim()).filter(Boolean))];
  if (nextIds) assertKnownConnections(nextIds);

  db.transaction(() => {
    if (input.enabled !== undefined) {
      db.prepare(
        `INSERT INTO team_connection_scopes (team_id, enabled, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(team_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`
      ).run(teamId, input.enabled ? 1 : 0, now);
    }
    if (nextIds) {
      db.prepare("DELETE FROM team_connections WHERE team_id = ?").run(teamId);
      const insert = db.prepare(
        "INSERT INTO team_connections (team_id, connection_id, created_at) VALUES (?, ?, ?)"
      );
      for (const id of nextIds) insert.run(teamId, id, now);
    }
  })();
  return readScope(teamId);
}

/**
 * Write the Team's enabled scope to its active member keys (one key when `apiKeyId` is
 * given). A scope that is off writes nothing. One key failing does not stop the others.
 */
export async function syncTeamMemberKeys(
  teamId: string,
  apiKeyId?: string
): Promise<TeamScopeSyncResult> {
  const allowlist = resolveTeamAllowlist(readScope(teamId));
  if (!allowlist) return { updated: [], unchanged: [], failed: [] };
  const allowed = new Set(allowlist);
  return writeMemberKeys(teamId, apiKeyId, {
    matches: (row) => sameIdSet(parseAllowedConnections(row.allowed_connections), allowlist),
    write: (row) =>
      updateApiKeyPermissions(row.id, {
        allowedConnections: [...allowlist],
        // preferredConnections must stay inside the allowlist (the key schema enforces it).
        preferredConnections: parseAllowedConnections(row.preferred_connections).filter((id) =>
          allowed.has(id)
        ),
      }),
  });
}

/** Leave the key with an allowlist that admits no connection. */
export async function revokeApiKeyConnections(apiKeyId: string): Promise<boolean> {
  return updateApiKeyPermissions(apiKeyId, {
    allowedConnections: [TEAM_SCOPE_NO_CONNECTION_ID],
    preferredConnections: [],
  });
}

function listScopeConnections(): TeamScopeConnection[] {
  const rows = getDbInstance()
    .prepare(
      `SELECT c.id, c.provider, c.name, c.email, c.display_name, c.is_active,
              n.name AS node_name
       FROM provider_connections c
       LEFT JOIN provider_nodes n ON n.id = c.provider
       ORDER BY c.provider COLLATE NOCASE, c.priority, c.name COLLATE NOCASE, c.id`
    )
    .all() as Array<{
    id: string;
    provider: string;
    node_name: string | null;
    name: string | null;
    email: string | null;
    display_name: string | null;
    is_active: number | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    providerLabel: row.node_name?.trim() || row.provider,
    name: row.display_name?.trim() || row.name?.trim() || row.email?.trim() || row.id,
    isActive: row.is_active !== 0,
  }));
}

function driftedKeys(
  teamId: string,
  scope: TeamConnectionScope
): TeamScopeMatrixTeam["driftedKeys"] {
  const allowlist = resolveTeamAllowlist(scope);
  if (!allowlist) return [];
  return listMemberKeyRows(teamId)
    .filter((row) => !sameIdSet(parseAllowedConnections(row.allowed_connections), allowlist))
    .map((row) => ({ apiKeyId: row.id, apiKeyName: row.name ?? "" }));
}

/** Every active Team's scope next to every connection: the data of the scope editor. */
export function getTeamScopeMatrix(): TeamScopeMatrix {
  return {
    teams: listScopeTeams().map((team) => {
      const scope = readScope(team.id);
      return {
        ...scope,
        name: team.name,
        memberCount: team.memberCount,
        driftedKeys: driftedKeys(team.id, scope),
      };
    }),
    connections: listScopeConnections(),
  };
}
