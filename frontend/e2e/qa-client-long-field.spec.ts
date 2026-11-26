import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

for (const [locale, copy] of [["ru", ru], ["kk", kk], ["en", en]] as const) {
test(`long client field keeps neighboring clients reachable ${locale}`, async ({ page }, info) => {
  const session = await crmSession(page);
  await page.evaluate(value => localStorage.setItem("ai_smb_language", value), locale);
  const stamp = `QA019 ${Date.now()}`;
  const client = await session.create<{ id: number }>("clients", { full_name: `${stamp} Long` });
  await session.create("clients", { full_name: `${stamp} Neighbor` });
  const label = "QA019 long text";
  const fields = await session.list<{ id: number; label: string }>("custom-fields");
  const definition = fields.find(field => field.label === label) || await session.create<{ id: number }>("custom-fields", { entity_type: "client", field_type: "textarea", label, options_json: { display: { in_table: true } } });
  const value = "Long field content. ".repeat(250);
  expect(value.length).toBe(5000);
  await session.action("custom-field-values/bulk-upsert", { business: session.business, entity_type: "client", entity_id: String(client.id), values: [{ definition: definition.id, value_json: { value } }] });
  await page.goto(`/app/clients?search=${encodeURIComponent(stamp)}`);
  const row = info.project.name === "mobile-chromium"
    ? page.getByTestId("client-card-action-open").filter({ hasText: `${stamp} Long` }).locator("..")
    : page.getByRole("row", { name: new RegExp(`${stamp} Long`) });
  await expect(row).toContainText(value);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("qa019-list.png") });
  const bounds = await row.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.height).toBeLessThan(400);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const expand = row.getByRole("button", { name: `${copy["common.showMore"]}: ${label}`, exact: true });
  await expand.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: label, exact: true });
  await expect(dialog).toContainText(value);
  await page.screenshot({ path: info.outputPath("qa019-full-text.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(expand).toBeFocused();
  await expect(page).toHaveURL(/\/app\/clients\?search=/);
});
}
