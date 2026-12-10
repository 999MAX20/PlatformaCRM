import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";

test.use({ actionTimeout: 10_000 });

// RFC 6238 public fixture secret, shared only with the isolated database seed.
function testCode(offset = 0) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const digest = createHmac("sha1", "12345678901234567890").update(counter).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("platform AI administrator publishes rules and filters technical failures", async ({ page }, info) => {
  test.skip(process.env.E2E_PLATFORM_AI !== "1" || process.env.ZANI_QUALITY_GATE !== "1", "Requires the isolated platform AI fixture");
  test.setTimeout(90_000);
  await page.goto("/login");
  await page.locator('form input[type="email"]').fill("platform_admin@example.com");
  await page.locator('form input[type="password"]').fill(process.env.E2E_PASSWORD || "ZaniTest123!");
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/mfa/);
  await page.getByLabel("Код подтверждения").fill(testCode(-1));
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/platform/);

  await page.getByRole("link", { name: "ИИ платформы", exact: true, includeHidden: false }).click();
  await page.mouse.move(400, 180);
  await expect(page.getByTestId("platform-sidebar")).toHaveCSS("width", "64px");
  const booking = page.getByRole("checkbox", { name: /Предложение записи после цены/ });
  await expect(booking).not.toBeChecked();
  await booking.check();
  await page.getByLabel("Код подтверждения").fill(testCode());
  const saved = page.waitForResponse(response => response.url().endsWith("/api/platform/ai/rules/") && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText("Версия 2").first()).toBeVisible();
  await page.reload();
  await expect(booking).toBeChecked();
  await page.screenshot({ path: info.outputPath("rules-desktop.png"), fullPage: true });

  await page.getByRole("tab", { name: "Журнал вызовов" }).click();
  await expect(page.getByText("provider_timeout")).toBeVisible();
  await page.getByRole("combobox", { name: /Результат/ }).click();
  await page.getByRole("option", { name: "Ошибки" }).click();
  await expect(page.getByRole("row")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("calls-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const error = page.getByText("provider_timeout");
  await error.scrollIntoViewIfNeeded();
  await expect(error).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("calls-mobile.png"), fullPage: true });
});
