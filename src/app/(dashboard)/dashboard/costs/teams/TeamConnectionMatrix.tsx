"use client";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Checkbox from "@/shared/components/Checkbox";
import Toggle from "@/shared/components/Toggle";
import type {
  TeamScopeConnection,
  TeamScopeMatrix,
  TeamScopeMatrixTeam,
  TeamScopeSyncResult,
} from "@/lib/db/teamConnections";
import { errorKey, readJson } from "./helpers";

type Draft = { enabled: boolean; connectionIds: string[] };
type SaveOutcome = { updated: number; failed: number };

function isDirty(team: TeamScopeMatrixTeam, draft: Draft | undefined): boolean {
  if (!draft) return false;
  if (draft.enabled !== team.enabled) return true;
  if (draft.connectionIds.length !== team.connectionIds.length) return true;
  const stored = new Set(team.connectionIds);
  return draft.connectionIds.some((id) => !stored.has(id));
}

function groupByProvider(connections: TeamScopeConnection[]) {
  const groups = new Map<string, { label: string; rows: TeamScopeConnection[] }>();
  for (const connection of connections) {
    const group = groups.get(connection.provider) ?? { label: connection.providerLabel, rows: [] };
    group.rows.push(connection);
    groups.set(connection.provider, group);
  }
  return [...groups.entries()];
}

/** One box that ticks or clears `rows` for a team; "–" when only some of them are ticked. */
function BulkCell({
  rows,
  selected,
  dimmed,
  disabled,
  label,
  onChange,
}: {
  rows: TeamScopeConnection[];
  selected: Set<string>;
  dimmed: boolean;
  disabled: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  let ticked = 0;
  for (const row of rows) if (selected.has(row.id)) ticked++;
  return (
    <td className="px-3 py-1.5">
      <Checkbox
        className={dimmed ? "opacity-50" : undefined}
        checked={rows.length > 0 && ticked === rows.length}
        indeterminate={ticked > 0 && ticked < rows.length}
        disabled={disabled || rows.length === 0}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
    </td>
  );
}

function useTeamScopeMatrix(refreshToken: unknown) {
  const [matrix, setMatrix] = useState<TeamScopeMatrix | null>(null);
  const [loadError, setLoadError] = useState("");
  const generation = useRef(0);
  const reload = useCallback(async (signal?: AbortSignal) => {
    const current = ++generation.current;
    try {
      const data = await readJson<TeamScopeMatrix>("/api/teams/connections", { signal });
      if (current === generation.current && !signal?.aborted) {
        setMatrix(data);
        setLoadError("");
      }
    } catch (error) {
      if (current === generation.current && !signal?.aborted) setLoadError(errorKey(error));
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    // State is set after the fetch resolves, in an async continuation.
    void (async () => {
      await reload(controller.signal);
    })();
    return () => controller.abort();
    // refreshToken: the team list object; a new one means teams or membership changed.
  }, [reload, refreshToken]);
  return { matrix, loadError, reload };
}

function TeamColumnHeader({
  team,
  draft,
  disabled,
  onEnabled,
  onSync,
}: {
  team: TeamScopeMatrixTeam;
  draft: Draft;
  disabled: boolean;
  onEnabled: (enabled: boolean) => void;
  onSync: () => void;
}) {
  const ts = useTranslations("teamConnections");
  return (
    <th scope="col" className="min-w-[9rem] px-3 py-2 text-left align-bottom font-normal">
      <p className="break-words text-sm font-semibold text-text-main">{team.name}</p>
      <p className="text-xs text-text-muted">{ts("scopeMembers", { count: team.memberCount })}</p>
      <Toggle
        size="sm"
        className="mt-2"
        checked={draft.enabled}
        disabled={disabled}
        label={ts("scopeManage")}
        onChange={onEnabled}
      />
      {team.driftedKeys.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1"
          disabled={disabled}
          title={team.driftedKeys.map((key) => key.apiKeyName).join(", ")}
          onClick={onSync}
        >
          {ts("scopeSync", { count: team.driftedKeys.length })}
        </Button>
      )}
    </th>
  );
}

export default function TeamConnectionMatrix({
  refreshToken,
  blocked,
}: {
  /** Changes whenever the team list was re-read. */
  refreshToken: unknown;
  blocked: boolean;
}) {
  // `t` names the shared request errors (errorKey); `ts` is this card's own text.
  const t = useTranslations("teamCosts");
  const ts = useTranslations("teamConnections");
  const { matrix, loadError, reload } = useTeamScopeMatrix(refreshToken);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [outcome, setOutcome] = useState<SaveOutcome | null>(null);

  const teams = useMemo(() => matrix?.teams ?? [], [matrix]);
  const connections = useMemo(() => matrix?.connections ?? [], [matrix]);
  const groups = useMemo(() => groupByProvider(connections), [connections]);
  const dirtyTeams = teams.filter((team) => isDirty(team, drafts[team.teamId]));
  const disabled = blocked || saving;

  function draftOf(team: TeamScopeMatrixTeam): Draft {
    return drafts[team.teamId] ?? { enabled: team.enabled, connectionIds: team.connectionIds };
  }
  function edit(team: TeamScopeMatrixTeam, next: Partial<Draft>) {
    setOutcome(null);
    setDrafts((prev) => ({ ...prev, [team.teamId]: { ...draftOf(team), ...next } }));
  }
  function setConnections(
    team: TeamScopeMatrixTeam,
    rows: TeamScopeConnection[],
    checked: boolean
  ) {
    const ids = new Set(rows.map((row) => row.id));
    const kept = draftOf(team).connectionIds.filter((id) => !ids.has(id));
    edit(team, { connectionIds: checked ? [...kept, ...ids] : kept });
  }

  async function write(targets: TeamScopeMatrixTeam[]) {
    if (disabled || targets.length === 0) return;
    setSaving(true);
    setSaveError("");
    const total: SaveOutcome = { updated: 0, failed: 0 };
    try {
      for (const team of targets) {
        const { sync } = await readJson<{ sync: TeamScopeSyncResult }>(
          `/api/teams/${team.teamId}/connections`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draftOf(team)),
          }
        );
        total.updated += sync.updated.length;
        total.failed += sync.failed.length;
        setDrafts((prev) => {
          const rest = { ...prev };
          delete rest[team.teamId];
          return rest;
        });
      }
      setOutcome(total);
    } catch (error) {
      setSaveError(errorKey(error));
    } finally {
      // Teams written before a failure are stored; show what the server holds now.
      await reload();
      setSaving(false);
    }
  }

  if (loadError && !matrix) {
    return (
      <Card title={ts("scopeTitle")} icon="hub">
        <p role="alert" className="text-sm text-error">
          {t(loadError)}
        </p>
      </Card>
    );
  }
  if (!matrix) return null;

  const columns = teams.map((team) => {
    const draft = draftOf(team);
    return { team, dimmed: !draft.enabled, selected: new Set(draft.connectionIds) };
  });

  return (
    <Card
      title={ts("scopeTitle")}
      subtitle={ts("scopeSubtitle")}
      icon="hub"
      action={
        <div className="flex items-center gap-2">
          {dirtyTeams.length > 0 && (
            <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setDrafts({})}>
              {ts("scopeDiscard")}
            </Button>
          )}
          <Button
            size="sm"
            disabled={disabled || dirtyTeams.length === 0}
            onClick={() => void write(dirtyTeams)}
          >
            {ts("scopeSave", { count: dirtyTeams.length })}
          </Button>
        </div>
      }
    >
      {saveError && (
        <p role="alert" className="mb-3 text-sm text-error">
          {t(saveError)}
        </p>
      )}
      {outcome && (
        <p role="status" className="mb-3 text-sm text-text-muted">
          {ts(outcome.failed > 0 ? "scopeSavedWithFailures" : "scopeSaved", outcome)}
        </p>
      )}
      {teams.length === 0 ? (
        <p className="text-sm text-text-muted">{ts("scopeNoTeams")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="px-3 py-2 text-left align-bottom">
                  {ts("scopeConnection")}
                </th>
                {teams.map((team) => (
                  <TeamColumnHeader
                    key={team.teamId}
                    team={team}
                    draft={draftOf(team)}
                    disabled={disabled}
                    onEnabled={(enabled) => edit(team, { enabled })}
                    onSync={() => void write([team])}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-border">
                <th scope="row" className="px-3 py-1.5 text-left font-semibold">
                  {ts("scopeAll")}
                </th>
                {columns.map(({ team, dimmed, selected }) => (
                  <BulkCell
                    key={team.teamId}
                    rows={connections}
                    selected={selected}
                    dimmed={dimmed}
                    disabled={disabled}
                    label={ts("scopeAllCell", { team: team.name })}
                    onChange={(checked) => setConnections(team, connections, checked)}
                  />
                ))}
              </tr>
              {groups.map(([provider, group]) => (
                <Fragment key={provider}>
                  <tr className="bg-bg-subtle">
                    <th
                      scope="row"
                      className="px-3 py-1.5 text-left text-xs font-semibold text-text-muted"
                    >
                      {group.label}
                    </th>
                    {columns.map(({ team, dimmed, selected }) => (
                      <BulkCell
                        key={team.teamId}
                        rows={group.rows}
                        selected={selected}
                        dimmed={dimmed}
                        disabled={disabled}
                        label={ts("scopeProviderCell", { team: team.name, provider: group.label })}
                        onChange={(checked) => setConnections(team, group.rows, checked)}
                      />
                    ))}
                  </tr>
                  {group.rows.map((connection) => (
                    <tr key={connection.id} className="border-b border-border/60">
                      <th scope="row" className="px-3 py-1.5 text-left font-normal">
                        <span className="break-all">{connection.name}</span>
                        {!connection.isActive && (
                          <span className="ml-2 text-xs text-text-muted">
                            {ts("scopeInactive")}
                          </span>
                        )}
                      </th>
                      {columns.map(({ team, dimmed, selected }) => (
                        <td key={team.teamId} className="px-3 py-1.5">
                          <Checkbox
                            className={dimmed ? "opacity-50" : undefined}
                            checked={selected.has(connection.id)}
                            disabled={disabled}
                            aria-label={ts("scopeCell", {
                              team: team.name,
                              connection: connection.name,
                            })}
                            onChange={(event) =>
                              setConnections(team, [connection], event.target.checked)
                            }
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-text-muted">{ts("scopeHint")}</p>
    </Card>
  );
}
