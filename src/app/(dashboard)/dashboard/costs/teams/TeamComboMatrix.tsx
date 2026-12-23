"use client";
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import Checkbox from "@/shared/components/Checkbox";
import Icon from "@/shared/components/Icon";
import type { TeamComboMatrix as ComboMatrixData, TeamComboMatrixTeam } from "@/lib/db/teamCombos";
import {
  BulkCell,
  sameIds,
  TeamColumnHeader,
  TeamScopeCard,
  useTeamScopeEditor,
} from "./teamScopeEditor";

type Draft = { enabled: boolean; allCombos: boolean; comboIds: string[] };

export default function TeamComboMatrix({
  refreshToken,
  blocked,
}: {
  /** Changes whenever the team list was re-read or a team's connections were saved. */
  refreshToken: unknown;
  blocked: boolean;
}) {
  const ts = useTranslations("teamConnections");
  const editor = useTeamScopeEditor<TeamComboMatrixTeam, ComboMatrixData, Draft>({
    resource: "combos",
    refreshToken,
    blocked,
    stored: (team) => ({
      enabled: team.enabled,
      allCombos: team.allCombos,
      comboIds: team.comboIds,
    }),
    isDirty: (team, draft) =>
      draft.enabled !== team.enabled ||
      draft.allCombos !== team.allCombos ||
      (!draft.allCombos && !sameIds(draft.comboIds, team.comboIds)),
  });
  const { matrix, teams, disabled, dirtyTeams, draftOf, edit, write } = editor;
  const combos = useMemo(() => matrix?.combos ?? [], [matrix]);
  const comboIds = useMemo(() => combos.map((combo) => combo.id), [combos]);

  const columns = teams.map((team) => {
    const draft = draftOf(team);
    return {
      team,
      dimmed: !draft.enabled,
      allCombos: draft.allCombos,
      // "Every combo" shows all boxes ticked; clearing one turns it into a list of the rest.
      selected: new Set(draft.allCombos ? comboIds : draft.comboIds),
      unreachable: new Set(team.unreachableComboIds),
    };
  });

  return (
    <TeamScopeCard
      title={ts("comboTitle")}
      subtitle={ts("comboSubtitle")}
      icon="layers"
      hint={ts("comboHint")}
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
            {ts("comboColumn")}
          </th>
          {teams.map((team) => (
            <TeamColumnHeader
              key={team.teamId}
              team={team}
              enabled={draftOf(team).enabled}
              label={ts("comboManage")}
              disabled={disabled}
              onEnabled={(enabled) => edit(team, { enabled })}
              onSync={() => void write([team])}
            />
          ))}
        </tr>
      </thead>
      <tbody>
        <tr className="border-b border-border/60">
          <th scope="row" className="px-3 py-1.5 text-left font-semibold">
            {ts("comboAny")}
          </th>
          {columns.map(({ team, dimmed, allCombos }) => (
            <td key={team.teamId} className="px-3 py-1.5">
              <Checkbox
                className={dimmed ? "opacity-50" : undefined}
                checked={allCombos}
                disabled={disabled}
                aria-label={ts("comboAnyCell", { team: team.name })}
                onChange={(event) =>
                  edit(team, { allCombos: event.target.checked, comboIds: [...comboIds] })
                }
              />
            </td>
          ))}
        </tr>
        <tr className="border-b border-border">
          <th scope="row" className="px-3 py-1.5 text-left font-semibold">
            {ts("comboAll")}
          </th>
          {columns.map(({ team, dimmed, selected }) => (
            <BulkCell
              key={team.teamId}
              ids={comboIds}
              selected={selected}
              dimmed={dimmed}
              disabled={disabled}
              label={ts("comboAllCell", { team: team.name })}
              onChange={(checked) =>
                edit(team, { allCombos: false, comboIds: checked ? [...comboIds] : [] })
              }
            />
          ))}
        </tr>
        {combos.map((combo) => (
          <tr key={combo.id} className="border-b border-border/60">
            <th scope="row" className="px-3 py-1.5 text-left font-normal">
              <span className="break-all">{combo.name}</span>
            </th>
            {columns.map(({ team, dimmed, selected, unreachable }) => (
              <td key={team.teamId} className="px-3 py-1.5">
                <span className="inline-flex items-center gap-2">
                  <Checkbox
                    className={dimmed ? "opacity-50" : undefined}
                    checked={selected.has(combo.id)}
                    disabled={disabled}
                    aria-label={ts("comboCell", { team: team.name, combo: combo.name })}
                    onChange={(event) => {
                      const rest = [...selected].filter((id) => id !== combo.id);
                      edit(team, {
                        allCombos: false,
                        comboIds: event.target.checked ? [...rest, combo.id] : rest,
                      });
                    }}
                  />
                  {selected.has(combo.id) && unreachable.has(combo.id) && (
                    <span title={ts("comboUnreachable", { team: team.name })}>
                      <Icon
                        name="warning"
                        size={14}
                        className="text-warning"
                        ariaLabel={ts("comboUnreachable", { team: team.name })}
                      />
                    </span>
                  )}
                </span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </TeamScopeCard>
  );
}
