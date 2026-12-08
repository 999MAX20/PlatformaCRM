import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { crmSession } from "./support/crm-workspace";
import { aiAgents as ru } from "../src/lib/i18n/ru/aiAgents";
import { aiAgents as kk } from "../src/lib/i18n/kk/aiAgents";
import { aiAgents as en } from "../src/lib/i18n/en/aiAgents";
import { ai as safetyRu } from "../src/lib/i18n/ru/ai";
import { ai as safetyKk } from "../src/lib/i18n/kk/ai";
import { ai as safetyEn } from "../src/lib/i18n/en/ai";
import type { Bot } from "../src/types";

for (const locale of ["ru", "kk", "en"] as const) {
  test(`actions localized keyboard and layout ${locale}`, async ({ page }, info) => {
    test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable API required");
    const session = await crmSession(page);
    const dict = { ru, kk, en }[locale];
    const safety = { ru: safetyRu, kk: safetyKk, en: safetyEn }[locale];
    const bot = await session.create<Bot>("bots", { name: "Actions acceptance", status: "draft", settings_json: {
      auto_crm_pipeline: { mode: "customer_actions", enabled: true, auto_send_reply: false,
        task_creation_policy: "staff_confirmation", appointment_creation_policy: "staff_confirmation", create_appointment: true },
      customer_safety: { allow_first_off_topic: false, off_topic_handoff_after: 2 },
    } });
    try {
      await session.create("ai/agent-profiles", { bot: bot.id, name: bot.name, is_active: true,
        role_description: "Administrator", allowed_tools_json: { tools: ["create_client", "create_task", "create_appointment"] } });
      await page.evaluate(value => localStorage.setItem("ai_smb_language", value), locale);
      await page.goto(`/app/ai-agents/${bot.id}/actions`);
      const editor = page.getByTestId("ai-agent-editor");
      await expect(editor).toBeVisible();
      const openGroup = async (key: "replies" | "tasks" | "handoff") => {
        await editor.locator("summary").filter({ has: page.getByText(dict[`aiAgents.actions.group.${key}`], { exact: true }) }).click();
      };
      await openGroup("replies");
      const autoReply = editor.getByRole("switch", { name: dict["aiAgents.control.autoReplyTitle"] });
      const reschedule = editor.getByRole("switch", { name: dict["aiAgents.actions.appointmentChanges.reschedule"] });
      const cancel = editor.getByRole("switch", { name: dict["aiAgents.actions.appointmentChanges.cancel"] });
      await expect(reschedule).not.toBeChecked();
      await expect(cancel).not.toBeChecked();
      await expect(reschedule).toBeDisabled();
      await autoReply.click();
      await reschedule.focus();
      await page.keyboard.press("Space");
      await expect(reschedule).toBeChecked();
      await expect(cancel).not.toBeChecked();
      await openGroup("tasks");
      const task = editor.getByRole("combobox", { name: new RegExp(`^${dict["aiAgents.actions.task"]} `) });
      await task.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("listbox")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(task).toBeFocused();
      await expect(page.getByRole("listbox")).toHaveCount(0);
      await openGroup("handoff");
      const handoffReply = editor.getByRole("textbox", { name: safety["customerSafety.handoffReply"] });
      await handoffReply.fill("Please wait for our reply.");
      const offTopic = editor.getByRole("combobox", { name: safety["customerSafety.offTopicLimit"] });
      const count = (value: number) => safety["customerSafety.offTopicCount"].replace("{count}", String(value));
      await expect(offTopic).toContainText(count(2));
      await offTopic.click();
      await expect(page.getByRole("option")).toHaveCount(3);
      await page.getByRole("option", { name: count(3), exact: true }).click();
      await expect(offTopic).toBeFocused();
      await expect(offTopic).toContainText(count(3));
      await editor.getByRole("button", { name: dict["aiAgents.saveChanges"], exact: true }).click();
      await expect.poll(async () => (await session.read(`bots/${bot.id}`)).settings_json.customer_safety).toMatchObject({
        handoff_reply: "Please wait for our reply.", off_topic_handoff_after: 3,
      });
      await page.reload();
      await expect(reschedule).toBeChecked();
      await expect(cancel).not.toBeChecked();
      await reschedule.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${locale}-appointment-changes.png`) });
      await openGroup("handoff");
      await expect(handoffReply).toHaveValue("Please wait for our reply.");
      await expect(offTopic).toContainText(count(3));
      await handoffReply.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${locale}-handoff.png`) });
      await page.locator("summary").filter({ hasText: /Лимиты|шектеу|limits/i }).click();
      await expect(editor.getByRole("spinbutton")).toHaveCount(5);
      for (const zoom of locale === "ru" ? [100, 200] : [100]) {
        await page.evaluate(value => { document.documentElement.style.fontSize = `${value}%`; window.scrollTo(0, 0); }, zoom);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${locale}-${zoom}-top.png`) });
        await offTopic.scrollIntoViewIfNeeded();
        await offTopic.click();
        await expect(page.getByRole("listbox")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(offTopic).toBeFocused();
        await page.screenshot({ path: info.outputPath(`${locale}-${zoom}-safety.png`) });
        await editor.getByRole("textbox").last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`${locale}-${zoom}-bottom.png`) });
      }
      const results = await new AxeBuilder({ page }).include('[data-testid="ai-agent-editor"]').withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(results.violations).toEqual([]);
    } finally {
      const response = await page.request.delete(`${process.env.E2E_API_BASE_URL}/api/bots/${bot.id}/`, { headers: session.headers });
      expect(response.ok()).toBeTruthy();
    }
  });
}
