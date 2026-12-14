import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Clinical permissions are edited through the same team API as all other
// employee actions. Reception duty remains a separate operational command.
function load(file, apiClient) {
  const exports = {};
  const source = fs.readFileSync(new URL("../../src/api/" + file + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  vm.runInNewContext(outputText, { exports, require: name => {
    if (file === "team" && name === "./crud") return {};
    assert.equal(name, "./client");
    return { apiClient, unwrapList: data => data.results };
  } });
  return exports;
}

test("catalog and team reads carry current permissions without a medical role lookup", async () => {
  const calls = [];
  const { teamApi } = load("team", { get: async (url, config) => {
    calls.push(url);
    if (url === "/api/team/permissions/catalog/") {
      return { data: { dental_actions: [{ resource: "medical_records", action: "update", positions: ["doctor", "assistant"] }] } };
    }
    assert.equal(config.params.business, 8);
    return { data: { results: [{ id: 12, revision: calls.length }] } };
  } });
  assert.deepEqual((await teamApi.catalog()).dental_actions[0].positions, ["doctor", "assistant"]);
  assert.notEqual((await teamApi.members(8))[0].revision, (await teamApi.members(8))[0].revision);
  await teamApi.invitations(8);
  assert.deepEqual(calls, ["/api/team/permissions/catalog/", "/api/team/members/", "/api/team/members/", "/api/team/invitations/"]);
});

test("invitation, single-employee edits and revocation preserve the explicit scopes and expected revision", async () => {
  const calls = [];
  const result = { id: 12, staff_position: "doctor" };
  const { teamApi } = load("team", { post: async (...args) => { calls.push(args); return { data: result }; } });
  const cells = [{ resource: "medical_records", action: "view", scope: "own" }];
  const colleagueAccess = [{ member_id: 9, appointments: false, payments: false, medical_records: true }];
  const payload = { business: 8, email: "employee@dental.example", delivery_channel: "manual",
    staff_position: "doctor", access_cells: cells, colleague_access: colleagueAccess,
    branch_access: { branch_ids: [2], all_branches: false } };
  await teamApi.createInvitation(payload);
  assert.deepEqual(calls[0], ["/api/team/invitations/", payload]);
  const updatedAt = "2026-12-13T08:30:00Z";
  assert.equal(await teamApi.updateIndividualAccess({ id: 12, updatedAt, cells, position: "doctor",
    colleagueAccess, useEmployeeBranches: true }), result);
  assert.equal(calls[1][0], "/api/team/members/12/individual-access/");
  assert.deepEqual(structuredClone(calls[1][1]), { expected_updated_at: updatedAt, cells,
    staff_position: "doctor", colleague_access: colleagueAccess, use_employee_branches: true });
  const revoke = [{ ...cells[0], scope: "none" }];
  await teamApi.updateIndividualAccess({ id: 12, updatedAt, cells: revoke });
  assert.equal(calls[2][0], calls[1][0]);
  assert.equal(calls[2][1].cells, revoke);
  assert.equal(calls[2][1].use_employee_branches, undefined);
  assert.equal(calls.length, 3);
});

test("reception duty preserves branch, paging, cancellation and the caller retry key without granting access", async () => {
  const calls = [];
  const { medicalReceptionDutyApi: duty } = load("medicalReceptionDuty", {
    get: async (...args) => { calls.push(args); return { data: { results: [] } }; },
    post: async (...args) => { calls.push(args); return { data: { revision: 4 } }; },
  });
  const signal = new AbortController().signal;
  const scope = { business_id: 8, branch_id: 2, after_id: 5, kind: "members" };
  await duty.read(scope, signal);
  assert.equal(calls[0][0], "/api/medical/reception-duty/");
  assert.equal(calls[0][1].params, scope);
  assert.equal(calls[0][1].signal, signal);
  const schedule = { business_id: 8, branch_id: 2, expected_revision: 3, lead_id: 12,
    deputy_id: null, lead_available: true, reason: "Смена", starts_at: "2026-12-13T05:00:00Z", ends_at: "2026-12-13T13:00:00Z" };
  assert.equal((await duty.save(schedule, "caller-key")).revision, 4);
  assert.equal(calls[1][0], calls[0][0]);
  assert.equal(calls[1][1], schedule);
  assert.equal(calls[1][2].headers["Idempotency-Key"], "caller-key");
  assert.equal(calls.length, 2);
});

test("the patient card reads its own allowed branches without requesting the calendar", async () => {
  const signal = new AbortController().signal;
  const { medicalPatientsApi } = load("medicalPatients", { get: async (url, config) => {
    assert.equal(url, "/api/medical/patients/card-branches/");
    assert.equal(config.signal, signal);
    assert.equal(config.params.business_id, 8);
    return { data: { branches: [{ id: 2, name: "Центральный" }] } };
  } });
  assert.deepEqual(await medicalPatientsApi.cardBranches(8, signal), [{ id: 2, name: "Центральный" }]);
});

test("denial, stale state and outages propagate without automatic permission retries", async () => {
  const calls = [];
  let failure;
  const { teamApi } = load("team", { post: async (url) => { calls.push(url); throw failure; } });
  for (const status of [403, 409, 503]) {
    failure = { response: { status } };
    await assert.rejects(teamApi.updateIndividualAccess({ id: 12, updatedAt: "2026-12-13T08:30:00Z",
      cells: [{ resource: "medical_records", action: "view", scope: "none" }] }), cause => cause === failure);
  }
  assert.deepEqual(calls, Array(3).fill("/api/team/members/12/individual-access/"));
});
