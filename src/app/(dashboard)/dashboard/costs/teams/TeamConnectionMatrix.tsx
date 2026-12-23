"use client";
import { Fragment, useMemo } from "react";
import { useTranslations } from "next-intl";
import Checkbox from "@/shared/components/Checkbox";
import type {
  TeamScopeConnection,
  TeamScopeMatrix,
  TeamScopeMatrixTeam,
} from "@/lib/db/teamConnections";
import {
  BulkCell,
  sameIds,
  TeamColumnHeader,
  TeamScopeCard,
  useTeamScopeEditor,
} from "./teamScopeEditor";

type Draft = { enabled: boolean; connectionIds: string[] };

function groupByProvider(connections: TeamScopeConnection[]) {
  const groups = new Map<string, { label: string; rows: TeamScopeConnection[] }>();
  for (const connection of connections) {
    const group = groups.get(connection.provider) ?? { label: connection.providerLabel, rows: [] };
    group.rows.push(connection);
    groups.set(connection.provider, group);
  }
  return [...groups.entries()];
}

export default function TeamConnectionMatrix({
  refreshToken,
  blocked,
  onSaved,
}: {
  /** Changes whenever the team list was re-read. */
  refreshToken: unknown;
  blocked: boolean;
  onSaved?: () => void;
}) {
  const ts = useTranslations("teamConnections");
  const editor = useTeamScopeEditor<TeamScopeMatrixTeam, TeamScopeMatrix, Draft>({
    resource: "connections",
    refreshToken,
    blocked,
    stored: (team) => ({ enabled: team.enabled, connectionIds: team.connectionIds }),
    isDirty: (team, draft) =>
      draft.enabled !== team.enabled || !sameIds(draft.connectionIds, team.connectionIds),
    onSaved,
  });
  const { matrix, teams, disabled, dirtyTeams, draftOf, edit, write } = editor;
  const connections = useMemo(() => matrix?.connections ?? [], [matrix]);
  const groups = useMemo(() => groupByProvider(connections), [connections]);

  function setConnections(
    team: TeamScopeMatrixTeam,
    rows: TeamScopeConnection[],
    checked: boolean
  ) {
    const ids = new Set(rows.map((row) => row.id));
    const kept = draftOf(team).connectionIds.filter((id) => !ids.has(id));
    edit(team, { connectionIds: checked ? [...kept, ...ids] : kept });
  }

  const columns = teams.map((team) => {
    const draft = draftOf(team);
    return { team, dimmed: !draft.enabled, selected: new Set(draft.connectionIds) };
  });

  return (
    <TeamScopeCard
      title={ts("scopeTitle")}
      subtitle={ts("scopeSubtitle")}
      icon="hub"
      hint={ts("scopeHint")}
      editor={{
        ...editor,
        dirtyCount: dirtyTeams.length,
        onSave: () => void write(dirtyTeams),
        onDiscard: editor.discard,
      }}
    >
      <thead>
        <tr className="border-b border-border">
          <th scope="col" className="px-3 py-2 text-left align-bottom">
            {ts("scopeConnection")}
          </th>
          {teams.map((team) => (
            <TeamColumnHeader
              key={team.teamId}
              team={team}
              enabled={draftOf(team).enabled}
              label={ts("scopeManage")}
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
              ids={connections.map((row) => row.id)}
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
                  ids={group.rows.map((row) => row.id)}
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
                    <span className="ml-2 text-xs text-text-muted">{ts("scopeInactive")}</span>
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
                      onChange={(event) => setConnections(team, [connection], event.target.checked)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
    </TeamScopeCard>
  );
}
