import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();
test.use({ actionTimeout: 20_000 });
test.setTimeout(150_000);
const dictionaries = { ru, kk, en };
const table = (page: Page) => page.getByTestId("employee-access-table");
const column = (page: Page, index: number) => table(page).getByRole("button", { name: "Synthetic role target " + index, exact: true });
const box = async (page: Page, index: number) => {
  const button = column(page, index);
  await expect(button).toBeAttached();
  const id = (await button.getAttribute("id"))!.replace("employee-access-", "");
  return table(page).locator('input[data-employee="' + id + '"][data-permission="medical_records.view"]');
};

async function login(page: Page, language: keyof typeof dictionaries, email = "medical-role-owner@example.test") {
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  const authenticated = page.waitForResponse(response => response.url().endsWith("/api/auth/token/") && response.request().method() === "POST");
  await page.locator('form button[type="submit"]').click();
  const token = (await (await authenticated).json()).access as string;
  await expect(page).toHaveURL(/\/app\//);
  const preference = await page.request.patch(process.env.E2E_API_BASE_URL + "/api/auth/me/", {
    headers: { Authorization: "Bearer " + token }, data: { preferences: { language } },
  });
  expect(preference.status()).toBe(200);
  await page.goto("/app/settings#team-access");
  await expect(page.locator("html")).toHaveAttribute("lang", language);
  return token;
}

async function save(page: Page, code: number) {
  const result = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/individual-access/"));
  await table(page).locator("tfoot button").first().click();
  expect((await result).status()).toBe(code);
  if (code === 200) await expect(table(page).locator("tfoot")).toHaveCount(0);
}

for (const [i, language] of (["ru", "kk", "en"] as const).entries()) {
  for (const mobile of [false, true]) {
    test("employees " + language + (mobile ? " mobile" : " desktop") + " – one member, revoke and focus", async ({ page }, info) => {
      const index = 2 * i + Number(mobile);
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 950 });
      await login(page, language);
      await expect(table(page)).toBeVisible();
      const doctorFilter = page.getByRole("button", { name: dictionaries[language]["settings.table.filter.doctor"], exact: true });
      const selectEmployee = async (target: number) => {
        if (mobile) {
          const label = dictionaries[language]["settings.table.employee"];
          await page.getByRole("combobox", { name: new RegExp("^" + label) }).click();
          await page.getByRole("option", { name: "Synthetic role target " + target, exact: true }).click();
        }
        await expect(column(page, target)).toBeVisible();
      };
      await doctorFilter.click();
      await selectEmployee(index);
      await column(page, index).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      expect((await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(column(page, index)).toBeFocused();
      const record = await box(page, index);
      await expect(record).not.toBeChecked();
      await record.check();
      await save(page, 200);
      await page.reload();
      await selectEmployee(index);
      await expect(record).toBeChecked();
      await selectEmployee((index + 1) % 6);
      await expect(await box(page, (index + 1) % 6)).not.toBeChecked();
      await selectEmployee(index);
      await record.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(true);
      expect((await new AxeBuilder({ page }).include('[data-testid="employee-access-table"]').withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
      await page.screenshot({ path: info.outputPath("employees.png") });
      await record.uncheck();
      await save(page, 200);
      await page.reload();
      await selectEmployee(index);
      await expect(record).not.toBeChecked();
    });
  }
}

test("non-director has no employee editor and the separate management route is retired", async ({ page }) => {
  const token = await login(page, "en", "medical-role-doctor@example.test");
  const response = await page.request.get(process.env.E2E_API_BASE_URL + "/api/medical/role-management/workspace/?business_id=1",
    { headers: { Authorization: "Bearer " + token } });
  expect(response.status()).toBe(404);
  await expect(page.getByTestId("settings-workspace-ready").or(page.getByText("403", { exact: true })).first()).toBeVisible();
  await expect(table(page)).toHaveCount(0);
  await expect(page.locator("#employee-duty-trigger, #direct-invite-trigger")).toHaveCount(0);
});

test("disabled module allows revocation only, with no automatic regrant", async ({ page }, info) => {
  await login(page, "en");
  const record = await box(page, 6);
  await record.check();
  await save(page, 200);
  const changeModule = (command: string) => execFileSync(process.env.E2E_PYTHON!, ["e2e/clinical-runtime.py", command],
    { env: process.env, windowsHide: true, stdio: "pipe" });
  try {
    changeModule("disable-role-module");
    await page.reload();
    await expect(page.getByText(en["settings.table.revokeOnly"], { exact: true })).toBeVisible();
    await expect(record).toBeChecked();
    await expect(await box(page, 1)).toBeDisabled();
    await expect(page.locator("#employee-duty-trigger")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("disabled-module-revocation.png") });
    await record.uncheck();
    await save(page, 200);
  } finally {
    changeModule("enable-role-module");
  }
  await page.reload();
  await expect(record).not.toBeChecked();
  await expect(record).toBeEnabled();
});

test("concurrent edits keep the second draft until a fresh read", async ({ page, context }) => {
  await login(page, "en");
  const first = await box(page, 7);
  const second = await context.newPage();
  await second.goto("/app/settings#team-access");
  const stale = await box(second, 7);
  await stale.check();
  await first.check();
  await save(page, 200);
  await save(second, 409);
  await expect(stale).toBeChecked();
  await expect(table(second).locator("tfoot")).toBeVisible();
  await second.close();
  await first.uncheck();
  await save(page, 200);
});

test("switching to accounting discards clinical permissions and an unsaved colleague selection", async ({ page }) => {
  await login(page, "ru");
  const record = await box(page, 0);
  await record.check();
  await save(page, 200);
  const header = column(page, 0);
  const id = (await header.getAttribute("id"))!.replace("employee-access-", "");
  await header.click();
  const dialog = page.getByTestId("employee-individual-access");
  const colleague = dialog.getByRole("checkbox", { name: /^Synthetic role target 1 — / }).first();
  await colleague.check();
  await expect(colleague).toBeChecked();
  await dialog.getByRole("combobox", { name: new RegExp("^" + ru["settings.table.position"]) }).click();
  await page.getByRole("option", { name: ru["settings.table.position.accountant"], exact: true }).click();
  await expect(colleague).toHaveCount(0);
  await expect(dialog.getByText(ru["settings.table.changeToAccountant"])).toBeVisible();
  const change = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/individual-access/"));
  await dialog.getByRole("button", { name: ru["settings.dentalAccess.savePermissions"], exact: true }).click();
  const result = await change;
  expect(result.status()).toBe(200);
  expect(await result.json()).toMatchObject({ staff_position: "accountant", colleague_access: [], access_cells: [] });
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: ru["settings.table.filter.accountant"], exact: true }).click();
  await expect(header).toBeVisible();
  await expect(record).toBeDisabled();
  await expect(record).not.toBeChecked();
  const report = table(page).locator('input[data-employee="' + id + '"][data-permission="cash_accounting_reports.view"]');
  await expect(report).not.toBeChecked();
  await report.check();
  await save(page, 200);
  await page.reload();
  await expect(report).toBeChecked();
});

test("supervision changes template actions for one doctor and preserves unchecked actions", async ({ page, browser }) => {
  await login(page, "ru");
  const id = (await column(page, 1).getAttribute("id"))!.replace("employee-access-", "");
  const permission = (key: string) => table(page).locator('input[data-employee="' + id + '"][data-permission="' + key + '"]');
  const supervision = permission("medical_records.supervise");
  const view = permission("medical_documents.view");
  const approve = permission("medical_documents.approve");
  await expect(approve).toBeDisabled();
  await view.check();
  await expect(approve).toBeDisabled();
  await save(page, 200);
  const recipient = await browser.newPage({ baseURL: process.env.E2E_BASE_URL });
  const token = await login(recipient, "ru", "medical-role-target-1@example.test");
  const actions = async () => {
    const root = process.env.E2E_API_BASE_URL + "/api/medical/document-templates/workspace-access/";
    const response = await recipient.request.get(root, { params: { business_id: 1, catalog: true },
      headers: { Authorization: "Bearer " + token } });
    expect(response.status()).toBe(200);
    return (await response.json()).actions;
  };
  expect(await actions()).toEqual({ view: true, create: false, update: false, approve: false });
  await supervision.check();
  await expect(approve).toBeEnabled();
  await approve.check();
  await save(page, 200);
  expect(await actions()).toEqual({ view: true, create: false, update: false, approve: true });
  await page.reload();
  await expect(approve).toBeChecked();
  await supervision.uncheck();
  await expect(approve).not.toBeChecked();
  await expect(view).toBeChecked();
  await save(page, 200);
  expect(await actions()).toEqual({ view: true, create: false, update: false, approve: false });
  await recipient.close();
  await view.uncheck();
  await save(page, 200);
});
