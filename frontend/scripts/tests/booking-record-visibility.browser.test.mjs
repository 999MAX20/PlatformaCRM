import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";

// AB02-02. Only local component inputs are simulated. No CRM or DB connection.
const root = fileURLToPath(new URL("../..", import.meta.url));
const fixture = `
  import { createRoot } from "react-dom/client";
  import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
  import { I18nProvider } from "./src/lib/i18n";
  import { BookingPatientLookup } from "./src/components/forms/DentalBookingDetails";
  import { CalendarSavedBookingFields } from "./src/features/calendar/components/CalendarSavedBookingFields";
  import { clientsApi } from "./src/api/clients";
  import { medicalClinicalApi } from "./src/api/medicalClinical";
  import { medicalPatientsApi } from "./src/api/medicalPatients";

  const root = createRoot(document.querySelector("main"));
  const client = { id: 4, business: 7, full_name: "Мира Таирова", phone: "" };
  const appointment = { id: 6, client_name: client.full_name, start_at: "2026-12-13T05:00:00Z", end_at: "2026-12-13T05:30:00Z" };
  clientsApi.get = async () => client;
  medicalPatientsApi.access = async () => ({ business_id: client.business, branch_id: 3,
    actions: { view: true, create: false, update: false, approve: false } });
  medicalPatientsApi.byClient = async () => ({ id: 17, business_id: client.business,
    client_id: client.id, identity_status: "verified", demographics: {} });
  medicalClinicalApi.clientAppointments = async () => ({ results: [{ id: appointment.id }] });
  medicalClinicalApi.overview = () => new Promise(resolve => { window.ready = resolve; });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.render = (saved, number, branch = 3) => root.render(<I18nProvider>
    <QueryClientProvider client={queries}>
      {saved ? <CalendarSavedBookingFields appointment={appointment} timeZone="Asia/Qyzylorda" recordNumber={number} />
        : <BookingPatientLookup businessId={7} branchId={branch} clientId={client.id}
            contacts={{ phones: [], preferred_phone: "" }} locked onSelect={() => {}} />}
    </QueryClientProvider>
  </I18nProvider>);
`;

test("AB02-02: no inference from a missing number in the selected patient or saved booking", async t => {
  const bundle = await build({
    stdin: { contents: fixture, resolveDir: root, loader: "tsx" }, bundle: true, write: false, jsx: "automatic",
    platform: "browser", outfile: "fixture.js", define: { "import.meta.env": '{"MODE":"test"}' },
    plugins: [{ name: "mock-booking-session", setup(builder) {
      builder.onResolve({ filter: /\/AuthProvider$/ }, args => args.importer.endsWith("DentalBookingDetails.tsx")
        ? { path: args.path, namespace: "booking" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "booking" }, () => ({ contents: `
        const user = { id: 15, memberships: [{ business: 7, is_active: true, role: "admin" }],
          capabilities: { 7: { medical_workspace: { record_registry: true } } },
          effective_permissions: { 7: [{ resource: "clients", action: "view" }] } };
        export const useAuth = () => ({ user });
      ` }));
    } }],
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [lang, label, unavailable, number] of [
    ["ru", "Номер карты", "Номер недоступен", "000417"],
    ["kk", "Карта нөмірі", "Нөмір қолжетімсіз", "000826"],
    ["en", "Card number", "Number unavailable", "МК-000047"],
  ]) {
    await t.test(lang, async () => {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", err => errors.push(err.message));
      await page.route("**/*", route => route.request().url() === "https://crm.invalid/"
        ? route.fulfill({ contentType: "text/html", body: "<main></main>" }) : route.abort());
      await page.goto("https://crm.invalid/");
      await page.evaluate(lang => localStorage.setItem("ai_smb_language", lang), lang);
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const field = page.getByLabel(label, { exact: true });
      const neutral = async () => {
        await expect(field).toHaveValue("");
        await expect(field).toHaveAttribute("placeholder", unavailable);
        await expect(field).not.toBeEditable();
      };
      await page.evaluate(() => window.render(false));
      await page.waitForFunction(() => !!window.ready, null, { timeout: 5000 });
      await expect(field).toHaveCount(0);
      await page.evaluate(() => {
        window.ready({ patient_id: 17, active_record: null });
        window.ready = undefined;
      });
      await neutral();
      await page.evaluate(value => window.render(true, value), number);
      await expect(field).toHaveValue("№ " + number);
      await expect(field).not.toHaveAttribute("placeholder", /.+/);
      await expect(field).not.toBeEditable();
      for (const empty of [null, "", "  "]) {
        await page.evaluate(value => window.render(true, value), empty);
        await neutral();
      }
      await page.evaluate(() => window.render(true, undefined));
      await expect(field).toHaveCount(0);
      await page.evaluate(() => window.render(false));
      await page.waitForFunction(() => !!window.ready, null, { timeout: 5000 });
      await page.evaluate(value => window.ready({ patient_id: 17, active_record: { number: value } }), number);
      await expect(field).toHaveValue("№ " + number);
      // The previous branch's authorization must never keep its number visible.
      await page.evaluate(() => window.render(false, undefined, 8));
      await expect(field).toHaveCount(0);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }
});
