"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import Icon from "@/shared/components/Icon";

export type ApiKeyTeam = { id: string; name: string };

/** The active team of each API key, by key id. Stays empty when the team list cannot be read. */
export function useApiKeyTeams(): Record<string, ApiKeyTeam> {
  const [teams, setTeams] = useState<Record<string, ApiKeyTeam>>({});
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/teams?includeKeyOptions=true", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data: {
          keyOptions?: Array<{ id: string; teamId: string | null; teamName: string | null }>;
        } = await res.json();
        const next: Record<string, ApiKeyTeam> = {};
        for (const option of data.keyOptions ?? []) {
          if (option.teamId) next[option.id] = { id: option.teamId, name: option.teamName ?? "" };
        }
        if (!controller.signal.aborted) setTeams(next);
      } catch {
        // The team name is an extra on the key list; the list works without it.
      }
    })();
    return () => controller.abort();
  }, []);
  return teams;
}

/** The team's name, linking to that team on the Teams page. */
export function ApiKeyTeamLink({ team, className }: { team: ApiKeyTeam; className?: string }) {
  const t = useTranslations("apiManager");
  return (
    <Link
      href={`/dashboard/costs/teams?team=${encodeURIComponent(team.id)}`}
      title={t("openTeam", { team: team.name })}
      className={`inline-flex max-w-full items-center gap-1 text-xs text-text-muted hover:text-primary hover:underline ${className ?? ""}`}
    >
      <Icon name="groups" size={12} className="shrink-0" />
      <span className="truncate">{team.name}</span>
    </Link>
  );
}
