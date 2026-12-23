/**
 * db/teamCombos.ts — a Team's combo scope and its projection onto member keys.
 *
 * Works like the connection scope (teamConnections.ts): the request path reads
 * `api_keys.allowed_combos` and nothing else, and an enabled scope is written to that
 * column of every active member key. A key that leaves its Team keeps the list it had.
 * Unlike connections, an empty combo list already denies every combo.
 */

import { ALL_COMBOS_ACCESS_RULE } from "@/shared/constants/comboAccess";
import { comboWithCapabilityRouteSteps } from "@/lib/combos/capabilityRoutes";

import { updateApiKeyPermissions } from "./apiKeys";
import { grantedComboName } from "./apiKeys/comboGrantRevocation";
import { parseAllowedCombos } from "./apiKeys/rowParsers";
import { getCombos } from "./combos";
import { getDbInstance } from "./core";
import { getTeamConnectionScope, type TeamConnectionScope } from "./teamConnections";
import { getTeam } from "./teams";
import {
  listMemberKeyRows,
  listScopeTeams,
  sameIdSet,
  writeMemberKeys,
  type MemberKeyRow,
  type TeamScopeSyncResult,
} from "./teamScopeSync";

export interface TeamComboScope {
  teamId: string;
  enabled: boolean;
  /** Every combo, including combos created later; `comboIds` is then not used. */
  allCombos: boolean;
  /** Ids of combos that still exist, in the order of the Combos page. */
  comboIds: string[];
}

export interface TeamComboScopeInput {
  enabled?: boolean;
  allCombos?: boolean;
  comboIds?: string[];
}

export interface TeamComboMatrixTeam extends TeamComboScope {
  name: string;
  memberCount: number;
  /** Members whose own combo list differs from what the scope would write. */
  driftedKeys: Array<{ apiKeyId: string; apiKeyName: string }>;
  /** Combos whose every step is pinned to accounts outside the Team's connections. */
  unreachableComboIds: string[];
}

export interface TeamComboMatrix {
  teams: TeamComboMatrixTeam[];
  combos: Array<{ id: string; name: string }>;
}

function readScope(teamId: string): { scope: TeamComboScope; names: string[] } {
  const db = getDbInstance();
  const row = db
    .prepare("SELECT enabled, all_combos FROM team_combo_scopes WHERE team_id = ?")
    .get(teamId) as { enabled: number; all_combos: number } | undefined;
  const combos = db
    .prepare(
      `SELECT c.id, c.name
       FROM team_combos tc
       JOIN combos c ON c.id = tc.combo_id
       WHERE tc.team_id = ?
       ORDER BY c.sort_order, c.name COLLATE NOCASE`
    )
    .all(teamId) as Array<{ id: string; name: string }>;
  return {
    scope: {
      teamId,
      enabled: row?.enabled === 1,
      // A Team never set up starts from "every combo", so switching it on blocks nothing.
      allCombos: row?.all_combos !== 0,
      comboIds: combos.map((combo) => combo.id),
    },
    names: combos.map((combo) => combo.name),
  };
}

export function getTeamComboScope(teamId: string): TeamComboScope | null {
  return getTeam(teamId) ? readScope(teamId).scope : null;
}

/** The rules an enabled scope writes to its member keys; null when the scope is off. */
function resolveComboRules(teamId: string): string[] | null {
  const { scope, names } = readScope(teamId);
  if (!scope.enabled) return null;
  return scope.allCombos ? [ALL_COMBOS_ACCESS_RULE] : names;
}

function holdsRules(row: MemberKeyRow, rules: readonly string[]): boolean {
  // Rules may be stored bare or as `combo/<name>`.
  return sameIdSet(
    parseAllowedCombos(row.allowed_combos).map(grantedComboName),
    rules.map(grantedComboName)
  );
}

/** Store the scope. Member keys are not touched here; call {@link syncTeamMemberCombos}. */
export function setTeamComboScope(
  teamId: string,
  input: TeamComboScopeInput
): TeamComboScope | null {
  const team = getTeam(teamId);
  if (!team) return null;
  if (team.status !== "active") throw new Error("Archived teams cannot be updated");

  const db = getDbInstance();
  const now = new Date().toISOString();
  const nextIds = input.comboIds && [...new Set(input.comboIds)];
  if (nextIds) {
    const known = db.prepare("SELECT 1 FROM combos WHERE id = ?");
    if (nextIds.some((id) => !known.get(id))) throw new Error("Unknown combo in team scope");
  }

  db.transaction(() => {
    const { scope } = readScope(teamId);
    db.prepare(
      `INSERT INTO team_combo_scopes (team_id, enabled, all_combos, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(team_id) DO UPDATE SET enabled = excluded.enabled,
         all_combos = excluded.all_combos, updated_at = excluded.updated_at`
    ).run(
      teamId,
      (input.enabled ?? scope.enabled) ? 1 : 0,
      (input.allCombos ?? scope.allCombos) ? 1 : 0,
      now
    );
    if (nextIds) {
      db.prepare("DELETE FROM team_combos WHERE team_id = ?").run(teamId);
      const insert = db.prepare(
        "INSERT INTO team_combos (team_id, combo_id, created_at) VALUES (?, ?, ?)"
      );
      for (const id of nextIds) insert.run(teamId, id, now);
    }
  })();
  return readScope(teamId).scope;
}

/** Write the Team's enabled combo scope to its member keys; a scope that is off writes nothing. */
export async function syncTeamMemberCombos(
  teamId: string,
  apiKeyId?: string
): Promise<TeamScopeSyncResult> {
  const rules = resolveComboRules(teamId);
  if (!rules) return { updated: [], unchanged: [], failed: [] };
  return writeMemberKeys(teamId, apiKeyId, {
    matches: (row) => holdsRules(row, rules),
    write: (row) => updateApiKeyPermissions(row.id, { allowedCombos: rules }),
  });
}

type ComboRow = Record<string, unknown>;

/** The accounts a step is limited to, or null when it may use any account. */
function stepAccounts(step: Record<string, unknown>): string[] | null {
  if (typeof step.connectionId === "string" && step.connectionId) return [step.connectionId];
  const scoped = step.allowedConnectionIds;
  return Array.isArray(scoped) && scoped.length > 0 ? scoped.map(String) : null;
}

/**
 * The accounts a combo can reach when all its steps are pinned; null when some step picks
 * its account at runtime, or when that cannot be told (a combo cycle, a missing reference).
 */
function pinnedAccounts(
  combo: ComboRow,
  byName: Map<string, ComboRow>,
  path: ReadonlySet<string>
): Set<string> | null {
  const steps = comboWithCapabilityRouteSteps(combo).models as unknown[];
  const name = String(combo.name);
  if (steps.length === 0 || path.has(name)) return null;
  const accounts = new Set<string>();
  for (const step of steps) {
    if (!step || typeof step !== "object") return null;
    const record = step as Record<string, unknown>;
    let reached: Iterable<string> | null;
    if (record.kind === "combo-ref") {
      const nested = byName.get(String(record.comboName));
      reached = nested ? pinnedAccounts(nested, byName, new Set([...path, name])) : null;
    } else {
      reached = stepAccounts(record);
    }
    if (!reached) return null;
    for (const id of reached) accounts.add(id);
  }
  return accounts;
}

function unreachableComboIds(
  connections: TeamConnectionScope | null,
  pinned: ReadonlyMap<string, Set<string> | null>
): string[] {
  // A Team that does not manage connections says nothing about what its keys can reach.
  if (!connections?.enabled) return [];
  return [...pinned]
    .filter(([, accounts]) => accounts && !connections.connectionIds.some((id) => accounts.has(id)))
    .map(([id]) => id);
}

/** Every active Team's combo scope next to every combo: the data of the scope editor. */
export async function getTeamComboMatrix(): Promise<TeamComboMatrix> {
  const all = (await getCombos()) as ComboRow[];
  const byName = new Map(all.map((combo) => [String(combo.name), combo]));
  // Hidden combos belong to quota sharing and are never picked by hand.
  const visible = all.filter((combo) => combo.isHidden !== true);
  const pinned = new Map(
    visible.map((combo) => [String(combo.id), pinnedAccounts(combo, byName, new Set())])
  );
  return {
    teams: listScopeTeams().map((team) => {
      const rules = resolveComboRules(team.id);
      return {
        ...readScope(team.id).scope,
        name: team.name,
        memberCount: team.memberCount,
        driftedKeys: rules
          ? listMemberKeyRows(team.id)
              .filter((row) => !holdsRules(row, rules))
              .map((row) => ({ apiKeyId: row.id, apiKeyName: row.name ?? "" }))
          : [],
        unreachableComboIds: unreachableComboIds(getTeamConnectionScope(team.id), pinned),
      };
    }),
    combos: visible.map((combo) => ({ id: String(combo.id), name: String(combo.name) })),
  };
}
