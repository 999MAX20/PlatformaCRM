import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { PNG } from "pngjs";
import { ru } from "../src/lib/i18n/ru";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();
test.use({ channel: "chromium" });

test("booking system forms open four server-generated printable documents", async ({ browser }, info) => {
  test.skip(process.env.E2E_BOOKING_PRINTABLES !== "1", "Requires isolated clinical and finance fixtures");
  test.setTimeout(180_000);
  const fixture = (...args: string[]) => execFileSync(process.env.E2E_PYTHON!,
    ["e2e/clinical-runtime.py", ...args], { env: process.env, windowsHide: true, encoding: "utf8" });
  const entry = JSON.parse(fixture("files-new-appointment").trim().split(/\r?\n/).at(-1)!);
  fixture("historical-orders-context", String(entry.appointment_id));
  const data = JSON.parse(fixture("booking-printable-fixture", String(entry.appointment_id)).trim().split(/\r?\n/).at(-1)!);
  const bookingPath = `/app/appointments?from=${data.date}&to=${data.date}`;
  for (const actor of [
    { width: 1440, email: "medical-role-doctor@example.test", forms: [
      [ru["medical.booking.printChart"], "/api/medical/encounters/booking-printable/"],
      [ru["medical.booking.printInitialExam"], "/api/medical/encounters/booking-printable/"],
    ] },
    { width: 390, email: data.owner, forms: [
      [ru["medical.booking.preliminaryReceipt"], "/api/client-payments/preliminary-receipt/"],
      [ru["medical.booking.reconciliation"], "/api/client-payments/patient-reconciliation/"],
    ] },
  ]) {
    const context = await browser.newContext({ viewport: { width: actor.width, height: 900 } });
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
    await page.goto("/login");
    await page.locator('input[name="email"]').fill(actor.email);
    await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/app\//);
    await page.goto(bookingPath);
    await page.getByRole(actor.width < 768 ? "button" : "row", {
      name: `${ru["appointments.card"]} #${entry.appointment_id}`, exact: true,
    }).press("Enter");
    const booking = page.getByTestId("calendar-appointment-dialog");
    if (actor.width < 768) {
      await booking.getByRole("button", { name: ru["booking.more"], exact: true }).click();
      await booking.getByRole("button", { name: ru["medical.documents.title"], exact: true }).click();
    } else {
      await booking.getByRole("tab", { name: ru["medical.documents.title"], exact: true }).click();
    }
    for (const [label, endpoint] of actor.forms) {
      const system = booking.getByRole("tab", { name: ru["medical.booking.systemDocuments"], exact: true });
      await system.click();
      const command = booking.getByRole("button", { name: label, exact: true });
      await expect(command).toBeVisible();
      const generated = page.waitForResponse(response => response.url().includes(endpoint));
      await command.click();
      const pdf = await generated;
      expect(pdf.status()).toBe(200);
      expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
      const viewer = page.getByTestId("document-viewer");
      await expect(viewer.getByRole("heading", { name: label, exact: true })).toBeVisible();
      await expect(viewer.getByTestId("medical-pdf-reader-viewport")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(actor.width);
      if (label === ru["medical.booking.reconciliation"]) {
        const nextPdf = page.waitForResponse(response => response.url().includes(endpoint) && response.url().includes("language=kk"));
        await viewer.getByRole("combobox", { name: new RegExp(ru["medical.templates.language"]) }).click();
        await page.getByRole("option", { name: ru["language.kk"], exact: true }).click();
        expect((await nextPdf).status()).toBe(200);
        await expect(viewer.getByTestId("medical-pdf-reader-viewport")).toBeVisible();
      }
      await page.screenshot({ path: info.outputPath(`${page.url().split("/").at(-2)}-${actor.width}.png`) });
      await viewer.getByRole("link", { name: ru["common.back"], exact: true }).click();
      await expect(booking.getByRole("tab", { name: ru["medical.documents.title"], exact: true })).toHaveAttribute("aria-selected", "true");
    }
    await context.close();
  }
});

test("registry opens the saved PDF in a browser tab and handles a denied export", async ({ page }, info) => {
  test.skip(process.env.E2E_MEDICAL_FILES !== "1", "Requires the isolated PDF scanner fixture");
  test.setTimeout(120_000);
  const fixture = (command: string, ...args: string[]) => execFileSync(process.env.E2E_PYTHON!,
    ["e2e/clinical-runtime.py", command, ...args], { env: process.env, windowsHide: true, encoding: "utf8" });
  const entry = JSON.parse(fixture("files-new-appointment").trim().split(/\r?\n/).at(-1)!);
  fixture("historical-orders-context", String(entry.appointment_id));
  fixture("historical-documents-populate", String(entry.appointment_id), "2");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/login");
  await page.locator('input[name="email"]').fill("medical-role-doctor@example.test");
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  await page.goto("/app/documents");
  const row = page.getByTestId("medical-documents-table").getByRole("listitem").filter({ hasText: "Synthetic historical document" }).first();
  const openPdf = row.getByRole("button", { name: ru["medical.documents.nativePdf"], exact: true });
  const pendingTab = page.waitForEvent("popup");
  await openPdf.click();
  const tab = await pendingTab;
  await expect(row.getByRole("alert")).toContainText(ru["medical.documents.nativePdfUnavailable"]);
  await expect.poll(() => tab.isClosed()).toBe(true);
  fixture("document-artifacts-scan", String(entry.appointment_id));

  await page.route("**/pdf-download/", route => route.fulfill({ status: 403, json: { detail: "Denied" } }), { times: 1 });
  const deniedTab = page.waitForEvent("popup");
  await openPdf.click();
  const denied = await deniedTab;
  await expect(row.getByRole("alert")).toBeVisible();
  await expect.poll(() => denied.isClosed()).toBe(true);

  const openedTab = page.waitForEvent("popup");
  const exported = page.waitForResponse(response => response.url().includes("/pdf-download/"));
  await openPdf.click();
  const opened = await openedTab;
  const response = await exported;
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("application/pdf");
  expect((await response.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await expect(opened).toHaveURL(/^blob:/);
  await expect(row.getByRole("alert")).toHaveCount(0);
  await expect(page).toHaveURL(/\/app\/documents$/);
  await expect.poll(async () => {
    const { data, width, height } = PNG.sync.read(await opened.screenshot());
    const centerRow = Math.floor(height / 2) * width * 4;
    return data[centerRow + Math.floor(width / 2) * 4] > 230 && data[centerRow + 40] < 100;
  }).toBe(true);
  await opened.screenshot({ path: info.outputPath("native-pdf-tab.png") });
  await opened.close();

  const registry = page.getByTestId("medical-documents-table");
  const rows = registry.getByRole("listitem").filter({ hasText: "Synthetic historical document" });
  await expect(rows).toHaveCount(2);
  const columnOffsets = await rows.evaluateAll(items => items.map(item => Array.from(item.children, cell => cell.getBoundingClientRect().left)));
  expect(columnOffsets[0]).toEqual(columnOffsets[1]);
  await expect(row.locator('a[href^="/app/appointments/"]'))
    .toHaveAttribute("href", `/app/appointments/${entry.appointment_id}?tab=documents`);
  await expect(row.getByRole("button", { name: ru["medical.documents.downloadDocx"], exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("compact-register-1440.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath("compact-register-390.png") });

  await row.getByRole("link", { name: /^Synthetic historical document/ }).click();
  await expect(page).toHaveURL(/\/app\/documents\/view\/\d+/);
  await expect(page.getByTestId("medical-pdf-reader-viewport")).toBeVisible();
  await expect(page.getByTestId("document-review")).toBeHidden();
  await page.screenshot({ path: info.outputPath("compact-reader-390.png") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: info.outputPath("compact-reader-1440.png") });
  await page.getByText(ru["medical.documents.detailsActions"], { exact: true }).click();
  await expect(page.getByTestId("document-review")).toBeVisible();
  await page.getByRole("link", { name: ru["common.back"], exact: true }).click();
  await expect(registry).toBeVisible();
});

test("finalized edition displays the stored PDF above document controls", async ({ page }) => {
  test.skip(process.env.E2E_MEDICAL_FILES !== "1", "Requires the isolated PDF scanner fixture");
  const output = execFileSync(process.env.E2E_PYTHON!, ["e2e/clinical-runtime.py", "final-correction-prepare"],
    { env: process.env, windowsHide: true, encoding: "utf8" });
  const entry = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(entry.email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  const pdf = page.waitForResponse(r => r.url().includes(`/versions/${entry.version_id}/signing-pdf/`));
  await page.goto(`/app/documents/view/${entry.version_id}?patient=${entry.patient_id}&appointment=${entry.appointment_id}`);
  expect((await pdf).status()).toBe(200);
  await expect(page.getByTestId("document-finalization")).toBeVisible();
  await expect(page.getByTestId("medical-pdf-reader-viewport")).toBeVisible();
  await expect(page.getByTestId("document-review")).toBeHidden();
});
