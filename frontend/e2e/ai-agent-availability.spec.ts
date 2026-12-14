import { expect, test } from "@playwright/test";
import { cleanupCreatedAgents, crmSession } from "./support/agent-session";
import { aiAgents as ru } from "../src/lib/i18n/ru/aiAgents";
import type { Bot } from "../src/types";

cleanupCreatedAgents();

test("calendar view without write resolves the instruction conflict", async ({ page }, info) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable API required");
  const session = await crmSession(page);
  const bot = await session.create<Bot>("bots", { name: "Администратор", status: "draft", settings_json: {
    auto_crm_pipeline: { mode: "customer_actions", enabled: true, auto_send_reply: true, create_appointment: false },
  } });
  await session.create("ai/agent-profiles", { bot: bot.id, name: bot.name, is_active: true,
    role_description: "Администратор", system_prompt: "Предложи до трёх доступных интервалов из календаря.",
    allowed_tools_json: { tools: ["handoff_to_manager"] } });
  await page.goto(`/app/ai-agents/${bot.id}/instructions`);
  const notice = page.getByRole("status").filter({ hasText: ru["aiAgents.conflict.times"] });
  await expect(notice).toBeVisible();
  await notice.getByRole("button").click();
  const toggle = page.getByRole("switch", { name: ru["aiAgents.actions.viewAvailability"], exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.focus();
  await page.screenshot({ path: info.outputPath("conflict.png") });
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await expect(notice).toHaveCount(0);
  await page.getByRole("button", { name: ru["aiAgents.saveChanges"], exact: true }).click();
  await expect.poll(async () => (await session.read(`bots/${bot.id}`)).settings_json).toMatchObject({
    view_availability: true, auto_crm_pipeline: { create_appointment: false },
  });
  await page.reload();
  await expect(toggle).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await toggle.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("availability-mobile.png") });
});
