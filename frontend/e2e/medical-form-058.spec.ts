import { expect, test as base } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { ru as t } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();

const fixture = (command: string, appointment?: number) => execFileSync(process.env.E2E_PYTHON!,
  ["e2e/clinical-runtime.py", command, ...(appointment ? [String(appointment)] : [])],
  { env: process.env, windowsHide: true, encoding: "utf8" });

type DiaryEntry = { appointment_id: number; client_id: number; record_number: string };
const test = base.extend<{ entry: DiaryEntry }>({
  entry: [async ({}, use) => {
    const appointment = JSON.parse(fixture("files-new-appointment").trim().split(/\r?\n/).at(-1)!);
    const entry: DiaryEntry = JSON.parse(fixture("form-058-ready", appointment.appointment_id).trim().split(/\r?\n/).at(-1)!);
    fixture("form-058-diary", entry.appointment_id);
    await use(entry);
  }, { timeout: 120_000 }],
});

const testCompletion = base.extend<{ visit: { appointment_id: number; email: string } }>({
  visit: [async ({}, use) => {
    await use(JSON.parse(fixture("completion-prepare").trim().split(/\r?\n/).at(-1)!));
  }, { timeout: 120_000 }],
});

for (const [width, language, labels] of [[1440, "ru", t], [390, "kk", kk]] as const) {
  testCompletion(`058/u before completion ${width}`, async ({ page, visit }, info) => {
    testCompletion.setTimeout(90_000);
    await page.setViewportSize({ width, height: 860 });
    await page.addInitScript(locale => localStorage.setItem("ai_smb_language", locale), language);
    await page.goto("/login");
    await page.locator('input[name="email"]').fill(visit.email);
    await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/app\//);
    await page.goto(`/app/appointments/${visit.appointment_id}`);
    await page.locator("#appointment-page-tab-visit").click();
    const saveDraft = page.getByTestId("appointment-reference-page").locator(".entity-header-actions")
      .getByRole("button", { name: labels["common.save"], exact: true });
    const openCompletion = page.getByRole("button", { name: labels["medical.completion.title"], exact: true });
    const input = (field: string) => page.locator(`[data-clinical-field="${field}"]`);
    for (const field of ["complaints", "anamnesis", "allergies", "contraindications", "examination", "diagnosis", "procedures", "plan", "epicrisis"]) {
      await input(field).fill(`Synthetic ${field} ${visit.appointment_id}`);
    }
    await saveDraft.click();
    await expect(openCompletion).toBeEnabled();

    const awaitingReadiness = page.waitForResponse(r => r.url().includes("/form-058-readiness/?"));
    await openCompletion.click();
    const response = await awaitingReadiness;
    expect(response.status(), await response.text()).toBe(200);
    expect((await response.json()).missing_fields).toContain("clinical.bite");
    const completion = page.getByTestId("encounter-completion");
    const section = completion.getByRole("region", { name: labels["medical.form058.checkTitle"] });
    const bite = section.getByRole("button", { name: labels["medical.clinical.bite"], exact: true });
    await expect(bite).toBeVisible();
    await expect(section.getByRole("button", { name: labels["medical.iin"], exact: true })).toBeVisible();
    await expect(section.getByText(labels["medical.nationality"], { exact: true })).toHaveCount(0);
    const confirmation = completion.getByRole("button", { name: labels["medical.completion.confirm"], exact: true });
    await expect(confirmation).toBeVisible();
    await page.screenshot({ path: info.outputPath("058-gaps-before-completion.png") });

    await bite.click();
    await expect(completion).toHaveCount(0);
    await expect(input("bite")).toBeFocused();
    await input("bite").fill(`Synthetic finding ${visit.appointment_id}`);
    await saveDraft.click();
    await expect(openCompletion).toBeEnabled();
    await openCompletion.click();
    await expect(section.getByText(labels["medical.form058.completionMissing"])).toBeVisible();
    await expect(bite).toHaveCount(0);
    await expect(section.getByRole("button", { name: labels["medical.iin"], exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const reason = completion.getByRole("textbox", { name: labels["medical.completion.earlyReason"] });
    await reason.fill(`Synthetic early completion ${visit.appointment_id}`);
    await expect(confirmation).toBeEnabled();
    const finalized = page.waitForResponse(r => r.url().endsWith("/complete/") && r.request().method() === "POST");
    await confirmation.click();
    expect((await finalized).status()).toBe(200);
    await expect(completion).toHaveCount(0);
  });
}

for (const width of [1440, 390]) {
  test(`058/u prints the exact saved PDF, viewport ${width}`, async ({ page, entry }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 920 });
    await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
    await page.goto("/login");
    await page.locator('input[name="email"]').fill("medical-role-doctor@example.test");
    await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/app\//);
    await page.goto(`/app/patients/${entry.client_id}/documents`);
    await page.getByRole("tab", { name: "058/у", exact: true }).click();
    const save = page.getByRole("button", { name: t["medical.form058.saveVersion"] });
    await expect(save).toBeEnabled();
    await save.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("058-before-save.png") });
    const saving = page.waitForResponse(response => response.url().endsWith("/form-058/"));
    await save.click();
    const response = await saving;
    expect(response.status(), await response.text()).toBe(201);
    const version = await response.json();
    const saved = page.getByText(t["medical.form058.savedVersion"].replace("{revision}", "1"), { exact: true });
    await expect(saved).toBeVisible();
    await expect(saved).toBeFocused();
    fixture("document-artifacts-scan", entry.appointment_id);

    await page.reload();
    await page.getByRole("tab", { name: "058/у", exact: true }).click();
    await expect(saved).toBeVisible();
    await expect(save).toHaveCount(0);
    const previewButton = page.getByRole("link", { name: t["medical.documents.pdfPreview"], exact: true });
    await previewButton.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("058-after-reload.png") });
    const reopened = page.waitForResponse(result => result.url().includes(`/versions/${version.version_id}/pdf/?`));
    await previewButton.click();
    const reopenedPdf = await reopened;
    expect(reopenedPdf.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/app/documents/view/${version.version_id}\\?`));
    await expect(page.getByTestId("medical-pdf-text")).toContainText(entry.record_number);
    const viewport = page.getByTestId("medical-pdf-reader-viewport");
    expect(await viewport.locator('li[data-page-number="1"]').evaluate((sheet, mobile) =>
      sheet.getBoundingClientRect().width >= (mobile ? 250 : 650), width === 390)).toBe(true);
    if (await viewport.locator("li[data-page-number]").count() > 1) {
      await viewport.focus();
      await viewport.press("End");
      await expect(page.getByRole("button", { name: t["pagination.next"], exact: true })).toBeDisabled();
    }

    await page.getByRole("link", { name: t["common.back"], exact: true }).click();
    await page.getByRole("tab", { name: "058/у", exact: true }).click();
    await page.getByRole("link", { name: t["medical.documents.patientSection"], exact: true }).last().click();
    await expect(page).toHaveURL(/\/app\/documents\/patients$/);
    const pdfResponse = page.waitForResponse(result => result.url().includes(`/versions/${version.version_id}/pdf/?`));
    await page.locator(`a[href^="/app/documents/view/${version.version_id}?"]`).click();
    const pdf = await pdfResponse;
    expect(pdf.status()).toBe(200);
    const savedPdf = await pdf.body();
    expect(savedPdf.equals(await reopenedPdf.body())).toBe(true);
    const artifact = info.outputPath("058-diary.pdf");
    writeFileSync(artifact, savedPdf);
    const extracted = execFileSync(process.env.E2E_PYTHON!,
      ["-c", "import sys; from pypdf import PdfReader; print(*(p.extract_text() for p in PdfReader(sys.argv[1]).pages), sep=chr(10))", artifact],
      { env: { ...process.env, PYTHONIOENCODING: "utf-8" }, windowsHide: true, encoding: "utf8" });
    const diary = extracted.split("19. Дневниковые записи")[1]?.split("20. План")[0] ?? "";
    expect(diary).toContain("Учебный первичный осмотр");
    expect(diary).toContain("Учебный повторный осмотр");
    expect(diary).not.toContain("Учебный незавершённый осмотр");
    expect(diary.indexOf("Учебный первичный осмотр")).toBeLessThan(diary.indexOf("Учебный повторный осмотр"));
    expect(diary.match(/\bID \d+\b/g)).toHaveLength(3);
    const preview = page.getByTestId("medical-pdf-preview");
    await expect(preview.getByTestId("medical-pdf-text")).toContainText(entry.record_number);
    await preview.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("058-from-registry.png") });

    const print = page.getByRole("button", { name: t["medical.documents.print"], exact: true });
    await expect(print).toBeEnabled();
    await expect(page.getByRole("button", { name: t["medical.documents.downloadPdf"], exact: true })).toHaveCount(0);
    const observePrint = () => {
      const open = window.open.bind(window);
      window.open = (...args) => {
        const target = open(...args);
        if (target) target.print = () => { target.document.documentElement.dataset.printRequested = "true"; };
        return target;
      };
    };
    await page.evaluate(observePrint);
    const printing = page.waitForEvent("popup");
    const printResponse = page.waitForResponse(result => result.url().endsWith(`/versions/${version.version_id}/pdf-print/`));
    await print.click();
    const payload = await printResponse;
    expect(payload.status()).toBe(200);
    expect(payload.request().method()).toBe("POST");
    const printBytes = await payload.body();
    expect(printBytes.equals(savedPdf)).toBe(true);
    writeFileSync(info.outputPath("058-print-payload.pdf"), printBytes);
    const printPage = await printing;
    await expect(printPage.locator("html")).toHaveAttribute("data-print-requested", "true");
    await expect(printPage.locator("body")).toHaveCSS("margin-top", "0px");
    const countPages = (path: string) => Number(execFileSync(process.env.E2E_PYTHON!,
      ["-c", "import sys; from pypdf import PdfReader; print(len(PdfReader(sys.argv[1]).pages))", path],
      { windowsHide: true, encoding: "utf8" }).trim());
    const numPages = countPages(artifact);
    expect(numPages).toBeGreaterThan(1);
    const sheets = printPage.locator("img");
    await expect(sheets).toHaveCount(numPages);
    for (let index = 0; index < numPages; index++) {
      expect(await sheets.nth(index).evaluate((sheet: HTMLImageElement) => sheet.complete && sheet.naturalWidth > 500)).toBe(true);
      await sheets.nth(index).screenshot({ path: info.outputPath(`058-print-sheet-${index + 1}.png`) });
    }
    const paperPdf = info.outputPath("058-print-layout.pdf");
    await printPage.pdf({ path: paperPdf, preferCSSPageSize: true, printBackground: true });
    expect(countPages(paperPdf)).toBe(numPages);
    await printPage.close();
    await page.getByRole("button", { name: t["medical.documents.exportHistory"], exact: true }).click();
    await expect(page.getByText(t["medical.documents.document_print_requested"], { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await page.goto(`/app/appointments/${entry.appointment_id}?tab=documents`);
    const visitForm = page.getByTestId("completed-visit-form-058");
    await expect(visitForm.getByText(t["medical.form058.savedVersion"].replace("{revision}", "1"), { exact: true })).toBeVisible();
    const visitPdfResponse = page.waitForResponse(result => result.url().includes(`/versions/${version.version_id}/pdf/?`));
    await visitForm.getByRole("link", { name: t["medical.registry.openVersion"], exact: true }).click();
    const visitPdf = await visitPdfResponse;
    expect(visitPdf.status()).toBe(200);
    expect((await visitPdf.body()).equals(savedPdf)).toBe(true);
    const visitViewer = page.getByTestId("document-viewer");
    await expect(visitViewer.getByRole("button", { name: t["medical.documents.downloadPdf"], exact: true })).toHaveCount(0);
    const visitPrint = visitViewer.getByRole("button", { name: t["medical.documents.print"], exact: true });
    await expect(visitPrint).toBeEnabled();
    await visitPrint.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("058-from-completed-visit.png") });
    await page.evaluate(observePrint);
    const visitPopup = page.waitForEvent("popup");
    const visitPrintResponse = page.waitForResponse(result => result.url().endsWith(`/versions/${version.version_id}/pdf-print/`));
    await visitPrint.click();
    const visitPrintPayload = await visitPrintResponse;
    expect(visitPrintPayload.status()).toBe(200);
    expect((await visitPrintPayload.body()).equals(savedPdf)).toBe(true);
    const visitPrintPage = await visitPopup;
    await expect(visitPrintPage.locator("html")).toHaveAttribute("data-print-requested", "true");
    await visitPrintPage.close();
  });
}
