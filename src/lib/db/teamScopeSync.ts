/**
 * db/teamScopeSync.ts — writing a Team's scope to its member API keys.
 *
 * Shared by the connection scope (teamConnections.ts) and the combo scope (teamCombos.ts):
 * both store a list on the Team and project it onto one column of every active member key.
 */

import { sanitizeErrorMessage } from "@omniroute/open-sse/utils/error";

import { getDbInstance } from "./core";
import { getTeam } from "./teams";

export interface TeamScopeSyncResult {
  updated: string[];
  unchanged: string[];
  /** `message` is returned by the team routes, so it is always sanitized (Hard Rule #12). */
  failed: Array<{ apiKeyId: string; message: string }>;
}

export type MemberKeyRow = {
  id: string;
  name: string | null;
  allowed_connections: string | null;
  preferred_connections: string | null;
  allowed_combos: string | null;
};

export function listMemberKeyRows(teamId: string, apiKeyId?: string): MemberKeyRow[] {
  const db = getDbInstance();
  const base = `SELECT k.id, k.name, k.allowed_connections, k.preferred_connections, k.allowed_combos
       FROM api_key_billing_team_history binding
       JOIN api_keys k ON k.id = binding.api_key_id
       WHERE binding.team_id = ? AND binding.valid_to IS NULL`;
  return apiKeyId
    ? (db.prepare(`${base} AND k.id = ?`).all(teamId, apiKeyId) as MemberKeyRow[])
    : (db.prepare(`${base} ORDER BY k.name COLLATE NOCASE, k.id`).all(teamId) as MemberKeyRow[]);
}

export function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return right.every((id) => set.has(id));
}

/** The active Teams with their member count, in display order. */
export function listScopeTeams(): Array<{ id: string; name: string; memberCount: number }> {
  return getDbInstance()
    .prepare(
      `SELECT t.id, t.name,
              (SELECT COUNT(*) FROM api_key_billing_team_history b
                WHERE b.team_id = t.id AND b.valid_to IS NULL) AS memberCount
       FROM teams t
       WHERE t.status = 'active'
       ORDER BY t.name COLLATE NOCASE, t.id`
    )
    .all() as Array<{ id: string; name: string; memberCount: number }>;
}

/**
 * Write a scope to the active member keys of a Team (one key when `apiKeyId` is given).
 * One key failing does not stop the others.
 */
export async function writeMemberKeys(
  teamId: string,
  apiKeyId: string | undefined,
  scope: {
    matches: (row: MemberKeyRow) => boolean;
    write: (row: MemberKeyRow) => Promise<boolean>;
  }
): Promise<TeamScopeSyncResult> {
  const result: TeamScopeSyncResult = { updated: [], unchanged: [], failed: [] };
  if (getTeam(teamId)?.status !== "active") return result;
  for (const row of listMemberKeyRows(teamId, apiKeyId)) {
    if (scope.matches(row)) {
      result.unchanged.push(row.id);
      continue;
    }
    try {
      if (!(await scope.write(row))) throw new Error("API key not found");
      result.updated.push(row.id);
    } catch (error) {
      const reason = error instanceof Error ? sanitizeErrorMessage(error.message) : "";
      result.failed.push({ apiKeyId: row.id, message: reason || "Failed to update API key" });
    }
  }
  return result;
}
