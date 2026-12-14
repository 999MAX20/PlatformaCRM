import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

import {
  comparison, decimal, financeDateFormat, financeReadOptions, financeRoutes, movementSource, orderedRows, outflow, overviewOutflow,
  periodForGroup, periodLabel, presetDates, previousPeriod, reportForCash, signedAmount, tiyn,
} from "../../src/features/analytics/finance/financeModel.ts";

const range = { start: "2024-02-21", end: "2024-03-03", branch: "23" };
const query = url => Object.fromEntries(new URL(url, "https://example.test").searchParams);

test("reapplying the same report immediately checks access instead of reusing a five-minute cache", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 300_000 } } });
  const queryKey = ["cashflow", 9, 3, range];
  const denied = Object.assign(new Error("Denied"), { status: 403 });
  let requests = 0;
  const options = { queryKey, ...financeReadOptions, queryFn: async () => {
    requests++;
    if (requests === 1) return { amount: "13200.00" };
    throw denied;
  } };
  const original = new QueryObserver(client, options);
  const unsubscribe = original.subscribe(() => {});
  await client.fetchQuery(options);
  assert.equal(original.getCurrentResult().data.amount, "13200.00");
  unsubscribe();

  // The canonical URL now includes group_by, but the resolved query is identical.
  const refreshed = new QueryObserver(client, options);
  const release = refreshed.subscribe(() => {});
  try {
    assert.equal(requests, 2);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(refreshed.getCurrentResult().isSuccess, false);
    assert.equal(refreshed.getCurrentResult().error, denied);
  } finally {
    release();
    client.clear();
  }
});

test("finance destinations translate a period into the correct scope for each register", () => {
  const route = financeRoutes(range);
  assert.deepEqual(query(route.shifts), { branch_id: "23" });
  assert.deepEqual(query(route.today), { period: "today", ...range });
  for (const key of ["overview", "cashflow", "reconcile", "costs", "journal", "profit"]) {
    assert.deepEqual(query(route[key]), range);
  }
  assert.deepEqual(query(route.debts), { as_of: range.end, branch: "23" });
  assert.deepEqual(query(route.advances), { as_of: range.end, start: range.start, branch: "23" });
  assert.deepEqual(query(route.sources), { start: range.start, end: range.end });
  const none = financeRoutes({ ...range, branch: "unassigned" });
  assert.equal(query(none.cashflow).branch, "unassigned");
  assert.equal(query(none.shifts).branch_id, undefined);
  assert.equal(query(none.reconcile).branch, undefined);
});

test("day, week and month drill-downs never include dates outside the selected range", () => {
  assert.deepEqual(periodForGroup("2024-02-19", "week", range), { ...range, end: "2024-02-25" });
  assert.deepEqual(periodForGroup("2024-02-01", "month", range), { ...range, end: "2024-02-29" });
  assert.deepEqual(periodForGroup("2024-03-01", "month", range), { ...range, start: "2024-03-01" });
  assert.deepEqual(periodForGroup("2024-03-03", "day", range), { ...range, start: range.end });
  assert.deepEqual(presetDates("2024-03-03", "week"), { start: "2024-02-26", end: "2024-03-03" });
  assert.deepEqual(presetDates("2026-01-01", "month"), { start: "2026-01-01", end: "2026-01-01" });
  const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
  assert.equal(periodLabel(date, { start: range.start, end: range.start }), "Feb 21, 2024");
  assert.match(periodLabel(date, range), /Feb.*21.*Mar.*3/);
});

test("comparisons need a known positive base and an equally long preceding period", () => {
  assert.deepEqual(previousPeriod(range), { start: "2024-02-09", end: "2024-02-20", branch: "23" });
  assert.equal(previousPeriod({ start: "0002-01-01", end: "0002-01-01" }), null);
  for (const base of [null, "0.00", "-10.00"]) assert.equal(comparison("3.41", base, "en"), null);
  assert.equal(comparison(null, "0.45", "en"), null);
  assert.equal(comparison("4.00", "3.00", "en"), "+33.33%");
  assert.equal(comparison("5", "8", "en"), "-37.5%");
});

test("expenses and refunds are subtracted once and tiyn precision is preserved", () => {
  for (const value of ["999999999999999999.91", "-0.01", "0.00", "-25.11"]) assert.equal(decimal(tiyn(value)), value);
  assert.equal(outflow({ refunds: "8500.05", expenses: "13500.07" }), "22000.12");
  const rows = [
    { id: 3, posting_date: range.end, amount: "13500.07", kind: "expense", expense: 19 },
    { id: 1, posting_date: range.start, amount: "306500.00", kind: "receipt", payment: 11, client: 27 },
    { id: 2, posting_date: range.end, amount: "8500.05", kind: "refund", payment: 12, client: 27 },
  ];
  assert.equal(decimal(rows.reduce((n, row) => n + tiyn(signedAmount(row)), 0n)), "284499.88");
  assert.deepEqual(orderedRows(rows).map(x => x.id), [3, 2, 1]);
  assert.deepEqual(orderedRows(rows, true).map(x => x.id), [1, 2, 3]);
  assert.deepEqual(rows.map(movementSource), [
    "/app/finance/expenses/drafts?expense=19", "/app/payments?client=27&payment=11", "/app/payments?client=27&payment=12",
  ]);
  assert.equal(movementSource({ kind: "receipt", client: null, payment: 40 }), null);
});

test("only comparable cash scopes can open the shift comparison", () => {
  assert.equal(reportForCash(range), true);
  assert.equal(reportForCash({ ...range, method: "cash" }), true);
  for (const key of [{ branch: "unassigned" }, { method: "card" }, { registrar_id: "5" }, { doctor_id: "8" }]) {
    assert.equal(reportForCash({ ...range, ...key }), false);
  }
});

test("localized calendar labels stay on the UTC day and include a numeric Kazakh month", () => {
  const day = new Date("2026-12-14T00:00:00Z");
  const date = financeDateFormat("kk", "date");
  assert.equal(date.formatToParts(day).find(item => item.type === "month").value, "12");
  assert.equal(date.formatToParts(day).find(item => item.type === "day").value, "14");
  for (const lang of ["ru", "kk", "en"]) {
    const fmt = financeDateFormat(lang);
    assert.equal(fmt.resolvedOptions().timeZone, "UTC");
    assert.doesNotMatch(periodLabel(fmt, range), /M\d+/);
  }
});

test("the current overview uses its own revision and labels refund-only reports separately", () => {
  assert.equal(overviewOutflow([]), null);
  assert.equal(overviewOutflow([{ refunds: "24.16" }]), null);
  assert.deepEqual(overviewOutflow([
    { refunds: "24.16" }, { refunds: "0.09", expenses: "14500.85" },
    { refunds: "0.00", expenses: "54.90" },
  ]), { total: "14580.00", refunds: "24.25" });
});
