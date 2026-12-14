import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";

test("finance journal renders the correction ID and preserves other source labels in RU, KK and EN", async t => {
  const bundle = await build({
    stdin: { loader: "tsx", resolveDir: fileURLToPath(new URL("../..", import.meta.url)), contents: `
      import {createRoot} from "react-dom/client";
      import {MemoryRouter} from "react-router";
      import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
      import {PageHeaderContext} from "./src/components/layout/PageHeaderContext";
      import {I18nProvider} from "./src/lib/i18n";
      import Journal from "./src/features/analytics/FinanceJournalPage";
      createRoot(document.getElementById("root")).render(<MemoryRouter><I18nProvider>
        <QueryClientProvider client={new QueryClient()}><PageHeaderContext.Provider value={{setPageHeader: () => {}}}>
          <Journal/>
        </PageHeaderContext.Provider></QueryClientProvider>
      </I18nProvider></MemoryRouter>);
    ` },
    write: false, jsx: "automatic", bundle: true, outfile: "fixture.js", define: { "import.meta.env": '{"MODE":"test"}' },
    plugins: [{ name: "journal-fixture", setup(builder) {
      builder.onResolve({ filter: /\/(useBusiness|AuthProvider)$/ }, args =>
        args.importer.endsWith("FinanceJournalPage.tsx") ? { path: args.path, namespace: "scope" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "scope" }, () => ({ contents:
        'export const useActiveBusiness=()=>({business:{id:7,timezone:"UTC"}}); export const useAuth=()=>({user:{id:5}});' }));
    } }],
  });
  const rows = [
    ["visit_price_reduction", "visit_price_correction"], ["receipt", "payment"], ["expense", "expense"],
    ["charge", "calculation"], ["booked_charge", "booking_basis"], ["plan_charge", "plan_step"],
    ["plan_charge_reversal", "correction"], ["allocation", "allocation"],
  ].map(([kind, source], i) => ({
    id: 96 + i, kind, source, source_id: 42 + i, visit: 12, client: null, branch: null, amount: "10.00",
    posting_date: "2026-12-01", source_date: "2026-12-01",
  }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://crm.invalid" || route.request().method() !== "GET") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
    if (url.pathname !== "/api/analytics/reports/finance-journal/") return route.abort();
    return route.fulfill({ json: { state: "ready", currency: "KZT", branches: [], rows, revision: "sample",
      start: url.searchParams.get("start"), end: url.searchParams.get("end") } });
  });
  const expected = {
    ru: ["Корректировка стоимости №42", "Оплата №43", "Расход №44", "Расчёт визита №45",
      "Цена записи №46", "Позиция плана №47", "Корректировка №48", "Зачёт №49"],
    kk: ["Құнды түзету №42", "№43 төлем", "№44 шығыс", "№45 қабылдау есебі",
      "№46 жазба бағасы", "№47 жоспар тармағы", "№48 түзету", "№49 есепке жатқызу"],
    en: ["Price correction #42", "Payment #43", "Expense #44", "Visit calculation #45",
      "Booked price #46", "Plan item #47", "Correction #48", "Allocation #49"],
  };
  for (const [language, labels] of Object.entries(expected)) {
    await page.goto("https://crm.invalid/");
    await page.evaluate(lang => localStorage.setItem("ai_smb_language", lang), language);
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
    const journal = page.getByTestId("finance-journal");
    for (const label of labels) await expect(journal.getByText(label, { exact: true })).toBeVisible();
    await expect(journal).not.toContainText("financeJournal.source.");
  }
});
