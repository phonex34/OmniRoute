import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import type { TeamComboMatrix } from "../../src/lib/db/teamCombos.ts";

const TEST_DATA_DIR = fs.mkdtempSync(join(os.tmpdir(), "omniroute-team-combo-scope-"));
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
process.env.API_KEY_SECRET = "team-combo-test-secret";
process.env.JWT_SECRET = "team-combo-test-jwt-secret";
process.env.INITIAL_PASSWORD = "team-combo-test-password";

// Dynamic on purpose: static imports are hoisted above the env setup, and the DB modules
// read DATA_DIR and the secrets when they load.
const core = await import("../../src/lib/db/core.ts");
const settings = await import("../../src/lib/db/settings.ts");
const apiKeys = await import("../../src/lib/db/apiKeys.ts");
const providers = await import("../../src/lib/db/providers.ts");
const teams = await import("../../src/lib/db/teams.ts");
const scopeDb = await import("../../src/lib/db/teamConnections.ts");
const combosDb = await import("../../src/lib/db/combos.ts");
const { isComboNameAllowedForKey } = await import("../../src/shared/utils/apiKeyPolicy.ts");
const teamMembersRoute = await import("../../src/app/api/teams/[id]/members/route.ts");
const teamComboRoute = await import("../../src/app/api/teams/[id]/combos/route.ts");
const teamMatrixRoute = await import("../../src/app/api/teams/combos/route.ts");

interface Fixture {
  adminKey: string;
  teamId: string;
  memberId: string;
  memberKey: string;
  comboIds: string[];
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

async function createCombo(name: string, steps: Array<Record<string, unknown>>): Promise<string> {
  const combo = await combosDb.createCombo({ name, strategy: "priority", models: steps });
  return String(combo.id);
}

const modelStep = { kind: "model", model: "openai/gpt-4o", providerId: "openai", weight: 0 };

async function setup(): Promise<Fixture> {
  await resetStorage();
  const admin = (await apiKeys.createApiKey("scope admin", "machine-scope-admin", ["manage"])) as {
    key: string;
  };
  const member = (await apiKeys.createApiKey("member", "machine-member")) as {
    id: string;
    key: string;
  };
  const team = teams.createTeam({ name: "dbreak" });
  // Started in the past: a binding cannot end in the millisecond it began.
  teams.assignApiKeyBillingTeam(member.id, team.id, "2026-01-01T00:00:00.000Z");
  return {
    adminKey: admin.key,
    teamId: team.id,
    memberId: member.id,
    memberKey: member.key,
    comboIds: [
      await createCombo("pool-opus", [modelStep]),
      await createCombo("pool-fable", [modelStep]),
    ],
  };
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

function putCombos(fixture: Fixture, body: unknown): Promise<Response> {
  return teamComboRoute.PUT(
    request(fixture.adminKey, `/api/teams/${fixture.teamId}/combos`, "PUT", body),
    params(fixture.teamId)
  );
}

/** What the request path decides, read through the same cached metadata. */
async function mayCall(fixture: Fixture, combo: string): Promise<boolean> {
  const metadata = await apiKeys.getApiKeyMetadata(fixture.memberKey);
  return isComboNameAllowedForKey(metadata?.allowedCombos, combo);
}

async function readMatrixTeam(fixture: Fixture) {
  const response = await teamMatrixRoute.GET(request(fixture.adminKey, "/api/teams/combos"));
  assert.equal(response.status, 200);
  const matrix = (await response.json()) as TeamComboMatrix;
  return { matrix, team: matrix.teams[0] };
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

test("a managing team limits its member keys to the ticked combos", async () => {
  const fixture = await setup();
  const [opus] = fixture.comboIds;
  assert.equal(await mayCall(fixture, "pool-fable"), true);

  const response = await putCombos(fixture, { enabled: true, allCombos: false, comboIds: [opus] });
  assert.equal(response.status, 200);
  assert.equal(await mayCall(fixture, "pool-opus"), true);
  assert.equal(await mayCall(fixture, "pool-fable"), false);
});

test("switching a new team on blocks nothing, and combos made later are allowed", async () => {
  const fixture = await setup();
  assert.equal((await putCombos(fixture, { enabled: true })).status, 200);
  await createCombo("pool-later", [modelStep]);
  assert.equal(await mayCall(fixture, "pool-opus"), true);
  assert.equal(await mayCall(fixture, "pool-later"), true);
});

test("a managing team with no combo ticked blocks every combo", async () => {
  const fixture = await setup();
  await putCombos(fixture, { enabled: true, allCombos: false, comboIds: [] });
  assert.equal(await mayCall(fixture, "pool-opus"), false);
});

test("a team that is not managing leaves its keys alone", async () => {
  const fixture = await setup();
  await putCombos(fixture, { enabled: false, allCombos: false, comboIds: [] });
  assert.equal(await mayCall(fixture, "pool-opus"), true);
});

test("a key gets the combo list when assigned and keeps it when it leaves", async () => {
  const fixture = await setup();
  teams.unassignApiKeyBillingTeam(fixture.memberId);
  await putCombos(fixture, { enabled: true, allCombos: false, comboIds: [fixture.comboIds[0]] });
  assert.equal(await mayCall(fixture, "pool-fable"), true);

  const pathname = `/api/teams/${fixture.teamId}/members`;
  const assigned = await teamMembersRoute.PUT(
    request(fixture.adminKey, pathname, "PUT", { apiKeyId: fixture.memberId }),
    params(fixture.teamId)
  );
  assert.equal(assigned.status, 200);
  assert.equal(await mayCall(fixture, "pool-fable"), false);

  core
    .getDbInstance()
    .prepare("UPDATE api_key_billing_team_history SET valid_from = ? WHERE valid_to IS NULL")
    .run(new Date(Date.now() - 1000).toISOString());
  const removed = await teamMembersRoute.DELETE(
    request(fixture.adminKey, `${pathname}?apiKeyId=${fixture.memberId}`, "DELETE"),
    params(fixture.teamId)
  );
  assert.equal(removed.status, 200);
  assert.equal(await mayCall(fixture, "pool-opus"), true);
  assert.equal(await mayCall(fixture, "pool-fable"), false);
});

test("renaming a combo keeps it allowed and gives the old name no access", async () => {
  const fixture = await setup();
  const [opus] = fixture.comboIds;
  await putCombos(fixture, { enabled: true, allCombos: false, comboIds: [opus] });
  assert.equal(await mayCall(fixture, "pool-opus"), true);

  await combosDb.updateCombo(opus, { name: "pool-opus-2" });
  assert.equal(await mayCall(fixture, "pool-opus-2"), true);
  assert.equal(await mayCall(fixture, "pool-opus"), false);
  assert.deepEqual((await readMatrixTeam(fixture)).team.driftedKeys, []);
});

test("a rename is undone as a whole when one member key cannot be written", async () => {
  const fixture = await setup();
  const [opus] = fixture.comboIds;
  const second = (await apiKeys.createApiKey("second", "machine-second")) as { id: string };
  teams.assignApiKeyBillingTeam(second.id, fixture.teamId);
  await putCombos(fixture, { enabled: true, allCombos: false, comboIds: [opus] });
  const db = core.getDbInstance();
  const storedRules = () =>
    db
      .prepare("SELECT allowed_combos FROM api_keys WHERE id IN (?, ?)")
      .all(fixture.memberId, second.id)
      .map((row) => (row as { allowed_combos: string }).allowed_combos);
  // Refuse the second write, whichever key it is, so one key is already rewritten.
  db.exec(
    `CREATE TABLE rename_writes (n INTEGER);
     CREATE TRIGGER refuse_second_write BEFORE UPDATE OF allowed_combos ON api_keys
       BEGIN
         INSERT INTO rename_writes VALUES (1);
         SELECT RAISE(ABORT, 'write refused') WHERE (SELECT COUNT(*) FROM rename_writes) > 1;
       END`
  );

  await assert.rejects(combosDb.updateCombo(opus, { name: "pool-opus-2" }), /write refused/);
  assert.equal((await combosDb.getComboById(opus))?.name, "pool-opus");
  assert.deepEqual(storedRules(), ['["pool-opus"]', '["pool-opus"]']);

  db.exec("DROP TRIGGER refuse_second_write");
  await combosDb.updateCombo(opus, { name: "pool-opus-2" });
  assert.deepEqual(storedRules(), ['["pool-opus-2"]', '["pool-opus-2"]']);
  assert.equal(await mayCall(fixture, "pool-opus-2"), true);
});

test("a deleted combo leaves the team list, and its last combo leaves none", async () => {
  const fixture = await setup();
  const [opus] = fixture.comboIds;
  await putCombos(fixture, { enabled: true, allCombos: false, comboIds: [opus] });
  await combosDb.deleteCombo(opus);
  await createCombo("pool-opus", [modelStep]);

  const { team } = await readMatrixTeam(fixture);
  assert.deepEqual(team.comboIds, []);
  assert.deepEqual(team.driftedKeys, []);
  assert.equal(await mayCall(fixture, "pool-opus"), false);
});

test("a key edited by hand is reported and restored by saving again", async () => {
  const fixture = await setup();
  const [opus] = fixture.comboIds;
  await putCombos(fixture, { enabled: true, allCombos: false, comboIds: [opus] });
  await apiKeys.updateApiKeyPermissions(fixture.memberId, { allowedCombos: ["combo/pool-opus"] });
  assert.deepEqual((await readMatrixTeam(fixture)).team.driftedKeys, []);

  await apiKeys.updateApiKeyPermissions(fixture.memberId, { allowedCombos: ["combo/*"] });
  assert.deepEqual(
    (await readMatrixTeam(fixture)).team.driftedKeys.map((key) => key.apiKeyId),
    [fixture.memberId]
  );
  await putCombos(fixture, { enabled: true });
  assert.equal(await mayCall(fixture, "pool-fable"), false);
});

test("the matrix flags combos pinned only to accounts outside the team", async () => {
  const fixture = await setup();
  const own = await createConnection("own");
  const foreign = await createConnection("foreign");
  const pin = (connectionId: string) => ({ ...modelStep, connectionId });
  const outside = await createCombo("outside", [pin(foreign)]);
  await createCombo("mixed", [pin(foreign), pin(own)]);
  await createCombo("floating", [pin(foreign), modelStep]);
  const nested = await createCombo("nested", [
    { kind: "combo-ref", comboName: "outside", weight: 0 },
  ]);
  await createCombo("hidden", [pin(foreign)]).then((id) =>
    combosDb.updateCombo(id, { isHidden: true })
  );

  assert.deepEqual((await readMatrixTeam(fixture)).team.unreachableComboIds, []);
  scopeDb.setTeamConnectionScope(fixture.teamId, { enabled: true, connectionIds: [own] });
  const { matrix, team } = await readMatrixTeam(fixture);
  assert.deepEqual([...team.unreachableComboIds].sort(), [outside, nested].sort());
  assert.ok(!matrix.combos.some((combo) => combo.name === "hidden"));
});

test("combo scope routes refuse bad input and missing credentials", async () => {
  const fixture = await setup();
  assert.equal((await putCombos(fixture, { comboIds: ["missing"] })).status, 400);
  assert.equal((await putCombos(fixture, {})).status, 400);
  const anonymous = new Request(`http://localhost/api/teams/${fixture.teamId}/combos`);
  assert.equal((await teamComboRoute.GET(anonymous, params(fixture.teamId))).status, 401);
  assert.equal((await teamMatrixRoute.GET(anonymous)).status, 401);
});
