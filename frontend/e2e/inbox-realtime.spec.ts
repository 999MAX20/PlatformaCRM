import { expect, test } from "@playwright/test";

import type { InboxConversation, PaginatedInboxMessageResponse } from "../src/api/inbox";
import { realtimeIntervals } from "../src/lib/realtime";
import { crmSession } from "./support/crm-workspace";

test("Inbox shows the inbound message before the agent has replied", async ({ page }, info) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable Inbox fixture required");
  const session = await crmSession(page);
  const conversation = (await session.list<InboxConversation>("inbox/conversations"))[0];
  const original: PaginatedInboxMessageResponse = await session.read(
    `inbox/conversations/${conversation.id}/messages`,
  );
  const sample = original.results[0];
  expect(sample).toBeTruthy();
  const inboundText = "Synthetic patient asks for a consultation";
  const replyText = "Synthetic agent replied when ready";
  const inbound = {
    ...sample, id: 987651, text: inboundText, direction: "inbound", sender_type: "client",
    created_at: new Date().toISOString(), payload_json: {},
  };
  const reply = {
    ...sample, id: 987652, text: replyText, direction: "outbound", sender_type: "bot",
    created_at: new Date().toISOString(), payload_json: {},
  };
  let phase = 0;
  let requests = 0;
  await page.route(`**/api/inbox/conversations/${conversation.id}/messages/**`, route => {
    requests += 1;
    const extra = phase === 2 ? [inbound, reply] : phase === 1 ? [inbound] : [];
    return route.fulfill({ json: { ...original, count: original.count + extra.length, results: [...original.results, ...extra] } });
  });
  await page.addInitScript(pollingIntervals => {
    const nativeInterval = window.setInterval.bind(window);
    window.setInterval = (handler, delay, ...args) =>
      delay !== undefined && pollingIntervals.includes(delay) ? 0 : nativeInterval(handler, delay, ...args);
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (typeof input !== "string" || !input.startsWith("/api/notifications/events/") ||
          new URL(input, location.origin).searchParams.get("stream") !== "inbox") return nativeFetch(input, init);
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          window.addEventListener("test-inbox-changed", () => {
            controller.enqueue(encoder.encode("event: changed\ndata: {}\n\n"));
          });
          document.documentElement.dataset.inboxStream = "open";
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    };
  }, [realtimeIntervals.inboxMessagesMs, realtimeIntervals.inboxConversationsMs]);
  await page.goto(`/app/conversations?conversation=${conversation.id}`);
  await expect(page.locator("html")).toHaveAttribute("data-inbox-stream", "open");
  await expect(page.getByTestId("inbox-action-composer")).toBeVisible();
  const count = requests;
  phase = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("test-inbox-changed")));
  await expect.poll(() => requests, { timeout: 2_500 }).toBeGreaterThan(count);
  await expect(page.getByText(inboundText, { exact: true }).last()).toBeVisible({ timeout: 2_500 });
  await expect(page.getByText(replyText, { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("inbound-before-reply.png"), animations: "disabled" });
  phase = 2;
  await page.evaluate(() => window.dispatchEvent(new Event("test-inbox-changed")));
  await expect(page.getByText(replyText, { exact: true }).last()).toBeVisible({ timeout: 2_500 });
});
