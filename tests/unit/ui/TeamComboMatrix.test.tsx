// @vitest-environment jsdom

import React from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../src/i18n/messages/en.json";
import TeamComboMatrix from "../../../src/app/(dashboard)/dashboard/costs/teams/TeamComboMatrix";

const matrix = {
  teams: [
    {
      teamId: "team-dbreak",
      name: "dbreak",
      enabled: true,
      allCombos: true,
      comboIds: [],
      memberCount: 2,
      driftedKeys: [],
      unreachableComboIds: ["fable"],
    },
  ],
  combos: [
    { id: "opus", name: "pool-opus" },
    { id: "fable", name: "pool-fable" },
    { id: "sonnet", name: "pool-sonnet" },
  ],
};

let puts: Array<{ url: string; body: { allCombos: boolean; comboIds: string[] } }>;

function box(name: string) {
  return screen.getByRole("checkbox", { name }) as HTMLInputElement;
}

async function renderMatrix() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TeamComboMatrix refreshToken={matrix} blocked={false} />
    </NextIntlClientProvider>
  );
  await screen.findByRole("checkbox", { name: "dbreak may call pool-opus" });
}

async function save() {
  await userEvent.click(screen.getByRole("button", { name: /^Save access/ }));
  await waitFor(() => expect(puts).toHaveLength(1));
  expect(puts[0].url).toBe("/api/teams/team-dbreak/combos");
  return puts[0].body;
}

describe("TeamComboMatrix", () => {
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

  it("clearing one combo of 'every combo' keeps the others and drops new ones", async () => {
    await renderMatrix();
    expect(box("dbreak may call pool-fable").checked).toBe(true);
    await userEvent.click(box("dbreak may call pool-fable"));

    expect(box("dbreak may call every combo, including new ones").checked).toBe(false);
    expect(box("dbreak may call all combos listed").indeterminate).toBe(true);
    const body = await save();
    expect(body.allCombos).toBe(false);
    expect([...body.comboIds].sort()).toEqual(["opus", "sonnet"]);
  });

  it("clears the whole list, then allows every combo again without a pending change", async () => {
    await renderMatrix();
    await userEvent.click(box("dbreak may call all combos listed"));
    expect(box("dbreak may call pool-opus").checked).toBe(false);
    await userEvent.click(box("dbreak may call every combo, including new ones"));
    expect(box("dbreak may call pool-opus").checked).toBe(true);
    expect(
      (screen.getByRole("button", { name: /^Save access/ }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("warns only about a ticked combo the team cannot reach", async () => {
    await renderMatrix();
    const warning = /pinned to an account dbreak may not use/;
    expect(screen.getAllByRole("img", { name: warning })).toHaveLength(1);
    await userEvent.click(box("dbreak may call pool-fable"));
    expect(screen.queryByRole("img", { name: warning })).toBeNull();
  });
});
