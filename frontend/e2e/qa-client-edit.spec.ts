import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

test("operator can edit a client reached from the list", async ({ page, browser }, info) => {
  const ownerContext = await browser.newContext({ ...info.project.use, baseURL: process.env.E2E_BASE_URL });
  try {
  const ownerPage = await ownerContext.newPage();
  const owner = await crmSession(ownerPage);
  const role = await owner.create<{ id: number }>("team/roles", { name: `QA022 editor ${info.project.name} ${Date.now()}` });
  for (const action of ["view", "create", "update"]) {
    await owner.create("team/role-permissions", { business_role: role.id, resource: "clients", action, scope: "business", is_allowed: true });
  }
  const members = await owner.list<{ id: number; business: number; user_email: string }>("business-members");
  const member = members.find(item => item.business === owner.business && item.user_email === "business_operator@example.com")!;
  expect(member).toBeDefined();
  const assigned = await ownerPage.request.patch(`${process.env.E2E_API_BASE_URL}/api/business-members/${member.id}/`, { headers: owner.headers, data: { business_role: role.id } });
  expect(assigned.status(), await assigned.text()).toBe(200);
  } finally {
    await ownerContext.close();
  }
  const session = await crmSession(page, "business_operator@example.com");
  const name = `QA022 ${info.project.name} ${Date.now()}`;
  const client = await session.create<{ id: number }>("clients", { full_name: name });
  await page.goto(`/app/clients?search=${encodeURIComponent(name)}`);
  if (info.project.name === "mobile-chromium") {
    await page.getByTestId("client-card-action-open").filter({ hasText: name }).click();
  } else {
    await page.getByRole("row", { name: `${ru["clients.details"]}: ${name}`, exact: true }).click();
  }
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
