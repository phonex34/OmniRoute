"use client";
import { useMemo, useState } from "react";
import TeamComboMatrix from "./TeamComboMatrix";
import TeamConnectionMatrix from "./TeamConnectionMatrix";

/** What a team's keys may use: connections, then combos. */
export default function TeamAccess({
  refreshToken,
  blocked,
}: {
  /** Changes whenever the team list was re-read. */
  refreshToken: unknown;
  blocked: boolean;
}) {
  const [connectionSaves, setConnectionSaves] = useState(0);
  // The combo table warns about combos the team's connections cannot serve, so it is
  // re-read after connections were saved too.
  const comboToken = useMemo(
    () => ({ refreshToken, connectionSaves }),
    [refreshToken, connectionSaves]
  );
  return (
    <>
      <TeamConnectionMatrix
        refreshToken={refreshToken}
        blocked={blocked}
        onSaved={() => setConnectionSaves((count) => count + 1)}
      />
      <TeamComboMatrix refreshToken={comboToken} blocked={blocked} />
    </>
  );
}
