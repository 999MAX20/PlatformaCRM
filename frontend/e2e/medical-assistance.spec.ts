import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { kk } from "../src/lib/i18n/kk";
import { ru } from "../src/lib/i18n/ru";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";
import { crmSession } from "./support/crm-workspace";

requireIsolatedEnvironment();

for (const locale of ["ru", "kk"] as const) {
  test(`pilot examination ${locale} uses manual fields from the visit and calendar`, async ({ page }, info) => {
    test.setTimeout(180_000);
    const t = locale === "ru" ? ru : kk;
    const fixture = execFileSync(process.env.E2E_PYTHON!, ["e2e/clinical-runtime.py", "completion-prepare"],
      { env: process.env, windowsHide: true, encoding: "utf8" });
    const entry = JSON.parse(fixture.trim().split(/\r?\n/).at(-1)!);
    const assistanceRequests: string[] = [];
    page.on("request", request => {
      if (request.url().includes("/api/medical/assistance/")) assistanceRequests.push(request.url());
    });
    await page.addInitScript(language => localStorage.setItem("ai_smb_language", language), locale);
    await page.setViewportSize(locale === "ru" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
    const session = await crmSession(page, entry.email);
    const appointment = await session.read(`appointments/${entry.appointment_id}`);
    await page.goto(`/app/appointments/${entry.appointment_id}`);
    const visit = page.getByTestId("appointment-reference-page");
    const input = visit.getByRole("textbox", { name: t["medical.clinical.complaints"], exact: true });
    const save = visit.locator("header.entity-identity").getByRole("button", { name: t["common.save"], exact: true });
    const manual = locale === "ru" ? "Учебная жалоба, введённая врачом" : "Дәрігер енгізген оқу жазбасы";
    await expect(input).toBeVisible({ timeout: 30_000 });
    await expect(visit.locator('[data-testid^="clinical-assistance-"]')).toHaveCount(0);
    await expect(visit.getByRole("button", { name: t["medical.assistance.format"], exact: true })).toHaveCount(0);
    await input.fill(manual);
    await save.click();
    await expect(visit.getByText(t["common.saved"], { exact: true })).toBeVisible();
    await page.reload();
    await expect(input).toHaveValue(manual);
    await input.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("manual-visit.png") });

    await page.goto(`/app/calendar?date=${appointment.start_at.slice(0, 10)}&view=day`);
    await page.getByTestId("calendar-day-grid").locator(`[data-appointment-id="${entry.appointment_id}"]`).first().click();
    await expect(page).toHaveURL(url => url.pathname === `/app/appointments/${entry.appointment_id}`);
    await expect(input).toHaveValue(manual);
    await expect(visit.locator('[data-testid^="clinical-assistance-"]')).toHaveCount(0);
    expect(assistanceRequests).toEqual([]);
  });
}
