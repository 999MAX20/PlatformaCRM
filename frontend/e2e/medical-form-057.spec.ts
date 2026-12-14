import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { ru as t } from "../src/lib/i18n/ru";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();

test("057/u shows the applied branch, period and visit total", async ({ page }, info) => {
  test.setTimeout(120_000);
  const prepare = (command: string, args: string[] = []) => JSON.parse(execFileSync(process.env.E2E_PYTHON!,
    ["e2e/clinical-runtime.py", command, ...args], { env: process.env, windowsHide: true, encoding: "utf8" })
    .trim().split(/\r?\n/).at(-1)!);
  const appointment = prepare("files-new-appointment");
  const entry = prepare("form-057-ready", [String(appointment.appointment_id)]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/login");
  await page.locator('input[name="email"]').fill("medical-role-doctor@example.test");
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  await page.goto("/app/documents/form-057");
  const branch = page.getByRole("combobox", { name: /Филиал/ });
  await branch.click();
  await page.getByRole("option", { name: "First", exact: true }).click();
  await expect(page.getByRole("combobox", { name: /Врач/ })).toContainText("Synthetic clinician");
  await page.locator("[data-calendar-trigger]").click();
  const [year, month] = entry.report_date.split("-");
  const monthControl = page.getByRole("combobox", { name: t["crmFilters.month"], exact: true });
  const yearControl = page.getByRole("combobox", { name: t["crmFilters.year"], exact: true });
  if (!(await page.locator(`[data-date="${entry.report_date}"]`).count())) {
    await monthControl.click();
    await page.getByRole("option", { name: t[`calendar.month.${Number(month)}` as keyof typeof t], exact: true }).click();
    await yearControl.click();
    await page.getByRole("option", { name: year, exact: true }).click();
  }
  const day = page.locator(`[data-date="${entry.report_date}"]`);
  await day.click();
  await day.click();
  await page.getByRole("button", { name: t["crmFilters.apply"], exact: true }).click();
  const calculate = page.getByRole("button", { name: t["medical.registry.form057Preview"] });
  await expect(calculate).toBeEnabled();
  const response = page.waitForResponse(result => result.url().endsWith("/form-057-preview/"));
  await calculate.click();
  const calculation = await response;
  expect(calculation.status()).toBe(200);
  expect(await calculation.json()).toMatchObject({ rows: [{ date: entry.report_date, visits: 1 }], total_visits: 1,
    visit_statistics: { totals: { graph_7: 0 }, days: [{ date: entry.report_date, graph_7: 0 }] } });
  const total = page.getByRole("row", { name: /Всего за период/ });
  await expect(total.getByRole("cell", { name: "1", exact: true })).toBeVisible();
  const statistics = page.getByRole("heading", { name: t["medical.form057Visit.reportTitle"], exact: true }).locator("..");
  const fillingsTotal = statistics.locator(":scope > dl")
    .getByText(`7. ${t["medical.form057Visit.graph7"]}`, { exact: true }).locator("..");
  await expect(fillingsTotal.getByText("0", { exact: true })).toBeVisible();
  await fillingsTotal.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("057-period-desktop.png") });
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(total).toBeVisible();
  await expect(fillingsTotal).toBeVisible();
  await fillingsTotal.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath("057-period-mobile.png") });
  const saved = page.waitForResponse(result => result.url().endsWith("/form-057-save/") && result.request().method() === "POST");
  await page.getByRole("button", { name: t["medical.registry.form057SavePdf"], exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await page.getByRole("link", { name: t["medical.registry.form057OpenPdf"], exact: true }).first().click();
  await expect(page).toHaveURL(/\/app\/documents\/form-057\/\d+$/);
  await expect(page.getByTestId("medical-pdf-reader-viewport")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
