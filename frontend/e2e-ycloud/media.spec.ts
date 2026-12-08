import { expect, test } from "@playwright/test";

test.beforeEach(() => {
  test.setTimeout(60_000);
});

test("independent profile switches have keyboard controls and visible hints", async ({ page }, info) => {
  await page.goto("/e2e-ycloud/fixture.html?media", { waitUntil: "domcontentloaded" });
  const region = page.getByRole("region", { name: "Вложения WhatsApp" });
  const audio = region.getByRole("switch", { name: "Поддержка аудиосообщений" });
  const files = region.getByRole("switch", { name: "Поддержка файлов" });
  await expect(audio).not.toBeChecked();
  await expect(files).not.toBeChecked();
  await expect(audio).toHaveAccessibleDescription(/до 60 секунд/);
  await expect(files).toHaveAccessibleDescription(/передаёт их сотруднику/);
  await audio.focus();
  await page.keyboard.press("Space");
  await expect(audio).toBeChecked();
  await expect(audio).toBeFocused();
  await expect(files).not.toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(files).toBeChecked();
  await expect(audio).toBeChecked();
  await region.screenshot({ path: info.outputPath("profile-switches.png") });
  for (const [language, title] of [["kk", "WhatsApp тіркемелері"], ["en", "WhatsApp attachments"]]) {
    await page.goto(`/e2e-ycloud/fixture.html?media&readonly&lang=${language}`, { waitUntil: "domcontentloaded" });
    const translated = page.getByRole("region", { name: title });
    await expect(translated.getByRole("switch").first()).toBeDisabled();
    await expect(translated.getByRole("switch").last()).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
  }
});

test("inbox shows extraction states, transcript and recovers after a file request fails", async ({ page }, info) => {
  let attempts = 0;
  await page.route("**/api/file-attachments/7/download/", route => {
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 503 });
    // A short synthetic, silent PCM clip. No customer data.
    return route.fulfill({ contentType: "audio/wav", body: Buffer.from("UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==", "base64") });
  });
  await page.goto("/e2e-ycloud/fixture.html?media", { waitUntil: "domcontentloaded" });
  const inbox = page.getByTestId("media-inbox-fixture");
  await expect(inbox.locator("[data-conversation-id='1']")).toContainText("Документ");
  await expect(inbox.getByText("Вложение обрабатывается")).toBeVisible();
  await expect(inbox.getByText("Файл заблокирован проверкой безопасности")).toBeVisible();
  await expect(inbox.getByText("Распознавание этого формата недоступно")).toBeVisible();
  await inbox.getByText("Расшифровка", { exact: true }).click();
  await expect(inbox.getByText("Хочу записаться завтра в 19:00.")).toBeVisible();
  const listen = inbox.getByRole("button", { name: "Прослушать" });
  await listen.click();
  await expect(inbox.getByRole("alert")).toContainText("Попробуйте ещё раз");
  await listen.click();
  await expect(inbox.locator("audio")).toHaveAttribute("src", /^blob:/);
  await expect(inbox.getByRole("alert")).toHaveCount(0);
  await expect(inbox.getByRole("button", { name: "Скачать" })).toHaveCount(1);
  await inbox.screenshot({ path: info.outputPath("inbox-media.png") });
});
