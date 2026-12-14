import { expect, test } from "@playwright/test";
import { crmSession, grantCrmAccess } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

test("operator can edit a client reached from the list", async ({ page, browser }, info) => {
  const email = "business_operator@example.com";
  const ownerContext = await browser.newContext({ ...info.project.use, baseURL: process.env.E2E_BASE_URL });
  try {
    const owner = await crmSession(await ownerContext.newPage());
    await grantCrmAccess(owner, email, ["view", "create", "update"].map(action => ({ resource: "clients", action, scope: "business" })));
  } finally {
    await ownerContext.close();
  }
  const session = await crmSession(page, email);
  const name = `QA022 ${info.project.name} ${Date.now()}`;
  const client = await session.create<{ id: number }>("clients", { full_name: name });
  await page.goto(`/app/clients?search=${encodeURIComponent(name)}`);
  await page.getByTestId("clients-results").locator(`button[data-client-id="${client.id}"]:visible`).click();
  await expect(page).toHaveURL(new RegExp(`/app/clients/${client.id}`));
  await page.getByRole("button", { name: ru["clients.pageEdit"], exact: true }).click();
  const dialog = page.getByRole("dialog", { name: ru["clients.editTitle"], exact: true });
  await dialog.getByLabel(ru["clients.name"], { exact: true }).fill(`${name} updated`);
  const saved = page.waitForResponse(response => response.url().endsWith(`/api/clients/${client.id}/`) && response.request().method() === "PATCH");
  await dialog.getByTestId("client-action-submit").click();
  expect((await saved).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: `${name} updated`, exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: `${name} updated`, exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("qa022-edited.png") });
});
