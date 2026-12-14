import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";

// Component-level Chromium fixture. No working stand, real account, or Django route.
const root = fileURLToPath(new URL("../..", import.meta.url));
const confirmed = {
  state: "confirmed", source_version: 21, total: "100000.00", currency: "KZT",
  lines: [{ procedure_id: "a", name: "Осмотр", amount: "100000.00", service_id: 9 }],
  paid: "60000.00", remaining: "40000.00", overpaid: "0.00",
};
const corrections = "/api/client-payments/visit-price-correction/";
const journal = "/api/analytics/reports/finance-journal/";
const form = `
  import {useState} from "react";
  import {createRoot} from "react-dom/client";
  import {MemoryRouter} from "react-router";
  import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
  import {VisitCalculationPanel} from "./src/features/calendar/components/VisitCalculationPanel";
  import Journal from "./src/features/analytics/FinanceJournalPage";
  import {PageHeaderContext} from "./src/components/layout/PageHeaderContext";
  import {paymentsApi} from "./src/api/payments";
  import {I18nProvider} from "./src/lib/i18n";
  const client = new QueryClient();
  const root = createRoot(document.getElementById("fixture"));
  const header = { setPageHeader: () => {} };
  function Host({initial,enable}) {
    const [data,setData]=useState(initial);
    const [editing,setEditing]=useState(false);
    return <div data-editing={editing}>
      <VisitCalculationPanel data={data} business={7} appointment={12} onConfirmed={setData} onEditing={setEditing}
        correctPrice={enable ? paymentsApi.correctVisitPrice : undefined} />
    </div>;
  }
  let n=0;
  window.mount = (data,enable) => root.render(<MemoryRouter initialEntries={["/?start=2025-01-01&end=2025-01-30&kind=visit_price_reduction"]}>
    <I18nProvider><QueryClientProvider client={client}><PageHeaderContext.Provider value={header}>
      {data ? <Host key={++n} initial={data} enable={enable}/> : <Journal/>}
    </PageHeaderContext.Provider></QueryClientProvider></I18nProvider>
  </MemoryRouter>);
`;

test("E02 reduction and journal in Chromium with a fixed API contract", async t => {
  const bundle = await build({
    stdin: { contents: form, resolveDir: root, loader: "tsx" }, write: false, jsx: "automatic", bundle: true,
    platform: "browser", outfile: "fixture.js", define: { "import.meta.env": '{"MODE":"test"}' },
    plugins: [{ name: "synthetic-scope", setup(builder) {
      builder.onResolve({ filter: /\/(useBusiness|AuthProvider)$/ }, args =>
        args.importer.endsWith("FinanceJournalPage.tsx") ? { path: args.path, namespace: "scope" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "scope" }, () => ({ contents:
        'export const useActiveBusiness=()=>({business:{id:7,timezone:"UTC"}}); export const useAuth=()=>({user:{id:5}});' }));
    } }],
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "ru-RU" });
  page.setDefaultTimeout(5000);
  const posts = [], errors = [], reports = [], replies = [];
  page.on("pageerror", err => { errors.push(err.message); console.error(err.message); });
  await page.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== "https://crm.invalid") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="fixture"></div>' });
    if (url.pathname === corrections && req.method() === "POST") {
      posts.push({ key: req.headers()["idempotency-key"], data: req.postDataJSON() });
      return route.fulfill(replies.shift() ?? { status: 500, json: {} });
    }
    if (url.pathname === journal && req.method() === "GET") {
      reports.push(url.searchParams.get("kind"));
      return route.fulfill({ json: { state: "ready", currency: "KZT", revision: "1", branches: [], rows: [{
        id: 96, kind: "visit_price_reduction", amount: "20000.00", branch: null, visit: 12, client: null,
        source: "visit_price_correction", source_id: 42, posting_date: "2025-01-04", source_date: "2025-01-02",
      }] } });
    }
    errors.push(req.method() + " " + url.pathname);
    return route.abort();
  });
  await page.goto("https://crm.invalid/");
  await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith(".js")).text });
  async function mount(data, enabled = false) {
    await page.evaluate(([value, enable]) => window.mount(value, enable), [data, enabled]);
    if (data) await expect(page.getByTestId("visit-calculation")).toBeVisible();
  }
  const button = name => page.getByRole("button", { name, exact: true });
  const start = button("Снизить стоимость"), save = button("Подтвердить снижение");
  const amount = page.getByLabel("Новая стоимость, ₸"), reason = page.getByLabel("Причина снижения");
  const approve = page.getByRole("checkbox");
  async function fill(price) {
    await start.click();
    await amount.fill(price);
    await reason.fill("  Согласованная скидка  ");
    await approve.check();
  }
  await t.test("command absent by default, booked and restricted calculations stay read-only", async () => {
    await mount(confirmed);
    await expect(start).toHaveCount(0);
    await mount({ ...confirmed, state: "booked", service_name: "Услуга" }, true);
    await expect(page.getByText("Услуга", { exact: true })).toBeVisible();
    await expect(start).toHaveCount(0);
    await mount({ ...confirmed, paid: null, remaining: null, overpaid: null }, true);
    await expect(page.getByText("Осталось внести")).toHaveCount(0);
    await expect(start).toHaveCount(0);
    assert.equal(posts.length, 0);
  });
  await t.test("validates the reduction, reason and explicit consent, allows zero", async () => {
    await mount(confirmed, true);
    await start.click();
    await expect(page.locator('[data-editing="true"]')).toBeVisible();
    await reason.fill("Скидка");
    for (const value of ["-1", "1e2", "0.001", "100000", "100001"]) {
      await amount.fill(value);
      await expect(approve).toBeDisabled();
    }
    await amount.fill("0");
    await approve.check();
    await expect(save).toBeEnabled();
    await reason.fill("  ");
    await expect(save).toBeDisabled();
    await button("Отмена").click();
    await expect(start).toBeVisible();
    assert.equal(posts.length, 0);
  });
  await t.test("uncertain reply freezes the payload, replay uses the same key and updates the debt", async () => {
    replies.push({ status: 503, json: {} }, { status: 200, json: { ...confirmed, total: "80000.00",
      remaining: "20000.00", price_correction: { id: 42, original_total: "100000.00", change: "-20000.00" } } });
    await fill("80000,0");
    await save.click();
    await expect(amount).toBeDisabled();
    await expect(reason).toBeDisabled();
    await button("Повторить").click();
    await expect(page.getByText("Общее снижение")).toBeVisible();
    await expect(page.getByText("Осталось внести").locator("..")).toContainText(/20\s*000/);
    assert.equal(posts.length, 2);
    assert.match(posts[0].key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(posts[0].data, { business: 7, appointment: 12, source_version: 21,
      expected_total: "100000.00", new_total: "80000.00", reason: "Согласованная скидка" });
    assert.deepEqual(posts[1], posts[0]);
  });
  await t.test("next reduction uses the new total, keeps the original and shows the overpayment", async () => {
    replies.push({ status: 201, json: { ...confirmed, total: "50000.50", remaining: "0.00", overpaid: "9999.50",
      price_correction: { id: 43, original_total: "100000.00", change: "-49999.50" } } });
    await fill("50000,50");
    await save.click();
    await expect(page.getByText(/Переплата по визиту/)).toContainText(/9\s*999,5/);
    await expect(page.getByText("Общее снижение").locator("..")).toContainText(/-49\s*999,5/);
    assert.equal(posts[2].data.expected_total, "80000.00");
    assert.notEqual(posts[2].key, posts[0].key);
    assert.equal(posts.length, 3);
  });
  await t.test("validation errors are editable, a stale calculation requires a refresh", async () => {
    replies.push({ status: 400, json: { errors: { reason: ["invalid"] } } },
      { status: 409, json: { code: "invalid_transition" } });
    await fill("48000");
    await save.click();
    await expect(approve).not.toBeChecked();
    await expect(reason).toBeEnabled();
    await reason.fill("Исправленная причина");
    await approve.check();
    await save.click();
    await expect(button("Обновить расчёт")).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(button("Повторить")).toHaveCount(0);
    await button("Обновить расчёт").click();
    assert.equal(posts.length, 5);
    assert.notEqual(posts[3].key, posts[4].key);
  });
  await t.test("incomplete success never replaces the calculation and permission loss stops confirmation", async () => {
    replies.push({ status: 201, json: { ...confirmed, total: "0.00" } }, { status: 403, json: {} });
    await fill("0");
    await save.click();
    await expect(button("Повторить")).toBeVisible();
    await expect(page.getByText("Общее снижение").locator("..")).toContainText(/-49\s*999,5/);
    await button("Повторить").click();
    await expect(button("Повторить")).toHaveCount(0);
    await expect(save).toBeDisabled();
    await expect(reason).toBeDisabled();
    assert.equal(posts.length, 7);
    assert.equal(posts[5].data.new_total, "0.00");
    assert.deepEqual(posts[5], posts[6]);
  });
  await t.test("journal includes the correction source, visit and fact filter", async () => {
    await mount(null);
    await expect(page.getByRole("heading", { name: "Снижение стоимости приёма №96" })).toBeVisible();
    await expect(page.getByText("Корректировка стоимости №42")).toBeVisible();
    await expect(page.locator('a[href="/app/appointments/12"]')).toBeVisible();
    assert.deepEqual(reports, ["visit_price_reduction"]);
  });
  assert.deepEqual(errors, []);
});
