import { expect, test, type Page } from "@playwright/test";
import type { CurrentUser, Notification } from "../src/types";
import { resetAccountPreferences } from "./support/account-preferences";

test.afterEach(async ({ request }) => resetAccountPreferences(request));

async function login(page: Page, email = process.env.E2E_OWNER_EMAIL || "business_owner@example.com") {
  await page.goto("/login");
  await page.locator('form input[type="email"]').fill(email);
  await page.locator('form input[type="password"]').fill(process.env.E2E_PASSWORD || "ZaniTest123!");
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app/);
}

test("start page persists, normal entry uses it and role limits available choices", async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  await login(page);
  await page.goto("/app/account");
  const card = page.locator("#interface");
  await card.getByRole("combobox", { name: /Стартовая страница/ }).click();
  await page.getByRole("option", { name: "Задачи", exact: true }).click();
  const saved = page.waitForResponse(response => response.url().endsWith("/api/auth/me/") && response.request().method() === "PATCH");
  await card.locator('button[type="submit"]').click();
  expect((await saved).request().postDataJSON()).toEqual({ preferences: { language: "ru", start_page: "tasks" } });
  await expect(card.getByRole("status")).toHaveText("Настройки сохранены.");
  await page.goto("/app");
  await expect(page).toHaveURL(/\/app\/tasks$/);
  await page.goto("/app/calendar");
  await expect(page).toHaveURL(/\/app\/calendar$/);
  // Wait for the authenticated page, not just the browser URL. An immediate
  // second document navigation can abort refresh-token rotation mid-response.
  await page.getByTestId("header-account-link").click();
  await expect(card).toBeVisible();
  const loggedOut = page.waitForResponse(response => response.url().includes("/api/auth/logout/") && response.request().method() === "POST");
  await page.getByTestId("merchant-logout").click();
  await loggedOut;
  await expect(page).toHaveURL(/\/login/);
  const entry = await context.newPage();
  await login(entry);
  await expect(entry).toHaveURL(/\/app\/tasks$/);
  await entry.close();
  await page.goto("/app/account");
  await card.getByRole("combobox", { name: /Стартовая страница/ }).click();
  await page.getByRole("option", { name: "Главная", exact: true }).click();
  await card.locator('button[type="submit"]').click();
  await expect(card.locator('button[type="submit"]')).toHaveCount(0);

  await page.route("**/api/auth/me/", async route => {
    const response = await route.fetch();
    const current = await response.json() as CurrentUser;
    const businessId = current.businesses[0].id;
    current.preferences!.start_page = "calendar";
    current.role = "staff";
    current.memberships = [{ business: businessId, role: "specialist", business_role: null, business_role_name: "", is_active: true }];
    current.effective_permissions = { [String(businessId)]: [{ resource: "tasks", action: "view", scope: "own" }] };
    const capability = current.capabilities?.[String(businessId)];
    if (capability) capability.modules = { ...capability.modules, ai: false };
    await route.fulfill({ response, json: current });
  });
  await page.reload();
  await expect(card.getByRole("button", { name: "Настройки Formy" })).toHaveCount(0);
  await card.getByRole("combobox", { name: /Стартовая страница/ }).click();
  await expect(page.getByRole("option")).toHaveText(["Главная", "Задачи"]);
  await page.keyboard.press("Escape");
  const access = page.getByTestId("account-access-summary");
  await access.locator("summary").click();
  await expect(access.getByText("Задачи", { exact: true })).toBeVisible();
  await expect(access.getByText("Свои записи", { exact: true })).toBeVisible();
  await expect(access.getByText("Календарь и записи", { exact: true })).toHaveCount(0);
  await expect(access.getByRole("button")).toHaveCount(0);
  await page.screenshot({ path: `../output/account-interface-access-${testInfo.project.name}.png`, fullPage: true });
  await page.goto("/app");
  await expect(page).toHaveURL(/\/app\/dashboard$/);
});

test("account opens Formy settings in place and only shows Save for changes", async ({ page }) => {
  await login(page);
  await page.goto("/app/account");
  const profile = page.locator("#profile");
  const name = profile.locator('input[autocomplete="name"]');
  const save = profile.getByRole("button", { name: "Сохранить", exact: true });
  await expect(name).toBeVisible();
  const initial = await name.inputValue();
  await expect(save).toHaveCount(0);
  await name.fill(`${initial} (черновик)`);
  await expect(save).toBeEnabled();
  const formySettings = page.getByRole("button", { name: "Настройки Formy", exact: true });
  await formySettings.click();
  const dialog = page.getByRole("dialog", { name: "Настройки Formy" });
  await expect(dialog.getByRole("combobox", { name: "Микрофон этого устройства" })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/account#formy-settings$/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(formySettings).toBeFocused();
  await expect(name).toHaveValue(`${initial} (черновик)`);
  await name.fill(initial);
  await expect(save).toHaveCount(0);
  await page.goto("/app/settings/voice");
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/app\/account#formy-settings$/);
});

test("active sessions group repeat sign-ins before paging and preserve revocation", async ({ page }) => {
  const session = (id: number, ip: number, userAgent = "Chrome/139 Windows", current = false) => ({
    id: String(id), is_current: current, user_agent: userAgent, ip_address: `192.0.2.${ip}`,
    created_at: new Date(Date.UTC(2026, 8, 30, 9, id)).toISOString(), last_seen_at: "2026-09-30T10:00:00Z",
  });
  const sessions = [
    ...Array.from({ length: 45 }, (_, index) => session(100 + index, 1)),
    session(1, 1, "Chrome/139 Windows", true),
    session(2, 1, "Firefox/139 Windows"),
    session(3, 2), session(4, 3), session(5, 4), session(6, 6), session(7, 6),
  ];
  await page.route("**/api/auth/sessions/", route => route.fulfill({ json: { available: true, sessions, legacy_count: 0 } }));
  await page.route(/\/api\/auth\/sessions\/[67]\/revoke\/$/, route => {
    expect(route.request().method()).toBe("POST");
    const id = route.request().url().split("/").at(-3);
    sessions.splice(sessions.findIndex(item => item.id === id), 1);
    return route.fulfill({ json: { ok: true } });
  });
  await login(page);
  await page.goto("/app/account");
  const list = page.getByRole("region", { name: "Активные сеансы" });
  await expect(list.getByTestId("account-session")).toHaveCount(5);
  await expect(list.getByText("IP: 192.0.2.1", { exact: true })).toHaveCount(2);
  await expect(list.getByText("Это устройство", { exact: true })).toHaveCount(1);
  await expect(list.getByText("IP: 192.0.2.6")).toHaveCount(0);
  await list.getByRole("button", { name: "Вперёд" }).click();
  await expect(list.getByTestId("account-session")).toHaveCount(1);
  await expect(list.getByText("IP: 192.0.2.6")).toBeVisible();
  await list.getByRole("button", { name: /^Завершить Chrome/ }).click();
  const dialog = page.getByRole("dialog", { name: "Завершить", exact: true });
  await dialog.getByRole("combobox", { name: "Дата и время входа" }).click();
  const selected = page.waitForResponse(/\/api\/auth\/sessions\/7\/revoke\/$/);
  await page.getByRole("option").last().click();
  await dialog.getByRole("button", { name: "Завершить", exact: true }).click();
  await selected;
  await expect(dialog).toHaveCount(0);
  await expect(list.getByTestId("account-session")).toHaveCount(1);
  await list.getByRole("button", { name: /^Завершить Chrome/ }).click();
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Завершить", exact: true }).click();
  await expect(list.getByTestId("account-session")).toHaveCount(5);
  await expect(list.getByRole("navigation")).toHaveCount(0);
});

test("notification batches play the same sound without replay or duplicates across tabs", async ({ page, context }) => {
  test.setTimeout(60_000);
  await context.addInitScript(() => {
    const state = window as typeof window & {
      soundStarts: number;
      pushNotificationChange?: () => void;
    };
    state.soundStarts = 0;
    class AudioContextStub {
      state = "running";
      currentTime = 0;
      destination = {};
      async resume() { this.state = "running"; }
      async decodeAudioData() { return {}; }
      createBufferSource() {
        return { buffer: null, connect() {}, disconnect() {}, start() { state.soundStarts += 1; }, onended: null };
      }
    }
    Object.defineProperty(window, "AudioContext", { value: AudioContextStub, configurable: true });
    const fetch = window.fetch.bind(window);
    window.fetch = (input, options) => {
      if (typeof input !== "string" || !input.startsWith("/api/notifications/events/?") || !input.includes("stream=personal")) {
        return fetch(input, options);
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          state.pushNotificationChange = () => controller.enqueue(new TextEncoder().encode("event: changed\n\n"));
        },
        cancel() { delete state.pushNotificationChange; },
      });
      return Promise.resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    };
  });
  const notice = (id: number, category: Notification["category"], event_code = ""): Partial<Notification> => ({
    id, category, event_code, send_at: "2026-09-30T10:00:00Z", read_at: null, kind: "work",
    action_url: "", status: "sent", priority: "normal", text: "",
  });
  let items = [notice(7001, "system")];
  const snapshot = /\/api\/notifications\/\?.*\bpage=1\b/;
  await context.route(/\/api\/notifications\/\?/, route => route.fulfill({
    json: snapshot.test(route.request().url()) ? { results: items, count: items.length, next: null, previous: null } : items,
  }));
  await login(page);
  const initial = page.waitForResponse(response => snapshot.test(response.url()));
  await page.goto("/app/account");
  await (await initial).finished();
  const cards = page.getByRole("switch", { name: "Карточки новых уведомлений" });
  await cards.click();
  await expect(cards).toHaveAttribute("aria-checked", "false");
  const card = page.locator("#interface");
  const toggle = card.getByRole("switch", { name: "Звук уведомлений" });
  const starts = (tab = page) => tab.evaluate(() => (window as typeof window & { soundStarts: number }).soundStarts);
  async function refresh(tab = page) {
    await tab.waitForFunction(() => Boolean((window as typeof window & { pushNotificationChange?: () => void }).pushNotificationChange));
    const response = tab.waitForResponse(result => snapshot.test(result.url()));
    await tab.evaluate(() => (window as typeof window & { pushNotificationChange: () => void }).pushNotificationChange());
    await (await response).finished();
    await tab.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await card.getByRole("button", { name: "Прослушать" }).click();
  await expect.poll(starts).toBe(1);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(await starts()).toBe(1);
  items = [notice(7002, "reception", "reception-onsite"), notice(7005, "appointments", "visit-completed"),
    notice(7006, "messages", "message-new"), notice(7007, "messages", "message-new"), notice(7008, "sales"), ...items];
  await refresh();
  await expect.poll(starts).toBe(2);
  await refresh();
  expect(await starts()).toBe(2);
  items[1].read_at = "2026-09-30T10:02:00Z";
  await refresh();
  items[1].read_at = null;
  await refresh();
  expect(await starts()).toBe(2);
  await toggle.click();
  items = [notice(7003, "finance"), ...items];
  await refresh();
  expect(await starts()).toBe(2);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await refresh();
  expect(await starts()).toBe(2);
  const peer = await context.newPage();
  const peerBaseline = peer.waitForResponse(response => snapshot.test(response.url()));
  await peer.goto("/app/account");
  await peerBaseline;
  await peer.locator("#interface").getByRole("heading").click();
  items = [notice(7004, "finance"), ...items];
  await Promise.all([refresh(), refresh(peer)]);
  await expect.poll(async () => await starts() + await starts(peer)).toBe(3);
  await peer.close();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(await starts()).toBe(0);
  const loggedOut = page.waitForResponse(response => response.url().includes("/api/auth/logout/") && response.request().method() === "POST");
  await page.getByTestId("merchant-logout").click();
  await loggedOut;
  await expect(page).toHaveURL(/\/login/);
  await login(page, "business_operator@example.com");
  await page.getByTestId("header-account-link").click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});

test("notification preview retries a failed MP3 load and plays through native browser audio", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as typeof window & { nativeAudioState?: string; nativeAudioEnded: number; duration?: number };
    state.nativeAudioEnded = 0;
    const NativeAudioContext = window.AudioContext;
    class ObservedAudioContext extends NativeAudioContext {
      createBufferSource() {
        const source = super.createBufferSource();
        source.addEventListener("ended", () => {
          state.nativeAudioState = this.state;
          state.duration = source.buffer?.duration;
          state.nativeAudioEnded += 1;
        });
        return source;
      }
    }
    Object.defineProperty(window, "AudioContext", { value: ObservedAudioContext });
  });
  await login(page);
  await page.getByTestId("header-account-link").click();
  const card = page.locator("#interface");
  const preview = card.getByRole("button", { name: "Прослушать" });
  await expect(preview).toBeVisible();
  const mp3 = /\/notification-sound(?:-[^/?]+)?\.mp3(?:\?|$)/;
  await page.route(mp3, route => route.request().resourceType() === "fetch" ? route.fulfill({ status: 503 }) : route.continue());
  await preview.click();
  await expect(card.getByRole("alert")).toContainText("Не удалось включить звук");
  await page.unroute(mp3);
  const loaded = page.waitForResponse(response => mp3.test(response.url()) && response.request().resourceType() === "fetch" && response.ok());
  await preview.click();
  expect((await (await loaded).body()).byteLength).toBeGreaterThan(70_000);
  await expect.poll(() => page.evaluate(() => (window as typeof window & { nativeAudioEnded: number }).nativeAudioEnded)).toBe(1);
  const result = await page.evaluate(() => {
    const state = window as typeof window & { nativeAudioState?: string; duration?: number };
    return { status: state.nativeAudioState, duration: state.duration };
  });
  expect(result.status).toBe("running");
  expect(result.duration).toBeGreaterThan(1);
  await expect(card.getByRole("alert")).toHaveCount(0);
});

test("browser audio failure stays recoverable and leaves sound disabled", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "AudioContext", { value: class { constructor() { throw new Error("Audio blocked"); } } });
  });
  await login(page);
  await page.goto("/app/account");
  const card = page.locator("#interface");
  await card.getByRole("switch", { name: "Звук уведомлений" }).click();
  await expect(card.getByRole("alert")).toContainText("Не удалось включить звук");
  await expect(card.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  await expect(card.getByRole("combobox", { name: /Стартовая страница/ })).toBeEnabled();
});
