import { expect, test } from "@playwright/test";

import type { InboxConversation } from "../src/api/inbox";
import { crmSession } from "./support/crm-workspace";

test("customer handoff is a business reply and the localized pause clears on resume", async ({ page }, info) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable fixtures required");
  test.setTimeout(90_000);
  const session = await crmSession(page);
  const original = (await session.list<InboxConversation>("inbox/conversations"))[0];
  let conversation = {
    ...original, status: "open" as const, bot_enabled: false, handoff_required: true,
    handoff_reason: "Manager review required: support.", ai_safety: undefined,
  };
  await page.route(/\/api\/inbox\/conversations\//, route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/inbox/conversations/") {
      return route.fulfill({ json: { count: 1, next: null, previous: null, results: [conversation] } });
    }
    if (url.pathname === `/api/inbox/conversations/${original.id}/ai-state/`) {
      expect(route.request().postDataJSON()).toMatchObject({ bot_enabled: true });
      conversation = { ...conversation, bot_enabled: true, handoff_required: false };
      return route.fulfill({ json: conversation });
    }
    if (url.pathname === `/api/inbox/conversations/${original.id}/`) {
      return route.fulfill({ json: conversation });
    }
    if (url.pathname === `/api/inbox/conversations/${original.id}/messages/`) {
      const system = { conversation: original.id, direction: "outbound", sender_type: "system",
        status: "sent", created_at: new Date().toISOString(), attachments: [] };
      return route.fulfill({ json: { count: 2, next: null, previous: null, results: [
        { ...system, id: 98001, text: "Внутреннее событие", payload_json: {} },
        { ...system, id: 98002, text: "Я передал обращение менеджеру.", payload_json: { customer_handoff_notice: 98000 } },
      ] } });
    }
    return route.continue();
  });
  await page.evaluate(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto(`/app/conversations/${original.id}`);
  const alert = page.getByTestId("inbox-bot-pause-alert");
  await expect(alert).toContainText("Диалог передан менеджеру");
  await expect(alert).toContainText("Агент на паузе");
  await expect(alert).not.toContainText("Manager review required");
  await expect(alert).toHaveCSS("border-left-width", "4px");
  const notice = page.locator('[data-message-sender="clinic"]');
  await expect(notice).toContainText("Я передал обращение менеджеру.");
  await expect(notice).toHaveCSS("justify-content", "flex-end");
  await expect(page.locator('[data-message-id="98001"]')).toContainText("Внутреннее событие");
  await expect(page.locator('[data-message-id="98001"] [data-message-sender="clinic"]')).toHaveCount(0);
  const header = page.getByTestId("inbox-thread-header");
  const resume = header.locator('[data-bot-state="paused"]');
  await page.screenshot({ path: info.outputPath("handoff-paused.png") });
  if (await resume.isVisible()) {
    await resume.click();
  } else {
    await expect(header.getByText("бот на паузе", { exact: true })).toBeVisible();
    await header.getByRole("button", { name: "Действия с диалогом", exact: true }).click();
    await page.getByRole("menuitem", { name: "Включить бота", exact: true }).click();
  }
  await expect(alert).toHaveCount(0);
  await expect(notice).toBeVisible();
  await page.screenshot({ path: info.outputPath("handoff-resumed.png") });
});
