import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";

// Isolated component fixture. The real page, permissions helper, API client and translations
// run against a synthetic membership and intercepted responses. No service is started.
const root = fileURLToPath(new URL("../..", import.meta.url));
const entry = `
  import {createRoot} from "react-dom/client";
  import {MemoryRouter} from "react-router";
  import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
  import {PageHeaderContext} from "./src/components/layout/PageHeaderContext";
  import {I18nProvider} from "./src/lib/i18n";
  import CashShiftsPage from "./src/features/payments/CashShiftsPage";
  const cache = new QueryClient();
  window.hasReport = () => cache.getQueriesData({queryKey:["cash-accounting-report"]}).some(([,data]) => !!data);
  createRoot(document.getElementById("root")).render(
    <MemoryRouter><I18nProvider><QueryClientProvider client={cache}>
      <PageHeaderContext.Provider value={{setPageHeader: () => {}}}>
        <CashShiftsPage />
      </PageHeaderContext.Provider>
    </QueryClientProvider></I18nProvider></MemoryRouter>
  );
`;
const scope = `
  export const useActiveBusiness = () => ({business:{id:7,timezone:"Asia/Qyzylorda",currency:"KZT",
    business_type:"dentistry",financial_source_mode:"manual",cash_shifts_enabled:true}});
  export const useAuth = () => ({user:{id:41,memberships:[{business:7,role:"accountant",is_active:true}],
    effective_permissions:{7:[{resource:"cash_accounting_reports",action:"view",scope:"business"}]}}});
`;
const register = { id: 11, name: "Касса зала", branch: 5, branch_name: "Центральный" };
const selection = { branch_id: "5", register_id: "11", shift_id: "31", opened_from: "2026-12-01", opened_to: "2026-12-10" };
const revision = "a".repeat(64);

function report(filters, version = revision) {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    id: i + 1, kind: i === 1 ? "refund" : i === 2 ? "expense" : "receipt", amount: "20.25",
    payment_id: i === 2 ? null : i + 100, original_payment_id: i === 1 ? 100 : null, expense_id: i === 2 ? 29 : null,
    shift_id: 31, branch_id: 5, register_id: 11, posting_date: "2026-12-05", source_date: "2026-12-04",
  }));
  return {
    state: "ready", revision: version, business: 7, currency: "KZT", timezone: "Asia/Qyzylorda",
    filters: Object.fromEntries(Object.entries(filters).map(([k,v]) => [k, k.endsWith("_id") ? Number(v) : v])),
    registers: [register], branches: [{ id: 5, name: register.branch_name }],
    shifts: [{ id: 31, register, state: "closed", opened_at: "2026-12-05T03:30:00Z", closed_at: "2026-12-05T13:00:00Z" }],
    rows, count: rows.length, totals: { receipts: "992.25", refunds: "20.25", expenses: "20.25", net: "951.75" },
  };
}

test("FP14 accountant on the cash shifts page", async t => {
  const bundle = await build({
    stdin: { contents: entry, resolveDir: root, loader: "tsx" }, write: false, jsx: "automatic", bundle: true,
    platform: "browser", outfile: "fixture.js", define: { "import.meta.env": '{"MODE":"test"}' },
    plugins: [{ name: "synthetic-membership", setup(builder) {
      // esbuild does not resolve Vite's ?url import from the unrelated medical document viewer.
      builder.onResolve({ filter: /pdf\.worker\.min\.mjs\?url$/ }, () => ({ path: "pdf-worker", namespace: "asset" }));
      builder.onLoad({ filter: /.*/, namespace: "asset" }, () => ({ contents: 'export default "/pdf.worker.min.mjs"' }));
      builder.onResolve({ filter: /\/(useBusiness|AuthProvider)$/ }, args =>
        args.importer.endsWith("CashShiftsPage.tsx") ? { path: args.path, namespace: "scope" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "scope" }, () => ({ contents: scope }));
    } }],
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  async function fixture(ctx, first) {
    const page = await browser.newPage({ locale: "ru-RU", acceptDownloads: true });
    const requests = [], errors = [], replies = [first];
    ctx.after(async () => {
      await page.close();
      assert.deepEqual(errors, []);
      assert.equal(replies.length, 0);
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === "GET" && url.origin === "https://crm.invalid") {
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
        if (url.pathname === "/api/cash-shifts/accounting-report/" && replies.length) {
          requests.push(Object.fromEntries(url.searchParams));
          return route.fulfill(replies.shift());
        }
      }
      errors.push(req.method() + " " + url.pathname);
      return route.abort();
    });
    await page.goto("https://crm.invalid/");
    const preview = page.waitForResponse("https://crm.invalid/api/cash-shifts/accounting-report/?business=7",
      { timeout: 30000 });
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
      else await page.addScriptTag({ content: file.text });
    }
    const response = await preview;
    assert.equal(await response.finished(), null);
    const button = name => page.getByRole("button", { name, exact: true });
    return { page, button, requests, replies, csv: button("Скачать CSV отчёта") };
  }

  await t.test("filters, server totals, all rows and version-bound downloads and print", async ctx => {
    const { page, button, requests, replies, csv } = await fixture(ctx, { json: report({}) });
    await expect(csv).toBeEnabled();
    assert.deepEqual(requests, [{ business: "7" }]);
    await expect(page.locator("tbody tr")).toHaveCount(50);
    await button("Показать ещё").click();
    await expect(page.locator("tbody tr")).toHaveCount(51);
    await expect(page.locator("dl")).toContainText("951,75");
    await expect(page.locator("tbody")).toContainText("Расход №29");
    await page.getByLabel("Открыта с", { exact: true }).fill("01.12.2026");
    await page.getByLabel("Открыта по", { exact: true }).fill("10.12.2026");
    for (const [name, value] of [[/^Филиал/, /Центральный/], [/^Касса/, /Касса зала/], [/^Смена/, /#31/]]) {
      await page.getByRole("combobox", { name }).click();
      await page.getByRole("option", { name: value }).click();
    }
    await expect(csv).toBeDisabled();
    replies.push({ json: report(selection) });
    await button("Показать движения").click();
    await expect(csv).toBeEnabled();
    assert.deepEqual(requests.at(-1), { business: "7", ...selection });
    const pdf = { contentType: "application/pdf", body: "%PDF-1.4\n%%EOF" };
    for (const format of ["csv", "xlsx", "pdf"]) {
      const contentType = format === "csv" ? "text/csv; charset=utf-8"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      replies.push(format === "pdf" ? pdf : { contentType, body: "synthetic" });
      const download = page.waitForEvent("download");
      await button(`Скачать ${format.toUpperCase()} отчёта`).click();
      assert.equal((await download).suggestedFilename(), `cash-accounting.${format}`);
      assert.deepEqual(requests.at(-1), { business: "7", ...selection, revision, export_format: format,
        ...(format === "pdf" ? { export_language: "ru" } : {}) });
    }
    replies.push(pdf);
    await button("Распечатать").click();
    await expect(page.locator('iframe[title="Распечатать"]')).toHaveAttribute("src", /^blob:/);
    assert.deepEqual(requests.at(-1), requests.at(-2));
    assert.equal(requests.length, 6);
  });

  await t.test("accounting registers use read-only snapshots and revoke on a print request", async ctx => {
    const { page, button, requests, replies, csv } = await fixture(ctx, { json: report({}) });
    await expect(csv).toBeEnabled();
    const nav = page.getByRole("navigation", { name: "Бухгалтерия" });
    const rows = [
      ["ДДС", "cashflow"], ["Журнал операций", "journal"],
      ["Долги и авансы", "receivables"], ["Авансы", "advances"],
    ];
    for (const [name, slug] of rows) {
      const filters = { report: slug, end: "2026-12-10" };
      const snapshot = { business: 7, state: "ready", branches: [], count: 0, rows: [], revision, filters };
      replies.push({ json: snapshot });
      await nav.getByRole("link", { name, exact: true }).click();
      const section = page.getByTestId("accounting-" + slug);
      await expect(section.getByRole("button", { name: "Распечатать" })).toBeEnabled();
      await expect(section.getByRole("link")).toHaveCount(0);
      assert.equal(requests.at(-1).report, slug);
      assert.equal(requests.at(-1).business, "7");
      assert.equal(Boolean(requests.at(-1).start), ["journal", "cashflow"].includes(slug));
      replies.push({ contentType: "text/csv", body: "id,amount" });
      const download = page.waitForEvent("download");
      await csv.click();
      assert.equal((await download).suggestedFilename(), "accounting-" + slug + ".csv");
      assert.deepEqual(requests.at(-1), { business: "7", ...filters, revision, export_format: "csv" });
    }
    replies.push({ status: 403, json: {} });
    await button("Распечатать").click();
    await expect(page.getByTestId("forbidden-state")).toBeVisible();
    await expect(nav).toHaveCount(0);
    await expect(page.locator("iframe")).toHaveCount(0);
    await page.waitForFunction(() => !window.hasReport());
  });

  await t.test("409 requires one explicit refresh and never replays the export", async ctx => {
    const { page, button, requests, replies, csv } = await fixture(ctx, { json: report({}) });
    replies.push({ status: 409, json: {} });
    await csv.click();
    await expect(page.getByText(/История смен изменилась/)).toBeVisible();
    await expect(csv).toHaveCount(0);
    await expect(page.locator("tbody")).toHaveCount(0);
    const refreshed = "b".repeat(64);
    replies.push({ json: report({}, refreshed) });
    await button("Обновить").click();
    await expect(csv).toBeEnabled();
    assert.deepEqual(requests, [{ business: "7" }, { business: "7", revision, export_format: "csv" }, { business: "7" }]);
    replies.push({ status: 403, json: {} });
    await csv.click();
    await expect(page.getByTestId("forbidden-state")).toBeVisible();
    assert.equal(requests.at(-1).revision, refreshed);
    await expect(page.getByTestId("cash-accounting-report")).toHaveCount(0);
    await expect(page.locator("tbody, dl, iframe")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Скачать|Распечатать/ })).toHaveCount(0);
    await page.waitForFunction(() => !window.hasReport());
  });

  await t.test("too_many shows the server limit, narrowing restores the report and a denied refresh purges it", async ctx => {
    const { page, button, requests, replies, csv } = await fixture(ctx, { json: { state: "too_many", limit: 2000 } });
    await expect(page.getByText(/Больше 2000 операций/)).toBeVisible();
    await expect(csv).toHaveCount(0);
    await page.getByLabel("Открыта с", { exact: true }).fill("01.12.2026");
    await page.getByLabel("Филиал №").fill("5");
    const filters = { branch_id: "5", opened_from: "2026-12-01" };
    replies.push({ json: report(filters) });
    await button("Показать движения").click();
    await expect(csv).toBeEnabled();
    await expect(page.locator("tbody tr")).toHaveCount(50);
    assert.deepEqual(requests.at(-1), { business: "7", ...filters });
    replies.push({ status: 403, json: {} });
    await button("Показать движения").click();
    await expect(page.getByTestId("forbidden-state")).toBeVisible();
    await expect(page.getByTestId("cash-accounting-report")).toHaveCount(0);
    await page.waitForFunction(() => !window.hasReport());
    assert.deepEqual(requests.at(-1), { business: "7", ...filters });
  });
});
