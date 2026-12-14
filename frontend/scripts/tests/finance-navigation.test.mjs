import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { financeView } from "../../src/features/analytics/finance/financeNavigation.ts";
import { financeRoutes } from "../../src/features/analytics/finance/financeModel.ts";

const resolve = path => financeView(new URL(path, "https://example.test"));
const merchant = readFileSync(new URL("../../src/app/merchantRoutes.tsx", import.meta.url), "utf8");

test("every financial route, including linked screens, has a distinct workspace view", () => {
  const paths = [...merchant.matchAll(/path: "(finance(?:\/[^"]+)?|kpi\/[^"]+)"/g)].map(match => "/app/" + match[1]);
  assert.equal(paths.length, 26);
  const views = [...paths, "/app/finance/cashflow?period=today", "/app/payments", "/app/settings#finance-capabilities",
    "/app/analytics?tab=finance"].map(resolve);
  assert.ok(views.every(Boolean));
  assert.equal(new Set(views).size, 30);
});

test("the finance shell does not own other analytics, settings or detail pages", () => {
  for (const url of ["/app/settings", "/app/settings#team-access", "/app/analytics?tab=team",
    "/app/analytics?filter=finance", "/app/documents/payment/3", "/app/finance/future", "/app/payments/other"]) {
    assert.equal(resolve(url), undefined, url);
  }
  assert.equal(resolve("/app/finance/shifts?report=accounting&register=journal"), "shifts");
  assert.equal(resolve("/app/settings?source=profile#finance-capabilities"), "capabilities");
  assert.equal(resolve("/app/payments?payment=22&client=123"), "payments");
  assert.equal(resolve("/app/finance/cashflow/?period=today"), "today");
  assert.equal(resolve("/app/finance/cashflow?period=week"), "cashflow");
});

test("applied dates and branch keep their API-specific meaning in finance navigation", () => {
  const scope = { start: "2026-09-01", end: "2026-09-29", branch: "7" };
  const routes = financeRoutes(scope);
  const params = url => new URL(url, "https://example.test").searchParams;
  assert.equal(params(routes.debts).get("as_of"), scope.end);
  assert.equal(params(routes.shifts).get("branch_id"), scope.branch);
  // Shift history deliberately includes shifts opened before the reporting period.
  assert.equal(params(routes.shifts).has("opened_from"), false);
  assert.equal(params(routes.shifts).has("opened_to"), false);
  assert.equal(params(routes.journal).get("start"), scope.start);
  assert.equal(params(routes.reconcile).get("end"), scope.end);
  assert.equal(resolve(routes.today), "today");
  assert.equal(resolve(routes.cashflow), "cashflow");
});
