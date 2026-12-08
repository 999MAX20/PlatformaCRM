import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const exports = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL("../../src/lib/notificationArrivals.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { exports, Set, Map });
const { collectArrivals, reconcileArrivalQueue } = exports;
const item = (id, read_at = null) => ({ id, read_at, send_at: "2026-01-01T00:00:00Z" });

test("initial backlog is silent, identical unread counts still detect a new ID", () => {
  const baseline = collectArrivals(null, [item(1)]);
  assert.equal(baseline.fresh.length, 0);
  assert.deepEqual(Array.from(collectArrivals(baseline.seen, [item(1, "read"), item(2)]).fresh, row => row.id), [2]);
});
test("burst beyond a page and delayed timestamps are not lost, repeat refresh is silent", () => {
  const initial = collectArrivals(null, [item(1)]);
  const data = Array.from({ length: 120 }, (_, index) => item(index + 1));
  const result = collectArrivals(initial.seen, data);
  assert.equal(result.fresh.length, 119);
  assert.equal(collectArrivals(result.seen, data).fresh.length, 0);
});
test("read, revoked and no-longer-authorized items leave the queue; duplicate signals stay unique", () => {
  const queue = reconcileArrivalQueue([item(1), item(2), item(3)], [item(3), item(4)], [item(1, "read"), item(3), item(4)]);
  assert.deepEqual(Array.from(queue, row => row.id), [3, 4]);
});
test("dismissed items and read-to-unread changes do not replay in the same session", () => {
  const baseline = collectArrivals(null, [item(1, "read"), item(2)]);
  const next = collectArrivals(baseline.seen, [item(1), item(2)]);
  assert.equal(reconcileArrivalQueue([], next.fresh, [item(1), item(2)]).length, 0);
});

test("snapshot reads every page with the same tenant and cancellation signal", async () => {
  const apiExports = {}, calls = [];
  const signal = new AbortController().signal;
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL("../../src/api/notifications.ts", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: apiExports, Map, require: name => name === "./crud" ? { createCrudApi: () => ({}) } : { apiClient: {
    get: async (_url, options) => {
      calls.push(options);
      const page = options.params.page;
      return { data: { results: [item(page), item(99)], next: page < 3 ? "next" : null } };
    },
  } } });
  const rows = await apiExports.notificationsApi.personalSnapshot(17, signal);
  assert.deepEqual(Array.from(rows, row => row.id), [1, 99, 2, 3]);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.params.business === 17 && call.params.surface === "bell" && call.signal === signal));
});

test("card preference works without browser storage and remains account/business scoped", () => {
  const preferences = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL("../../src/lib/notificationCards.ts", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: preferences, Map, Event,
    require: () => ({ useSyncExternalStore: (_subscribe, snapshot) => snapshot() }),
    localStorage: { getItem: () => { throw Error("blocked"); }, setItem: () => { throw Error("blocked"); } },
    window: { dispatchEvent: () => {} },
  });
  preferences.setNotificationCardsPreference(1, 2, false);
  assert.equal(preferences.useNotificationCardsPreference(1, 2), false);
  assert.equal(preferences.useNotificationCardsPreference(1, 3), true);
  assert.equal(preferences.useNotificationCardsPreference(2, 2), true);
});
