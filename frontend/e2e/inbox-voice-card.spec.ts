import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

const fixturePath = process.env.INBOX_VOICE_FIXTURE;
const fixture = fixturePath ? JSON.parse(readFileSync(fixturePath, "utf8")) as {
  conversation: number;
  ready: number;
  blocked: number;
  attachment: number;
} : null;

test("the voice message shows its waveform and duration before play", async ({ page }, info) => {
  test.skip(!fixture || process.env.ZANI_QUALITY_GATE !== "1", "Requires an isolated inbox with a checked Ogg fixture");
  const { conversation, ready, blocked, attachment } = fixture!;
  await crmSession(page);
  const endpoint = `**/api/file-attachments/${attachment}/download/`;
  const requests: string[] = [];
  await page.route(endpoint, route => {
    requests.push(route.request().headers().authorization || "");
    return route.continue();
  });
  await page.goto(`/app/conversations/${conversation}`);
  const card = (id: number) => page.locator(`[data-message-id="${id}"]`).getByTestId("conversation-message-bubble");
  const voice = card(ready);
  const controls = voice.getByRole("button", { name: ru["conversations.media.listen"] });
  const pause = voice.getByRole("button", { name: ru["conversations.media.pause"] });
  const download = voice.getByRole("button", { name: ru["conversations.media.download"] });
  const slider = voice.getByRole("slider", { name: ru["conversations.media.position"] });
  await expect(controls).toBeVisible();
  await expect(voice.locator("[data-voice-waveform] > span")).toHaveCount(44);
  await expect(slider).toHaveAttribute("aria-valuetext", /^0:00 \/ 0:09$/);
  await expect(voice.locator("audio")).toHaveJSProperty("paused", true);
  await expect(voice.locator("audio")).toHaveJSProperty("currentTime", 0);
  expect(requests).toHaveLength(1);
  await expect(download).toBeVisible();
  await expect(download).toHaveText("");
  const timestamp = download.locator("..").getByText(/^\d{2}:\d{2}$/);
  const timeBox = (await timestamp.boundingBox())!;
  const buttonBox = (await download.boundingBox())!;
  expect(Math.abs(timeBox.y + timeBox.height / 2 - buttonBox.y - buttonBox.height / 2)).toBeLessThan(3);
  await expect(card(blocked).getByTestId("attachment-scan-status")).toHaveAttribute("data-scan-status", "infected");
  await expect(card(blocked).getByRole("button", { name: ru["conversations.media.download"] })).toHaveCount(0);
  await expect(card(blocked).locator("audio")).toHaveCount(0);
  await voice.screenshot({ path: info.outputPath("voice-before-play.png") });

  await controls.press("Enter");
  await expect(pause).toBeVisible();
  await pause.click();
  await expect(voice.locator("audio")).toHaveJSProperty("paused", true);
  await slider.press("End");
  await expect.poll(() => voice.locator("audio").evaluate((element: HTMLAudioElement) =>
    Math.abs(element.currentTime - element.duration))).toBeLessThan(0.1);
  await slider.press("Home");
  await expect(voice.locator("audio")).toHaveJSProperty("currentTime", 0);
  await voice.getByRole("button", { name: /1×/ }).click();
  await expect(voice.locator("audio")).toHaveJSProperty("playbackRate", 1.5);
  await voice.locator("summary").click();
  await expect(voice.getByText("Хочу записаться на консультацию.")).toBeVisible();
  await voice.screenshot({ path: info.outputPath("voice-waveform.png") });
  const received = page.waitForEvent("download");
  await download.click();
  expect((await received).suggestedFilename()).toBe("whatsapp-audio.ogg");
  expect(requests).toHaveLength(2);
  for (const header of requests) expect(header).toMatch(/^Bearer /);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual((await page.viewportSize())!.width);
});

test("an unavailable preload can be retried without losing the play action", async ({ page }) => {
  test.skip(!fixture || process.env.ZANI_QUALITY_GATE !== "1", "Requires an isolated inbox with a checked Ogg fixture");
  const { conversation, ready, attachment } = fixture!;
  await crmSession(page);
  let downloads = 0;
  let completePreload: () => void = () => {};
  const preload = new Promise<void>(resolve => { completePreload = resolve; });
  await page.route(`**/api/file-attachments/${attachment}/download/`, async route => {
    downloads++;
    if (downloads === 1) {
      await preload;
      await route.fulfill({ status: 503 });
    } else {
      await route.continue();
    }
  });
  await page.goto(`/app/conversations/${conversation}`);
  const voice = page.locator(`[data-message-id="${ready}"]`).getByTestId("conversation-message-bubble");
  const play = voice.getByRole("button", { name: ru["conversations.media.listen"] });
  try {
    await expect(play).toHaveAttribute("aria-busy", "true");
    await play.click();
  } finally {
    completePreload();
  }
  await expect(voice.getByRole("alert")).toHaveText(ru["conversations.media.openFailed"]);
  await expect(voice.locator("audio")).toHaveJSProperty("paused", true);
  await play.press("Enter");
  await expect(voice.getByRole("button", { name: ru["conversations.media.pause"] })).toBeVisible();
  await expect(voice.locator("[data-voice-waveform] > span")).toHaveCount(44);
  expect(downloads).toBe(2);
});
