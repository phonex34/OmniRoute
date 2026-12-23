import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";

const TEST_DATA_DIR = fs.mkdtempSync(join(os.tmpdir(), "omniroute-team-scope-"));
const ORIGINAL_ENV = {
  DATA_DIR: process.env.DATA_DIR,
  DISABLE_SQLITE_AUTO_BACKUP: process.env.DISABLE_SQLITE_AUTO_BACKUP,
  OMNIROUTE_DISABLE_REDIS_AUTH_CACHE: process.env.OMNIROUTE_DISABLE_REDIS_AUTH_CACHE,
  API_KEY_SECRET: process.env.API_KEY_SECRET,
  JWT_SECRET: process.env.JWT_SECRET,
  INITIAL_PASSWORD: process.env.INITIAL_PASSWORD,
};

process.env.DATA_DIR = TEST_DATA_DIR;
process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";
process.env.OMNIROUTE_DISABLE_REDIS_AUTH_CACHE = "1";
process.env.API_KEY_SECRET = "team-scope-test-secret";
process.env.JWT_SECRET = "team-scope-test-jwt-secret";
process.env.INITIAL_PASSWORD = "team-scope-test-password";

// Dynamic on purpose: static imports are hoisted above the env setup, and the DB modules
// read DATA_DIR and the secrets when they load.
const core = await import("../../src/lib/db/core.ts");
const settings = await import("../../src/lib/db/settings.ts");
const apiKeys = await import("../../src/lib/db/apiKeys.ts");
const providers = await import("../../src/lib/db/providers.ts");
const teams = await import("../../src/lib/db/teams.ts");
const scopeDb = await import("../../src/lib/db/teamConnections.ts");
const teamDetailRoute = await import("../../src/app/api/teams/[id]/route.ts");
const teamMembersRoute = await import("../../src/app/api/teams/[id]/members/route.ts");
const teamScopeRoute = await import("../../src/app/api/teams/[id]/connections/route.ts");
const teamMatrixRoute = await import("../../src/app/api/teams/connections/route.ts");

const { TEAM_SCOPE_NO_CONNECTION_ID } = scopeDb;

interface Fixture {
  adminKey: string;
  team: { id: string };
  connectionIds: string[];
}

async function resetStorage(): Promise<void> {
  core.resetDbInstance();
  apiKeys.resetApiKeyState();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
  await settings.updateSettings({ requireLogin: false });
}

async function createConnection(name: string): Promise<string> {
  const created = (await providers.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    apiKey: `sk-${name}`,
    name,
    isActive: true,
    priority: 1,
  })) as { id: string };
  return created.id;
}

async function createMember(name: string): Promise<string> {
  const key = (await apiKeys.createApiKey(name, `machine-${name}`)) as { id: string };
  return key.id;
}

async function setup(connectionCount = 3): Promise<Fixture> {
  await resetStorage();
  const admin = (await apiKeys.createApiKey("scope admin", "machine-scope-admin", ["manage"])) as {
    key: string;
  };
  const connectionIds: string[] = [];
  for (let index = 0; index < connectionCount; index++) {
    connectionIds.push(await createConnection(`conn-${index}`));
  }
  return { adminKey: admin.key, team: teams.createTeam({ name: "Mobile" }), connectionIds };
}

function request(adminKey: string, pathname: string, method = "GET", body?: unknown): Request {
  const headers = new Headers({ authorization: `Bearer ${adminKey}` });
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`http://localhost${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function putScope(fixture: Fixture, body: unknown, teamId = fixture.team.id): Promise<Response> {
  return teamScopeRoute.PUT(
    request(fixture.adminKey, `/api/teams/${teamId}/connections`, "PUT", body),
    params(teamId)
  );
}

function keyLists(keyId: string): { allowed: string[]; preferred: string[] } {
  const row = core
    .getDbInstance()
    .prepare("SELECT allowed_connections, preferred_connections FROM api_keys WHERE id = ?")
    .get(keyId) as { allowed_connections: string | null; preferred_connections: string | null };
  return {
    allowed: JSON.parse(row.allowed_connections || "[]") as string[],
    preferred: JSON.parse(row.preferred_connections || "[]") as string[],
  };
}

test.after(() => {
  core.resetDbInstance();
  apiKeys.resetApiKeyState();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  for (const [name, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("a managing team writes its connections to member keys and to no other key", async () => {
  const fixture = await setup();
  const [first, second] = fixture.connectionIds;
  const member = await createMember("member");
  const outsider = await createMember("outsider");
  teams.assignApiKeyBillingTeam(member, fixture.team.id);

  const response = await putScope(fixture, { enabled: true, connectionIds: [first, second] });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { sync: { updated: string[] } };
  assert.deepEqual(body.sync.updated, [member]);
  assert.deepEqual(keyLists(member).allowed.sort(), [first, second].sort());
  assert.deepEqual(keyLists(outsider).allowed, []);
});

test("a key assigned to a managing team gets the team's connections at once", async () => {
  const fixture = await setup();
  const [first] = fixture.connectionIds;
  await putScope(fixture, { enabled: true, connectionIds: [first] });
  const member = await createMember("late-member");

  const response = await teamMembersRoute.PUT(
    request(fixture.adminKey, `/api/teams/${fixture.team.id}/members`, "PUT", {
      apiKeyId: member,
    }),
    params(fixture.team.id)
  );
  assert.equal(response.status, 200);
  assert.deepEqual(keyLists(member).allowed, [first]);
});

test("a managing team with no connection leaves its keys with none, never with all", async () => {
  const fixture = await setup();
  const member = await createMember("member");
  teams.assignApiKeyBillingTeam(member, fixture.team.id);

  assert.equal((await putScope(fixture, { enabled: true, connectionIds: [] })).status, 200);
  // An empty allowlist is read as "every connection" by the request path.
  assert.deepEqual(keyLists(member).allowed, [TEAM_SCOPE_NO_CONNECTION_ID]);
  assert.ok(!fixture.connectionIds.includes(TEAM_SCOPE_NO_CONNECTION_ID));
});

test("a team that is not managing leaves member keys as they are", async () => {
  const fixture = await setup();
  const [first, second] = fixture.connectionIds;
  const member = await createMember("member");
  await apiKeys.updateApiKeyPermissions(member, { allowedConnections: [second] });
  teams.assignApiKeyBillingTeam(member, fixture.team.id);

  const response = await putScope(fixture, { enabled: false, connectionIds: [first] });
  assert.equal(response.status, 200);
  assert.deepEqual(keyLists(member).allowed, [second]);
});

test("preferred connections outside the team's list are dropped with the sync", async () => {
  const fixture = await setup();
  const [first, second, third] = fixture.connectionIds;
  const member = await createMember("member");
  await apiKeys.updateApiKeyPermissions(member, {
    allowedConnections: [first, second, third],
    preferredConnections: [third, first],
  });
  teams.assignApiKeyBillingTeam(member, fixture.team.id);

  await putScope(fixture, { enabled: true, connectionIds: [first, second] });
  assert.deepEqual(keyLists(member).preferred, [first]);
});

test("removing a key keeps its connections unless access is revoked", async () => {
  const fixture = await setup();
  const [first] = fixture.connectionIds;
  const kept = await createMember("kept");
  const revoked = await createMember("revoked");
  teams.assignApiKeyBillingTeam(kept, fixture.team.id);
  teams.assignApiKeyBillingTeam(revoked, fixture.team.id);
  await putScope(fixture, { enabled: true, connectionIds: [first] });

  const remove = (keyId: string, query: string) =>
    teamMembersRoute.DELETE(
      request(
        fixture.adminKey,
        `/api/teams/${fixture.team.id}/members?apiKeyId=${keyId}${query}`,
        "DELETE"
      ),
      params(fixture.team.id)
    );
  assert.equal((await remove(kept, "")).status, 200);
  assert.equal((await remove(revoked, "&access=revoke")).status, 200);

  assert.deepEqual(keyLists(kept).allowed, [first]);
  assert.deepEqual(keyLists(revoked).allowed, [TEAM_SCOPE_NO_CONNECTION_ID]);
  assert.equal(teams.getActiveBillingTeamForApiKey(kept), null);
});

test("an unknown access choice is refused before the key leaves the team", async () => {
  const fixture = await setup();
  const member = await createMember("member");
  teams.assignApiKeyBillingTeam(member, fixture.team.id);

  const response = await teamMembersRoute.DELETE(
    request(
      fixture.adminKey,
      `/api/teams/${fixture.team.id}/members?apiKeyId=${member}&access=drop`,
      "DELETE"
    ),
    params(fixture.team.id)
  );
  assert.equal(response.status, 400);
  assert.equal(teams.getActiveBillingTeamForApiKey(member)?.id, fixture.team.id);
});

test("archiving a team keeps member connections, or revokes them when asked", async () => {
  const fixture = await setup();
  const [first] = fixture.connectionIds;
  const keptTeam = fixture.team;
  const revokedTeam = teams.createTeam({ name: "Dbreak" });
  const kept = await createMember("kept");
  const revoked = await createMember("revoked");
  teams.assignApiKeyBillingTeam(kept, keptTeam.id);
  teams.assignApiKeyBillingTeam(revoked, revokedTeam.id);
  await putScope(fixture, { enabled: true, connectionIds: [first] });
  await putScope(fixture, { enabled: true, connectionIds: [first] }, revokedTeam.id);

  const archive = (teamId: string, query: string) =>
    teamDetailRoute.DELETE(
      request(fixture.adminKey, `/api/teams/${teamId}${query}`, "DELETE"),
      params(teamId)
    );
  assert.equal((await archive(keptTeam.id, "")).status, 200);
  assert.equal((await archive(revokedTeam.id, "?access=revoke")).status, 200);

  assert.deepEqual(keyLists(kept).allowed, [first]);
  assert.deepEqual(keyLists(revoked).allowed, [TEAM_SCOPE_NO_CONNECTION_ID]);
});

test("an archived team's scope can no longer be changed", async () => {
  const fixture = await setup();
  teams.archiveTeam(fixture.team.id);
  const response = await putScope(fixture, { enabled: true, connectionIds: [] });
  assert.equal(response.status, 409);
});

test("a connection that does not exist is refused and nothing is stored", async () => {
  const fixture = await setup();
  const [first] = fixture.connectionIds;
  await putScope(fixture, { enabled: true, connectionIds: [first] });

  const response = await putScope(fixture, {
    connectionIds: [first, "11111111-1111-4111-8111-111111111111"],
  });
  assert.equal(response.status, 400);
  assert.deepEqual(scopeDb.getTeamConnectionScope(fixture.team.id)?.connectionIds, [first]);
});

test("a deleted connection drops out of the scope without emptying the key's list", async () => {
  const fixture = await setup();
  const [first] = fixture.connectionIds;
  const member = await createMember("member");
  teams.assignApiKeyBillingTeam(member, fixture.team.id);
  await putScope(fixture, { enabled: true, connectionIds: [first] });

  core.getDbInstance().prepare("DELETE FROM provider_connections WHERE id = ?").run(first);
  assert.deepEqual(scopeDb.getTeamConnectionScope(fixture.team.id)?.connectionIds, []);

  // Re-sending the stored scope is the sync action; the key must not end up unrestricted.
  await putScope(fixture, { enabled: true });
  assert.deepEqual(keyLists(member).allowed, [TEAM_SCOPE_NO_CONNECTION_ID]);
});

test("the matrix reports keys that drifted and a sync brings them back", async () => {
  const fixture = await setup();
  const [first, second] = fixture.connectionIds;
  const member = await createMember("member");
  teams.assignApiKeyBillingTeam(member, fixture.team.id);
  await putScope(fixture, { enabled: true, connectionIds: [first] });
  await apiKeys.updateApiKeyPermissions(member, { allowedConnections: [first, second] });

  const matrixResponse = await teamMatrixRoute.GET(
    request(fixture.adminKey, "/api/teams/connections")
  );
  assert.equal(matrixResponse.status, 200);
  const matrix = (await matrixResponse.json()) as {
    teams: Array<{ teamId: string; memberCount: number; driftedKeys: Array<{ apiKeyId: string }> }>;
    connections: Array<{ id: string }>;
  };
  const team = matrix.teams.find((entry) => entry.teamId === fixture.team.id);
  assert.equal(team?.memberCount, 1);
  assert.deepEqual(
    team?.driftedKeys.map((key) => key.apiKeyId),
    [member]
  );
  assert.equal(matrix.connections.length, fixture.connectionIds.length);

  await putScope(fixture, { enabled: true });
  assert.deepEqual(keyLists(member).allowed, [first]);
});

test("a key that cannot be written is reported without leaking the raw error", async () => {
  const fixture = await setup();
  const [first] = fixture.connectionIds;
  const broken = await createMember("broken");
  const healthy = await createMember("healthy");
  teams.assignApiKeyBillingTeam(broken, fixture.team.id);
  teams.assignApiKeyBillingTeam(healthy, fixture.team.id);
  core.getDbInstance().exec(
    `CREATE TRIGGER refuse_broken_key BEFORE UPDATE ON api_keys WHEN NEW.id = '${broken}'
       BEGIN SELECT RAISE(ABORT, 'write refused at /srv/omniroute/private/storage.sqlite'); END`
  );

  const response = await putScope(fixture, { enabled: true, connectionIds: [first] });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    sync: { updated: string[]; failed: Array<{ apiKeyId: string; message: string }> };
  };
  assert.deepEqual(body.sync.updated, [healthy]);
  assert.deepEqual(
    body.sync.failed.map((entry) => entry.apiKeyId),
    [broken]
  );
  assert.ok(body.sync.failed[0].message.length > 0);
  assert.doesNotMatch(JSON.stringify(body), /\/srv\/omniroute|storage\.sqlite/);
  assert.deepEqual(keyLists(broken).allowed, []);
  assert.deepEqual(keyLists(healthy).allowed, [first]);
});

test("team connection routes refuse a request without management credentials", async () => {
  const fixture = await setup();
  const anonymous = new Request(`http://localhost/api/teams/${fixture.team.id}/connections`);
  assert.equal((await teamScopeRoute.GET(anonymous, params(fixture.team.id))).status, 401);
  assert.equal(
    (await teamMatrixRoute.GET(new Request("http://localhost/api/teams/connections"))).status,
    401
  );
});
