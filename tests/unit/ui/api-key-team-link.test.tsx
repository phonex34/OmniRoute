// @vitest-environment jsdom

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../src/i18n/messages/en.json";
import {
  ApiKeyTeamLink,
  useApiKeyTeams,
} from "../../../src/app/(dashboard)/dashboard/api-manager/components/apiKeyTeams";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

function KeyList({ ids }: { ids: string[] }) {
  const teams = useApiKeyTeams();
  return (
    <ul>
      {ids.map((id) => (
        <li key={id} data-testid={id}>
          {teams[id] && <ApiKeyTeamLink team={teams[id]} />}
        </li>
      ))}
    </ul>
  );
}

function renderKeyList(response: () => Promise<Response>) {
  const fetchMock = vi.fn(response);
  vi.stubGlobal("fetch", fetchMock);
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <KeyList ids={["key-mobile", "key-free"]} />
    </NextIntlClientProvider>
  );
  return fetchMock;
}

describe("API key team link", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("links a key to its team and shows nothing for a key without one", async () => {
    const fetchMock = renderKeyList(async () =>
      Response.json({
        teams: [],
        keyOptions: [
          { id: "key-mobile", name: "duongnh", teamId: "team a/1", teamName: "Mobile" },
          { id: "key-free", name: "kiennt", teamId: null, teamName: null },
        ],
      })
    );

    const link = await screen.findByRole("link", { name: "Mobile" });
    expect(link.getAttribute("href")).toBe("/dashboard/costs/teams?team=team%20a%2F1");
    expect(screen.getByTestId("key-free").querySelector("a")).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/teams?includeKeyOptions=true");
  });

  it("shows no team when the team list is refused", async () => {
    const fetchMock = renderKeyList(async () => new Response("{}", { status: 403 }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
