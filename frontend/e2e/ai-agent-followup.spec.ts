import { openAgentSection } from "./support/agent-navigation";
import { expect, test } from "@playwright/test";
import { cleanupCreatedAgents, crmSession, setAgentLanguage } from "./support/agent-session";
import type { Bot } from "../src/types";

test.beforeEach(({ page }) => {
  page.setDefaultTimeout(15_000);
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Requires isolated fixtures");
  test.setTimeout(180_000);
});

test("deleting legacy inbox agents updates the list without a false error", async ({ page }) => {
  const session = await crmSession(page);
  const first = await session.create<Bot>("bots", { name: "Legacy one" });
  const second = await session.create<Bot>("bots", { name: "Legacy two" });
  for (const bot of [first, second]) {
    await page.goto(`/app/ai-agents/${bot.id}/profile`);
    const editor = page.getByTestId("ai-agent-editor");
    await expect(editor.getByRole("textbox", { name: "Название", exact: true })).toHaveValue(bot.name);
    await openAgentSection(page, "Дополнительно");
    await editor.getByRole("button", { name: "Удалить агента", exact: true }).click();
    const removed = page.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith(`/api/bots/${bot.id}/`));
    await page.getByRole("dialog").getByRole("button", { name: "Удалить агента", exact: true }).click();
    expect((await removed).status()).toBe(204);
    await expect.poll(() => session.list<Bot>("bots").then(rows => rows.some(item => item.id === bot.id))).toBe(false);
    await expect(page.getByTestId("agent-navigation").getByText(bot.name, { exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page).not.toHaveURL(new RegExp(`/ai-agents/${bot.id}/`));
  }
});

test("existing CRM profile survives reload; deletion confirms and recovers", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await session.create<Bot>("bots", { name: "CRM follow-up", scenario: "crm" });
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  expect(bot.scenario).toBe("crm");
  expect((await session.read(`bots/${bot.id}`)).settings_json.scenario).toBe("crm");
  await expect(page).toHaveURL(new RegExp(`/ai-agents/${bot.id}/profile$`));
  await page.reload();
  const editor = page.getByTestId("ai-agent-editor");
  await expect(editor.locator("#agent-section-links").getByRole("button", { name: "Работа с CRM", exact: true, includeHidden: true })).toBeVisible();
  await expect(editor.locator("#agent-section-links").getByRole("button", { name: "Каналы", exact: true, includeHidden: true })).toHaveCount(0);
  await editor.getByRole("textbox", { name: "Название", exact: true }).fill("Unsaved rename");
  await openAgentSection(page, "Дополнительно");
  const remove = editor.getByRole("button", { name: "Удалить агента", exact: true });
  await remove.click();
  const confirmation = page.getByRole("dialog", { name: "Удалить агента «CRM follow-up»?" });
  await expect(confirmation.getByText(/Переписка, история действий/)).toBeVisible();
  await confirmation.getByRole("button", { name: "Отмена", exact: true }).click();
  expect((await session.read(`bots/${bot.id}`)).scenario).toBe("crm");
  await page.route(`**/api/bots/${bot.id}/`, route => route.request().method() === "DELETE"
    ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Temporary delete failure" }) })
    : route.continue());
  await remove.click();
  await confirmation.getByRole("button", { name: "Удалить агента", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось получить ответ" })).toBeVisible();
  await openAgentSection(page, "Профиль");
  await expect(editor.getByRole("textbox", { name: "Название", exact: true })).toHaveValue("Unsaved rename");
  await openAgentSection(page, "Дополнительно");
  await page.unroute(`**/api/bots/${bot.id}/`);
  await remove.click();
  await page.screenshot({ path: info.outputPath("delete-confirmation.png"), fullPage: true });
  const removed = page.waitForResponse(response => response.request().method() === "DELETE" && response.url().endsWith(`/api/bots/${bot.id}/`));
  await confirmation.getByRole("button", { name: "Удалить агента", exact: true }).click();
  expect((await removed).status()).toBe(204);
  await expect.poll(() => session.list<Bot>("bots").then(bots => bots.some(item => item.id === bot.id))).toBe(false);
  await expect(page).not.toHaveURL(new RegExp(`/ai-agents/${bot.id}/`));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const replacement = await session.create<Bot>("bots", { name: "Replacement CRM", scenario: "crm" });
  expect(replacement.scenario).toBe("crm");
});

test("keyboard creation and deletion cancellation remain usable in RU KK EN", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await session.create<Bot>("bots", { name: "Keep history", scenario: "inbox" });
  for (const [locale, removeLabel, createLabel] of [
    ["ru", "Удалить агента", "Создать агента"],
    ["kk", "Агентті жою", "Агент жасау"],
    ["en", "Delete agent", "Create agent"],
  ]) {
    await setAgentLanguage(page, session, locale);
    await page.goto(`/app/ai-agents/${bot.id}/advanced`);
    const remove = page.getByTestId("ai-agent-editor").getByRole("button", { name: removeLabel, exact: true });
    await remove.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(`delete-${locale}.png`), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await session.read(`bots/${bot.id}`)).id).toBe(bot.id);
    await page.getByTestId("agent-navigation").getByRole("button", { name: createLabel, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("textbox")).toBeFocused();
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});

cleanupCreatedAgents();
