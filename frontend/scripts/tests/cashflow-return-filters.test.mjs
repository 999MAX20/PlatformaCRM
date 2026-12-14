import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryRouter } from "react-router";
import { cashflowSearch, readCashflowSearch } from "../../src/features/analytics/cashflowSearch.ts";

const day = "2026-12-13";
const selected = { start: day, end: day, branch: "6", group_by: "day" };
const facts = [
  [28, "2026-12-12", "6", 40000], [29, day, "8", 30000],
  [31, day, "6", 35000], [32, day, "6", 30000], [35, day, "6", 25000],
  [37, day, "6", 25000], [38, day, "6", -10000], [39, day, "6", -5000],
];

function syntheticReport({ start, end, branch }) {
  const rows = facts.filter(([, date, site]) => date >= start && date <= end && (!branch || site === branch));
  return { ids: rows.map(([id]) => id), net: rows.reduce((total, row) => total + row[3], 0) };
}

test("FP13-A-FILTER-01: Back from expense, refund and receipt restores the applied cashflow slice", async t => {
  const router = createMemoryRouter([{ path: "*" }], {
    initialEntries: ["/app/analytics?tab=finance", "/app/finance/cashflow"],
  });
  t.after(() => router.dispose());
  const current = () => new URLSearchParams(router.state.location.search);
  const original = syntheticReport(selected);
  assert.deepEqual(original, { ids: [31, 32, 35, 37, 38, 39], net: 100000 });
  assert.equal(syntheticReport({ start: "2026-11-14", end: day }).net, 170000);

  const search = cashflowSearch(current(), selected);
  await router.navigate({ search: search.toString() }, { replace: true });
  for (const source of [
    "/app/finance/expenses/drafts?expense=3",
    "/app/payments?client=9&payment=21",
    "/app/payments?client=9&payment=16",
  ]) {
    await router.navigate(source);
    await router.navigate(-1);
    assert.equal(router.state.location.pathname, "/app/finance/cashflow");
    assert.deepEqual(Object.fromEntries(current()), selected);
    const restored = readCashflowSearch(current());
    assert.equal(restored.group_by, "day");
    assert.deepEqual(syntheticReport(restored), original);
  }
  await router.navigate(-1);
  assert.equal(router.state.location.pathname, "/app/analytics");
});

test("explicit reports preserve all applied filters and remove cleared values without changing the Today URL", () => {
  const today = new URLSearchParams("period=today&branch=6");
  const range = { ...selected, start: "2026-12-01", branch: "unassigned", group_by: "week",
    method: "transfer", doctor_id: "12", registrar_id: "15" };
  const search = cashflowSearch(today, range);
  assert.equal(today.toString(), "period=today&branch=6");
  assert.deepEqual(Object.fromEntries(search), range);
  assert.deepEqual(readCashflowSearch(search), range);
  const cleared = cashflowSearch(search, { start: day, end: day, group_by: "day" });
  assert.deepEqual(Object.fromEntries(cleared), { start: day, end: day, group_by: "day" });
});

test("old date links default to day and discard unknown options and invalid identifiers", () => {
  const query = new URLSearchParams({ start: day, end: day, branch: "0", group_by: "year",
    method: "none", doctor_id: "-1", registrar_id: "invalid" });
  assert.deepEqual(readCashflowSearch(query), { start: day, end: day, group_by: "day",
    method: undefined, branch: undefined, doctor_id: undefined, registrar_id: undefined });
});
