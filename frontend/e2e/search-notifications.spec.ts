import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import AxeBuilder from "@axe-core/playwright";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";

requireIsolatedEnvironment();
const dictionaries = { ru, kk, en };
type Role = "reception" | "doctor" | "head";

async function openNotifications(page: Page, role: Role, language: keyof typeof dictionaries, viewport: { width: number; height: number }) {
  execFileSync(process.env.E2E_PYTHON!, ["e2e/search-notifications-runtime.py", "ensure-tasks", role, language], { env: process.env });
  await page.setViewportSize(viewport);
  // No ASGI broker in this fixture; keep real REST reads and exercise fallback.
  await page.route("**/api/notifications/events/**", route => route.fulfill({ status: 404, body: "" }));
  await page.addInitScript(value => localStorage.setItem("ai_smb_language", value), language);
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(`arrival-${role}@example.test`);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  const auth = page.waitForResponse(r => r.url().endsWith("/api/auth/token/") && r.request().method() === "POST");
  await page.locator('form button[type="submit"]').click();
  const headers = { Authorization: `Bearer ${(await (await auth).json()).access}` };
  await expect(page).toHaveURL(/\/app\//);
  await expect(page.getByTestId("header-notifications-trigger")).toBeVisible({ timeout: 60_000 });
  await page.goto("/app/notifications");
  await expect(page.getByTestId("notifications-page")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("personal-arrival-card")).toHaveCount(0);
  return headers;
}

for (const role of ["reception", "doctor", "head"] as const) for (const mobile of [false, true]) {
  const language = mobile ? role === "doctor" ? "kk" : "en" : "ru";
  test(`${role} ${language} ${mobile ? "mobile" : "desktop"}: real search, personal arrival, categories and receipt recovery`, async ({ page }, info) => {
    test.setTimeout(150_000);
    const t = dictionaries[language];
    const headers = await openNotifications(page, role, language, mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 });
    const root = `${process.env.E2E_API_BASE_URL}/api/notifications/`;
    const prefs = await page.request.get(`${root}personal-preferences/?business=1`, { headers });
    expect(prefs.status()).toBe(200);
    const categories = (await prefs.json()).map((item: { category: string }) => item.category);
    expect(categories).toEqual(expect.arrayContaining(["appointments", "reception"]));
    expect(categories.includes("participation")).toBe(role !== "reception");
    expect(categories.includes("messages")).toBe(role !== "doctor");
    const manager = await page.request.get(`${root}announcements/?business=1`, { headers });
    expect(manager.status()).toBe(403);

    if (mobile) await page.getByRole("button", { name: t["search.aria"], exact: true }).click();
    const search = page.getByRole("searchbox");
    await search.fill(`Проверить запись ${role}`);
    await expect(search).toHaveAttribute("type", "text");
    await expect(page.getByRole("button", { name: t["search.clear"], exact: true })).toHaveCount(1);
    const results = page.getByRole("region", { name: t["search.aria"], exact: true });
    await expect(results.locator("[data-search-result]")).toHaveCount(50);
    if (role === "doctor") {
      await search.fill("Проверить запись reception");
      await expect(results.locator("[data-search-result]")).toHaveCount(0);
      await expect(results).toContainText(t["search.empty"]);
      await search.fill(`Проверить запись ${role}`);
      await expect(results.locator("[data-search-result]")).toHaveCount(50);
    }
    await results.getByRole("button", { name: new RegExp(t["common.showMore"]) }).click();
    await expect(results.locator("[data-search-result]")).toHaveCount(65);
    await search.press("ArrowDown");
    await expect(results.locator("[data-search-result]").first()).toBeFocused();
    await page.screenshot({ path: info.outputPath("search.png") });
    await page.getByRole("button", { name: t["search.clear"], exact: true }).click();
    await expect(search).toHaveValue(""); await expect(search).toBeFocused();
    await search.press("Escape");

    const beforeArrival = await (await page.request.get(`${root}summary/?business=1&surface=bell`, { headers })).json();
    const { id } = JSON.parse(execFileSync(process.env.E2E_PYTHON!, ["e2e/search-notifications-runtime.py", "arrive", role], { encoding: "utf8", env: process.env }));
    // Exercise the real polling fallback when the fixture has no SSE broker.
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    const card = page.getByTestId("personal-arrival-card");
    await expect(card).toHaveCount(1);
    await expect(page.getByTestId("header-notifications-trigger")).toContainText(String(beforeArrival.unread + 1));
    await expect(card).toContainText(t["notification.card.fallback.title"]);
    await expect(card).not.toContainText("Изменилось время приёма");
    await expect.poll(() => card.evaluate(node => !node.closest("[data-entering]"))).toBe(true);
    const geometry = await card.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const button = node.querySelector(".platforma-arrival-actions button")!.getBoundingClientRect();
      return { width: rect.width, right: rect.right, bottom: rect.bottom, viewportWidth: innerWidth, viewportHeight: innerHeight,
        contained: button.top >= rect.top && button.bottom <= rect.bottom, scrolling: node.scrollHeight > node.clientHeight + 1 };
    });
    expect(geometry.width).toBeLessThanOrEqual(382);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight);
    expect(geometry.contained).toBe(true); expect(geometry.scrolling).toBe(false);
    expect((await new AxeBuilder({ page }).include('[data-testid="personal-arrival-card"]').withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
    await page.screenshot({ path: info.outputPath("arrival.png") });
    await card.getByRole("button", { name: t["common.close"], exact: true }).click();
    await expect(card).toHaveCount(0);
    expect((await (await page.request.get(`${root}${id}/?business=1`, { headers })).json()).read_at).toBeNull();
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await page.waitForLoadState("networkidle");
    await expect(card).toHaveCount(0);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(card).toHaveCount(0);
    await page.goto("/app/account#notifications");
    const preferences = page.locator("#notifications");
    const cardsSwitch = preferences.getByRole("switch", { name: t["notification.cardsEnabled"], exact: true });
    await expect(cardsSwitch).toHaveAttribute("aria-checked", "true");
    await cardsSwitch.click(); await expect(cardsSwitch).toHaveAttribute("aria-checked", "false");
    await cardsSwitch.click(); await expect(cardsSwitch).toHaveAttribute("aria-checked", "true");
    const appointmentsSwitch = preferences.getByRole("switch", { name: t["notification.category.appointments"], exact: true });
    await expect(appointmentsSwitch).toHaveAttribute("aria-checked", "true");
    await appointmentsSwitch.click(); await expect(appointmentsSwitch).toHaveAttribute("aria-checked", "false");
    await appointmentsSwitch.click(); await expect(appointmentsSwitch).toHaveAttribute("aria-checked", "true");
    await preferences.screenshot({ path: info.outputPath("preferences.png") });
    if (mobile) {
      // Tall settings cards require page scrolling; the final category must stay
      // reachable above the fixed navigation, not just exist below the viewport.
      const lastCategory = preferences.getByRole("switch").last();
      await lastCategory.scrollIntoViewIfNeeded();
      await lastCategory.click(); await expect(lastCategory).toHaveAttribute("aria-checked", "false");
      await lastCategory.click(); await expect(lastCategory).toHaveAttribute("aria-checked", "true");
      await page.screenshot({ path: info.outputPath("preferences-last-category.png") });
    }
    await page.goto("/app/notifications");
    await expect(page.getByTestId("notifications-page")).toBeVisible();
    await page.screenshot({ path: info.outputPath("center.png") });
    await page.getByTestId("header-notifications-trigger").click();
    const row = page.getByTestId("notification-menu-row").filter({ hasText: t["notification.work.appointments"] }).filter({ hasText: t["notification.priority.high"] }).first();
    await expect(row).toBeVisible();
    await page.route(`**/api/notifications/${id}/mark-read/**`, route => route.fulfill({ status: 503, json: { detail: "Synthetic receipt outage" } }));
    const failedReceipt = page.waitForResponse(response => response.url().includes(`/api/notifications/${id}/mark-read/`) && response.status() === 503);
    await row.getByRole("button").first().click();
    await expect(page).toHaveURL(/\/app\/appointments\/\d+/);
    await failedReceipt;
  });
}

for (const viewport of [{ width: 1440, height: 700 }, { width: 390, height: 844 }]) {
  test(`persistent personal stack stays still and the top card closes at ${viewport.width}px`, async ({ page }, info) => {
    test.setTimeout(150_000);
    const mobile = viewport.width < 768;
    const language = mobile ? "en" : "ru";
    const headers = await openNotifications(page, "head", language, viewport);
    const pending: number[] = [];
    for (let index = 0; index < (mobile ? 2 : 5); index++) {
      const { id } = JSON.parse(execFileSync(process.env.E2E_PYTHON!,
        ["e2e/search-notifications-runtime.py", "arrive", "head", "normal"], { encoding: "utf8", env: process.env }));
      pending.push(id);
    }
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    const cards = page.getByTestId("personal-arrival-card");
    await expect(cards).toHaveCount(pending.length);
    const visible = page.locator(".platforma-notification-slot:not([data-queued]):not([data-entering])").getByTestId("personal-arrival-card");
    await expect(visible).toHaveCount(mobile ? 1 : 4);
    await cards.evaluateAll(nodes => nodes.forEach((node, index) => node.setAttribute("data-stack-probe", String(index))));
    const placements = () => visible.evaluateAll(nodes => nodes.map(node => {
      const { top, height } = node.getBoundingClientRect();
      return { id: node.getAttribute("data-stack-probe"), top, height };
    }));
    await page.clock.install();
    const initial = await placements();
    const closes = visible.getByRole("button", { name: dictionaries[language]["common.close"], exact: true });
    for (let index = initial.length - 1; index >= 0; index--) {
      await closes.nth(index).hover();
      await page.clock.runFor(250);
      expect(await placements()).toEqual(initial);
    }
    const topClose = closes.last();
    await topClose.focus();
    await page.clock.runFor(250);
    expect(await placements()).toEqual(initial);
    await expect(topClose).toBeFocused();
    await page.getByTestId("header-notifications-trigger").focus();
    await page.mouse.move(0, 0);
    await page.clock.fastForward(20_000);
    expect(await placements()).toEqual(initial);
    await page.screenshot({ path: info.outputPath("persistent-stack.png") });
    await topClose.click();
    await expect(cards).toHaveCount(pending.length - 1);
    await expect(visible).toHaveCount(mobile ? 1 : 4);
    expect((await placements()).some(({ id }) => id === initial.at(-1)!.id)).toBe(false);
    const root = `${process.env.E2E_API_BASE_URL}/api/notifications/`;
    const receipts = await Promise.all(pending.map(id => page.request.get(`${root}${id}/?business=1`, { headers })));
    for (const receipt of receipts) {
      expect(receipt.ok()).toBe(true);
      expect((await receipt.json()).read_at).toBeNull();
    }
  });
}
