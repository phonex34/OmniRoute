"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Checkbox from "@/shared/components/Checkbox";
import Toggle from "@/shared/components/Toggle";
import type { TeamScopeSyncResult } from "@/lib/db/teamScopeSync";
import { errorKey, readJson } from "./helpers";

/** What the connection table and the combo table share: loading, drafts, saving, the card. */

export interface ScopeTeam {
  teamId: string;
  name: string;
  enabled: boolean;
  memberCount: number;
  driftedKeys: Array<{ apiKeyId: string; apiKeyName: string }>;
}
type SaveOutcome = { updated: number; failed: number };

function useScopeMatrix<M>(url: string, refreshToken: unknown) {
  const [matrix, setMatrix] = useState<M | null>(null);
  const [loadError, setLoadError] = useState("");
  const generation = useRef(0);
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const current = ++generation.current;
      try {
        const data = await readJson<M>(url, { signal });
        if (current === generation.current && !signal?.aborted) {
          setMatrix(data);
          setLoadError("");
        }
      } catch (error) {
        if (current === generation.current && !signal?.aborted) setLoadError(errorKey(error));
      }
    },
    [url]
  );
  useEffect(() => {
    const controller = new AbortController();
    // State is set after the fetch resolves, in an async continuation.
    void (async () => {
      await reload(controller.signal);
    })();
    return () => controller.abort();
    // refreshToken: a new value means the data behind the table changed elsewhere.
  }, [reload, refreshToken]);
  return { matrix, loadError, reload };
}

/** `D` is the editable part of a team's scope, sent as the PUT body. */
export function useTeamScopeEditor<T extends ScopeTeam, M extends { teams: T[] }, D>({
  resource,
  refreshToken,
  blocked,
  stored,
  isDirty,
  onSaved,
}: {
  resource: "connections" | "combos";
  /** Changes whenever the team list was re-read. */
  refreshToken: unknown;
  blocked: boolean;
  stored: (team: T) => D;
  isDirty: (team: T, draft: D) => boolean;
  onSaved?: () => void;
}) {
  const { matrix, loadError, reload } = useScopeMatrix<M>(`/api/teams/${resource}`, refreshToken);
  const [drafts, setDrafts] = useState<Record<string, D>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [outcome, setOutcome] = useState<SaveOutcome | null>(null);

  const teams = matrix?.teams ?? [];
  const disabled = blocked || saving;
  const dirtyTeams = teams.filter(
    (team) => drafts[team.teamId] !== undefined && isDirty(team, drafts[team.teamId])
  );

  function draftOf(team: T): D {
    return drafts[team.teamId] ?? stored(team);
  }
  function edit(team: T, next: Partial<D>) {
    setOutcome(null);
    setDrafts((prev) => ({ ...prev, [team.teamId]: { ...draftOf(team), ...next } }));
  }
  async function write(targets: T[]) {
    if (disabled || targets.length === 0) return;
    setSaving(true);
    setSaveError("");
    const total: SaveOutcome = { updated: 0, failed: 0 };
    try {
      for (const team of targets) {
        const { sync } = await readJson<{ sync: TeamScopeSyncResult }>(
          `/api/teams/${team.teamId}/${resource}`,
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
      onSaved?.();
    }
  }
  return {
    matrix,
    loadError,
    teams,
    disabled,
    dirtyTeams,
    saveError,
    outcome,
    draftOf,
    edit,
    write,
    discard: () => setDrafts({}),
  };
}

export function TeamScopeCard({
  title,
  subtitle,
  icon,
  hint,
  editor,
  children,
}: {
  title: string;
  subtitle: string;
  icon: string;
  hint: string;
  editor: {
    matrix: unknown;
    loadError: string;
    teams: ScopeTeam[];
    disabled: boolean;
    dirtyCount: number;
    saveError: string;
    outcome: SaveOutcome | null;
    onSave: () => void;
    onDiscard: () => void;
  };
  children: ReactNode;
}) {
  // `t` names the shared request errors (errorKey); `ts` is the scope cards' own text.
  const t = useTranslations("teamCosts");
  const ts = useTranslations("teamConnections");
  const { outcome, disabled, dirtyCount } = editor;
  if (!editor.matrix) {
    if (!editor.loadError) return null;
    return (
      <Card title={title} icon={icon}>
        <p role="alert" className="text-sm text-error">
          {t(editor.loadError)}
        </p>
      </Card>
    );
  }
  return (
    <Card
      title={title}
      subtitle={subtitle}
      icon={icon}
      action={
        <div className="flex items-center gap-2">
          {dirtyCount > 0 && (
            <Button variant="ghost" size="sm" disabled={disabled} onClick={editor.onDiscard}>
              {ts("scopeDiscard")}
            </Button>
          )}
          <Button size="sm" disabled={disabled || dirtyCount === 0} onClick={editor.onSave}>
            {ts("scopeSave", { count: dirtyCount })}
          </Button>
        </div>
      }
    >
      {editor.saveError && (
        <p role="alert" className="mb-3 text-sm text-error">
          {t(editor.saveError)}
        </p>
      )}
      {outcome && (
        <p role="status" className="mb-3 text-sm text-text-muted">
          {ts(outcome.failed > 0 ? "scopeSavedWithFailures" : "scopeSaved", outcome)}
        </p>
      )}
      {editor.teams.length === 0 ? (
        <p className="text-sm text-text-muted">{ts("scopeNoTeams")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">{children}</table>
        </div>
      )}
      <p className="mt-3 text-xs text-text-muted">{hint}</p>
    </Card>
  );
}

export function TeamColumnHeader({
  team,
  enabled,
  label,
  disabled,
  onEnabled,
  onSync,
}: {
  team: ScopeTeam;
  enabled: boolean;
  label: string;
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
        checked={enabled}
        disabled={disabled}
        label={label}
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

/** One box that ticks or clears `ids` for a team; "–" when only some of them are ticked. */
export function BulkCell({
  ids,
  selected,
  dimmed,
  disabled,
  label,
  onChange,
}: {
  ids: string[];
  selected: ReadonlySet<string>;
  dimmed: boolean;
  disabled: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  let ticked = 0;
  for (const id of ids) if (selected.has(id)) ticked++;
  return (
    <td className="px-3 py-1.5">
      <Checkbox
        className={dimmed ? "opacity-50" : undefined}
        checked={ids.length > 0 && ticked === ids.length}
        indeterminate={ticked > 0 && ticked < ids.length}
        disabled={disabled || ids.length === 0}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
    </td>
  );
}

export function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return right.every((id) => set.has(id));
}
