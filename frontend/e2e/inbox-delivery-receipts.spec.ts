import { expect, test } from "@playwright/test";
import type { InboxConversation, InboxMessage } from "../src/api/inbox";
import { crmSession } from "./support/crm-workspace";

test("webhook invalidation updates the two visible delivery receipts", async ({ page }) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable fixtures required");
  test.setTimeout(60_000);
  const session = await crmSession(page);
  const conversation = (await session.list<InboxConversation>("inbox/conversations"))[0];
  const created = new Date().toISOString();
  let message: InboxMessage = {
    id: 98100, conversation: conversation.id, direction: "outbound", sender_type: "manager",
    text: "Проверка доставки", status: "accepted", payload_json: { ycloud_status: "accepted" },
    delivery_attempts: 1, delivery_max_attempts: 5, created_at: created,
  };
  await page.route(`**/api/inbox/conversations/${conversation.id}/messages/**`, route =>
    route.fulfill({ json: { count: 1, next: null, previous: null, has_more: false, results: [message] } }));
  const pending: Array<() => void> = [];
  await page.route("**/api/notifications/events/**", async route => {
    if (new URL(route.request().url()).searchParams.get("stream") !== "inbox") return route.continue();
    await new Promise<void>(resolve => pending.push(resolve));
    await route.fulfill({ contentType: "text/event-stream", body: "event: changed\ndata: {}\n\n" }).catch(() => {});
  });
  try {
    await page.evaluate(() => localStorage.setItem("ai_smb_language", "ru"));
    await page.goto(`/app/conversations/${conversation.id}`);
    const bubble = page.locator('[data-message-id="98100"]');
    await expect(bubble.getByText("Проверка доставки")).toBeVisible();
    await expect(bubble.getByTestId("message-delivery-details")).toHaveCount(0);
    await expect(bubble).not.toContainText(/Попытки|Принято провайдером/);

    await expect.poll(() => pending.length).toBeGreaterThan(0);
    message = { ...message, status: "sent", sent_at: created };
    pending.shift()?.();
    await expect(bubble.getByText("Отправлено", { exact: true })).toBeVisible({ timeout: 3_000 });

    await expect.poll(() => pending.length).toBeGreaterThan(0);
    message = { ...message, read_at: created };
    pending.shift()?.();
    await expect(bubble.getByText("Прочитано", { exact: true })).toBeVisible({ timeout: 3_000 });
    await expect(bubble.getByText("Отправлено", { exact: true })).toHaveCount(0);
  } finally {
    pending.splice(0).forEach(resolve => resolve());
  }
});
