import { openAgentSection } from "./support/agent-navigation";
import { expect, test } from "@playwright/test";
import { cleanupCreatedAgents, crmSession, setAgentLanguage } from "./support/agent-session";
import type { Bot, BusinessKnowledgeItem } from "../src/types";

test.beforeEach(({ page }) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Requires isolated fixtures");
  page.setDefaultTimeout(15_000);
  test.setTimeout(180_000);
});

test("new agents isolate private knowledge and explicitly connect shared materials", async ({ page }, info) => {
  const session = await crmSession(page);
  const shared = await session.create<BusinessKnowledgeItem>("ai/knowledge-items", { title: `Legacy shared material ${Date.now()}`, content: "Shared only when connected" });
  const first = await session.create<Bot>("bots", { name: "Isolated First" });
  const second = await session.create<Bot>("bots", { name: "Isolated Second" });
  await session.create("ai/agent-profiles", { bot: first.id, name: first.name, system_prompt: "First agent private instructions" });
  await page.goto(`/app/ai-agents/${first.id}/knowledge`);
  const editor = page.getByTestId("ai-agent-editor");
  await expect(editor.getByText(shared.title, { exact: true })).toHaveCount(0);
  const privateTitle = "First agent private material";
  await editor.getByRole("button", { name: "Добавить знание", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /^Название/ }).fill(privateTitle);
  await dialog.getByRole("textbox", { name: /^Содержание/ }).fill("Private facts for first agent only");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(editor.getByText(privateTitle, { exact: true })).toBeVisible();
  const own = (await session.read("ai/knowledge-items", { agent: first.id })).results.find((item: BusinessKnowledgeItem) => item.title === privateTitle);
  expect(own.bot).toBe(first.id);
  await editor.getByRole("button", { name: "Из библиотеки бизнеса", exact: true }).click();
  const sharedRow = dialog.locator("article").filter({ hasText: shared.title });
  await expect(sharedRow.getByRole("button", { name: "Подключить", exact: true })).toBeDisabled();
  await sharedRow.getByRole("checkbox").check();
  await page.route(`**/api/ai/knowledge-items/${shared.id}/connection/`, route => route.fulfill({ status: 503, json: { detail: "Temporary connection failure" } }));
  await sharedRow.getByRole("button", { name: "Подключить", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.unroute(`**/api/ai/knowledge-items/${shared.id}/connection/`);
  await sharedRow.getByRole("button", { name: "Подключить", exact: true }).click();
  await expect(sharedRow).toHaveCount(0);
  await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(editor.getByText(shared.title, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("explicit-knowledge.png"), fullPage: true });
  if (await page.getByTestId("agent-picker-trigger").count()) await page.getByTestId("agent-picker-trigger").click();
  await page.getByTestId("agent-navigation").getByRole("option", { name: /Isolated Second/ }).click();
  await openAgentSection(page, "Инструкции");
  await editor.getByText("Дополнительные особенности бизнеса", { exact: true }).click();
  await expect(editor.getByRole("textbox", { name: "Особенности бизнеса", exact: true })).toHaveValue("");
  await openAgentSection(page, "Знания");
  await expect(editor.getByText(privateTitle, { exact: true })).toHaveCount(0);
  await expect(editor.getByText(shared.title, { exact: true })).toHaveCount(0);
  await expect.poll(async () => (await session.read("ai/knowledge-items", { agent: second.id })).count).toBe(0);
  if (await page.getByTestId("agent-picker-trigger").count()) await page.getByTestId("agent-picker-trigger").click();
  await page.getByTestId("agent-navigation").getByRole("option", { name: /Isolated First/ }).click();
  await openAgentSection(page, "Знания");
  await expect(editor.getByText(shared.title, { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Отключить", exact: true }).click();
  await expect(editor.getByText(shared.title, { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(editor.getByText(privateTitle, { exact: true })).toBeVisible();
  await expect(editor.getByText(shared.title, { exact: true })).toHaveCount(0);
  await openAgentSection(page, "Дополнительно");
  await editor.getByRole("button", { name: "Удалить агента", exact: true }).click();
  await dialog.getByRole("button", { name: "Удалить агента", exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(`/ai-agents/${first.id}/`));
  const replacement = await session.create<Bot>("bots", { name: "Isolated Replacement" });
  await page.goto(`/app/ai-agents/${replacement.id}/knowledge`);
  await expect(editor.getByRole("heading", { name: "Знания агента", exact: true })).toBeVisible();
  await expect(editor.getByText(privateTitle, { exact: true })).toHaveCount(0);
  await expect(editor.getByText(shared.title, { exact: true })).toHaveCount(0);
  expect((await session.read("ai/knowledge-items", { agent: replacement.id })).count).toBe(0);
  expect((await session.read("ai/knowledge-items")).results.some((item: BusinessKnowledgeItem) => item.id === shared.id)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("shared knowledge picker has localized keyboard and empty states", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await session.create<Bot>("bots", { name: "Knowledge locales" });
  await page.route("**/api/ai/knowledge-items/?business=**", route => route.fulfill({ json: { count: 0, next: null, previous: null, results: [] } }));
  for (const [locale, label] of [["ru", "Из библиотеки бизнеса"], ["kk", "Бизнес кітапханасынан"], ["en", "From business library"]]) {
    await setAgentLanguage(page, session, locale);
    await page.goto(`/app/ai-agents/${bot.id}/knowledge`);
    const trigger = page.getByRole("button", { name: label, exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: label, exact: true })).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("status")).toBeVisible();
    await page.screenshot({ path: info.outputPath(`shared-${locale}.png`), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
});

cleanupCreatedAgents();
