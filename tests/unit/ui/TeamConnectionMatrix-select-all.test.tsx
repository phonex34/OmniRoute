// @vitest-environment jsdom

import React from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../src/i18n/messages/en.json";
import TeamConnectionMatrix from "../../../src/app/(dashboard)/dashboard/costs/teams/TeamConnectionMatrix";

const matrix = {
  teams: [
    {
      teamId: "team-mobile",
      name: "Mobile",
      enabled: true,
      connectionIds: ["codex-1"],
      memberCount: 1,
      driftedKeys: [],
    },
    {
      teamId: "team-dbreak",
      name: "dbreak",
      enabled: true,
      connectionIds: [],
      memberCount: 0,
      driftedKeys: [],
    },
  ],
  connections: [
    { id: "claude-1", provider: "claude", providerLabel: "claude", name: "sbu6", isActive: true },
    { id: "claude-2", provider: "claude", providerLabel: "claude", name: "shift", isActive: false },
    { id: "codex-1", provider: "codex", providerLabel: "codex", name: "duongnh", isActive: true },
    { id: "codex-2", provider: "codex", providerLabel: "codex", name: "huongdv", isActive: true },
  ],
};

let puts: Array<{ url: string; body: { enabled: boolean; connectionIds: string[] } }>;

function box(name: string) {
  return screen.getByRole("checkbox", { name }) as HTMLInputElement;
}

async function renderMatrix() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TeamConnectionMatrix refreshToken={matrix} blocked={false} />
    </NextIntlClientProvider>
  );
  await screen.findByRole("checkbox", { name: "Mobile may use every connection" });
}

async function save() {
  await userEvent.click(screen.getByRole("button", { name: /^Save access/ }));
  await waitFor(() => expect(puts.length).toBeGreaterThan(0));
}

describe("TeamConnectionMatrix bulk selection", () => {
  beforeEach(() => {
    puts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "PUT") {
          puts.push({ url, body: JSON.parse(String(init.body)) });
          return Response.json({ sync: { updated: [], unchanged: [], failed: [] } });
        }
        return Response.json(matrix);
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("ticks one provider for one team and leaves the rest as it was", async () => {
    await renderMatrix();
    expect(box("Mobile may use every codex connection").indeterminate).toBe(true);
    expect(box("Mobile may use every connection").indeterminate).toBe(true);

    await userEvent.click(box("Mobile may use every claude connection"));

    expect(box("Mobile may use sbu6").checked).toBe(true);
    expect(box("Mobile may use shift").checked).toBe(true);
    expect(box("Mobile may use huongdv").checked).toBe(false);
    expect(box("dbreak may use sbu6").checked).toBe(false);
    expect(box("Mobile may use every claude connection").checked).toBe(true);
    expect(box("Mobile may use every connection").indeterminate).toBe(true);

    await save();
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toBe("/api/teams/team-mobile/connections");
    expect([...puts[0].body.connectionIds].sort()).toEqual(["claude-1", "claude-2", "codex-1"]);
  });

  it("ticks every connection for a team", async () => {
    await renderMatrix();
    await userEvent.click(box("dbreak may use every connection"));

    expect(box("dbreak may use every connection").checked).toBe(true);
    expect(box("dbreak may use every codex connection").checked).toBe(true);
    expect(box("Mobile may use huongdv").checked).toBe(false);

    await save();
    expect(puts[0].url).toBe("/api/teams/team-dbreak/connections");
    expect([...puts[0].body.connectionIds].sort()).toEqual([
      "claude-1",
      "claude-2",
      "codex-1",
      "codex-2",
    ]);
  });

  it("clears a partly ticked provider on the second click and keeps other providers", async () => {
    await renderMatrix();
    await userEvent.click(box("Mobile may use every claude connection"));
    const codex = box("Mobile may use every codex connection");
    await userEvent.click(codex);
    expect(codex.checked).toBe(true);
    await userEvent.click(codex);

    expect(box("Mobile may use duongnh").checked).toBe(false);
    expect(box("Mobile may use huongdv").checked).toBe(false);
    expect(codex.indeterminate).toBe(false);

    await save();
    expect([...puts[0].body.connectionIds].sort()).toEqual(["claude-1", "claude-2"]);
  });
});
