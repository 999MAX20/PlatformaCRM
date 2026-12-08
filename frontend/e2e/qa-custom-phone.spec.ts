import { withCrmConfirmation } from "./crm-confirm";
import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

test("phone field rejects alphabetic input and retains draft for correction", async ({ page }, info) => {
  const session = await crmSession(page);
  const customer = await session.create<{ id: number }>("clients", { full_name: `QA018 ${info.project.name}` });
  const label = `QA018 phone ${info.project.name}`;
  const definition = await session.create<{ id: number }>("custom-fields", { entity_type: "client", field_type: "phone", label });
  await page.goto(`/app/clients/${customer.id}`);
  const drawer = page.getByTestId("client-reference-page");
  const input = drawer.getByLabel(label, { exact: true });
  const save = drawer.getByRole("button", { name: ru["crmCard.saveFields"], exact: true });
  await input.fill("abc");
  await page.locator("details.client-more > summary").click();

  await withCrmConfirmation(page, "dismiss", () => drawer.getByRole("button", { name: ru["tasks.history"], exact: true }).click());
  await expect(input).toHaveValue("abc");
  const rejected = page.waitForResponse(response => response.url().endsWith("/api/custom-field-values/bulk-upsert/") && response.request().method() === "POST");
  await save.click();
  expect((await rejected).status()).toBe(400);
  await expect(drawer.getByText(ru["actions.errorValidation"], { exact: true })).toBeVisible();
  await expect(input).toHaveValue("abc");
  const before = await session.read("custom-field-values", { business: session.business, definition: definition.id });
  expect(before.count).toBe(0);
  await page.screenshot({ path: info.outputPath("qa018-retained-error.png"), fullPage: true });
  await input.fill("+7 (700) 123-45-67");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/custom-field-values/bulk-upsert/") && response.status() === 200);
  await save.focus();
  await page.keyboard.press("Enter");
  await saved;
  await expect(save).toBeDisabled();
  const stored = await session.read("custom-field-values", { business: session.business, definition: definition.id });
  expect(stored.results[0].value_json.value).toBe("+7 (700) 123-45-67");
  await page.reload();
  await expect(input).toHaveValue("+7 (700) 123-45-67");
});


test("phone field respects read-only roles and hidden card fields", async ({ page, browser }, info) => {
  const owner = await crmSession(page);
  const client = await owner.create<{ id: number }>("clients", { full_name: `QA018 roles ${info.project.name}` });
  const label = `QA018 readonly ${info.project.name} ${Date.now()}`;
  await owner.create("custom-fields", { entity_type: "client", field_type: "phone", label,
    permissions_json: { view_roles: ["manager"], edit_roles: ["owner"] } });
  const hidden = `QA018 hidden ${info.project.name} ${Date.now()}`;
  await owner.create("custom-fields", { entity_type: "client", field_type: "phone", label: hidden,
    options_json: { display: { in_card: false } } });
  const managerContext = await browser.newContext({ ...info.project.use, baseURL: info.project.use.baseURL });
  try {
    const managerPage = await managerContext.newPage();
    await crmSession(managerPage, "business_manager@example.com");
    await managerPage.goto(`/app/clients/${client.id}`);
    const card = managerPage.getByTestId("client-reference-page");
    await expect(card.getByLabel(label, { exact: true })).toBeDisabled();
    await expect(card.getByLabel(hidden, { exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: ru["crmCard.saveFields"], exact: true })).toBeDisabled();
    await managerPage.screenshot({ path: info.outputPath("qa018-readonly.png"), fullPage: true });
  } finally { await managerContext.close(); }
});
