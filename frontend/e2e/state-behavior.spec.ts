import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/e2e/fixtures/state-behavior.html");
  await expect(page.getByTestId("draft")).toBeVisible();
});

test("one request produces one toast and keyboard focus pauses expiration", async ({ page }) => {
  await page.getByTestId("duplicate").click();
  await expect(page.getByTestId("action-feedback")).toHaveCount(1);
  await page.getByTestId("action-feedback").getByRole("button", { name: "Закрыть" }).click();
  await expect(page.getByTestId("action-feedback")).toHaveCount(0);
  await page.getByTestId("short-toast").click();
  const close = page.getByTestId("action-feedback").getByRole("button", { name: "Закрыть" });
  await close.focus();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(1300);
  await expect(close).toBeVisible();
  await page.getByTestId("draft").focus();
  await expect(page.getByTestId("action-feedback")).toHaveCount(0);
});

test("inline and toast retry wait for the server delay without expiring the action", async ({ page }) => {
  await page.getByTestId("rate").click();
  const retry = page.getByTestId("inline-fallback").filter({ hasText: "Слишком много попыток" }).getByRole("button");
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveText(/Повторить через/);
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(page.getByTestId("counts")).toHaveText("1,0,0");
  await page.getByTestId("rate-toast").click();
  const action = page.getByTestId("action-feedback-action");
  await expect(action).toBeDisabled();
  await page.waitForTimeout(1200);
  await expect(action).toBeVisible();
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page.getByTestId("counts")).toHaveText("2,0,0");
});

test("failed undo unlocks feedback and offers a read instead of repeating the mutation", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.getByTestId("undo-failure").click();
  await page.getByTestId("action-feedback-action").click();
  const feedback = page.getByTestId("action-feedback");
  await expect(feedback).toContainText("Не удалось подтвердить отмену");
  await expect(feedback.getByRole("button", { name: "Отменить", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("action-feedback-action")).toBeEnabled();
  await page.getByTestId("action-feedback-action").click();
  await expect(feedback).toHaveCount(0);
  await expect(page.getByTestId("counts")).toHaveText("0,1,1");
  expect(errors).toEqual([]);
});

test("finishing an earlier undo does not dismiss a newer operation", async ({ page }) => {
  await page.getByTestId("undo-pending").click();
  await page.getByTestId("action-feedback-action").click();
  await page.getByTestId("undo-new").click();
  await page.getByTestId("finish-old").click();
  await expect(page.getByTestId("action-feedback")).toContainText("New operation");
  await expect(page.getByTestId("action-feedback-action")).toBeEnabled();
});

test("support details are meaningful, copyable, and absent for a normal denial", async ({ page }) => {
  await expect(page.getByTestId("permission-case").getByTestId("recovery-details")).toHaveCount(0);
  const support = page.getByTestId("inline-fallback").filter({ has: page.getByTestId("recovery-details") });
  await expect(support).not.toContainText("SQLSTATE");
  await support.locator("summary").click();
  await expect(support).toContainText("Обращение автоматически не создаётся");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => sessionStorage.setItem("copied-code", text) } }));
  await support.getByRole("button", { name: "Копировать", exact: true }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("copied-code"))).toBe("test-internal");
  await expect(support.getByRole("button", { name: "Копировать", exact: true })).toHaveText("Скопировано");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("Denied"); } } }));
  await support.getByRole("button", { name: "Копировать", exact: true }).click();
  await expect(support).toContainText("скопируйте его вручную");
});

test("reconnect waits for the app, keeps drafts and survives a failed probe", async ({ page, context }) => {
  let release: () => void = () => undefined;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let attempts = 0;
  await page.route("**/ready/", async route => {
    attempts++;
    if (attempts === 1) await pending;
    await route.fulfill({ status: attempts === 1 ? 503 : 200, json: { status: "ok" } });
  });
  await page.getByTestId("draft").fill("Unsaved draft");
  await context.setOffline(true);
  await expect(page.getByTestId("connectivity-banner")).toContainText("Нет соединения");
  await context.setOffline(false);
  await expect(page.getByTestId("connectivity-banner")).toContainText("Восстанавливаем соединение");
  await page.waitForTimeout(1700);
  await expect(page.getByTestId("connectivity-banner")).toBeVisible();
  release();
  await expect(page.getByTestId("connectivity-banner")).toContainText("пока не восстановлена");
  await page.getByTestId("connectivity-banner").getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByTestId("connectivity-banner")).toHaveCount(0);
  await expect(page.getByTestId("draft")).toHaveValue("Unsaved draft");
  await expect(page.getByTestId("reads")).toHaveText("2");
  expect(attempts).toBe(2);
});


test("design system read retries stay locked through failure and recovery", async ({ page }) => {
  const retry = page.getByTestId("delayed-read").locator("button").first();
  for (const count of [1, 2]) {
    await expect(retry).toBeEnabled();
    await retry.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect(retry).toBeDisabled();
    await expect(page.getByTestId("attempt-count")).toHaveText(String(count));
    await page.getByRole("button", { name: "Resolve read" }).click();
  }
  await expect(page.getByText("Read recovered")).toBeVisible();
});

test.describe("design system mobile controls", () => {
  test.use({ viewport: { width: 320, height: 760 }, hasTouch: true });
  test("search choice moves focus and disabled switch keeps its touch target", async ({ page }, testInfo) => {
    const trigger = page.getByRole("button", { name: /^Synthetic choice/ });
    await trigger.press("ArrowDown");
    const input = page.getByRole("combobox");
    await expect(input).toBeFocused();
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown"]) await input.press(key);
    expect(await input.getAttribute("aria-activedescendant")).toBe(await page.getByRole("option", { name: "Beta" }).getAttribute("id"));
    await input.press("Enter");
    await expect(trigger).toBeFocused();
    await expect(trigger).toContainText("Beta");
    const control = page.getByRole("switch");
    await expect(control).toHaveCSS("cursor", "not-allowed");
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.getByTestId("design-system").screenshot({ path: testInfo.outputPath("mobile-controls.png") });
  });
});

test("form 057 shows a localized calendar date and retains its machine-readable value", async ({ page }) => {
  await page.goto("/e2e/fixtures/form057-retry.html");
  await page.locator("[data-calendar-trigger]").click();
  const days = page.getByRole("gridcell").filter({ visible: true });
  await days.nth(12).click();
  await days.nth(16).click();
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await page.getByRole("button", { name: "Рассчитать посещения" }).click();
  await expect(page.locator("output")).toHaveText("1");
  await page.getByRole("button", { name: "Respond 200" }).click();
  const date = page.locator('tbody time[datetime="2026-11-20"]');
  await expect(date).toContainText(/20.*нояб.*2026/);
});

test("unmatched React Router URL renders illustrated 404", async ({ page }, info) => {
  await page.route("**/api/auth/csrf/", route => route.fulfill({ json: { csrf_token: "test-csrf" } }));
  await page.route("**/api/auth/token/refresh/", route => route.fulfill({ status: 401, json: { code: "token_not_valid" } }));
  await page.goto("/error-pages-verification-missing", { waitUntil: "domcontentloaded" });
  const fallback = page.getByTestId("page-fallback");
  await expect(fallback.getByRole("heading", { name: "Страница не найдена" })).toBeVisible();
  await expect(fallback.locator('[data-scenario="404"]')).toBeVisible();
  await page.screenshot({ path: info.outputPath("crm-404.png"), animations: "disabled" });
});

for (const entry of ["records-errors", "section-errors"]) test(`${entry} API denial and slow retry render the matching section scenes`, async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 780 });
  let status = 403;
  let reads = 0;
  let release = () => {};
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/test-records-section", async route => {
    reads++;
    if (status === 200) await delayed;
    await route.fulfill({ status, json: status === 200 ? { label: "Records recovered" } : { retryable: status === 503 } });
  });
  await page.goto(`/e2e/fixtures/state-behavior.html?${entry}`);
  const fallback = page.getByTestId("page-fallback");
  await expect(fallback.locator('[data-scenario="403"]')).toBeVisible();
  await expect(fallback.getByRole("button", { name: "Повторить" })).toHaveCount(0);
  await fallback.screenshot({ path: info.outputPath("crm-403-mobile.png"), animations: "disabled" });
  status = 503;
  await page.reload();
  await expect(fallback.locator('[data-scenario="503"]')).toBeVisible();
  status = 200;
  const before = reads;
  await fallback.getByRole("button", { name: "Повторить", exact: true })
    .evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(fallback.locator('button[aria-busy="true"]')).toBeDisabled();
  await expect.poll(() => reads).toBe(before + 1);
  await fallback.screenshot({ path: info.outputPath("crm-503-mobile.png"), animations: "disabled" });
  release();
  await expect(page.getByText("Records recovered")).toBeVisible();
  await expect(fallback).toHaveCount(0);
});

test("platform merchants retries the real section query once per click and recovers after another 503", async ({ page }, info) => {
  let requests = 0;
  let release = () => {};
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/platform\/merchants\/(?:\?.*)?$/, async route => {
    requests++;
    if (requests === 3) {
      await delayed;
      await route.fulfill({ json: { count: 0, next: null, previous: null, results: [] } });
    } else {
      await route.fulfill({ status: 503, json: { retryable: true } });
    }
  });
  await page.goto("/e2e/fixtures/state-behavior.html?platform-main-error");
  const fallback = page.getByTestId("page-fallback");
  const retry = fallback.getByRole("button", { name: "Повторить", exact: true });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect.poll(() => requests).toBe(2);
  await expect(retry).toBeEnabled();
  await retry.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => requests).toBe(3);
  await expect(fallback.locator("button[aria-busy=true]")).toBeDisabled();
  await fallback.screenshot({ path: info.outputPath("platform-section-retry.png"), animations: "disabled" });
  release();
  await expect(page.getByTestId("platform-merchants-ready")).toBeVisible();
  await expect(fallback).toHaveCount(0);
  expect(requests).toBe(3);
});

test("section retry reloads every failed main read and leaves successful reads alone", async ({ page }) => {
  let first = 0;
  let second = 0;
  await page.route("**/test-section-first", route => {
    first++;
    return route.fulfill({ json: { ready: true } });
  });
  await page.route("**/test-section-second", route => {
    second++;
    return second === 1
      ? route.fulfill({ status: 503, json: { retryable: true } })
      : route.fulfill({ json: { ready: true } });
  });
  await page.goto("/e2e/fixtures/state-behavior.html?group-section-error");
  await page.getByTestId("page-fallback").getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(page.getByText("Group recovered")).toBeVisible();
  expect([first, second]).toEqual([1, 2]);
});

test("clinic Home replaces the reception page and preserves scoped daily records", async ({ page }, info) => {
  test.setTimeout(60_000);
  const clinic = { id: 91, name: "Test clinic", currency: "KZT", timezone: "Asia/Qyzylorda", business_type: "dentistry" };
  const receptionist = {
    id: 51, email: "reception@example.test", full_name: "Test Reception", role: "business_operator",
    is_platform_user: false, is_merchant_user: true, is_business_manager: false, businesses: [clinic],
    memberships: [{ business: clinic.id, role: "operator", staff_position: "administrator", is_active: true }],
    capabilities: { [clinic.id]: { business_type: "dentistry", modules: { medical_records: true, appointments: true, clients: true } } },
    effective_permissions: { [clinic.id]: [
      { resource: "appointments", action: "view", scope: "business" }, { resource: "appointments", action: "create", scope: "business" },
      { resource: "clients", action: "view", scope: "business" },
      { resource: "medical_patients", action: "view", scope: "business" },
    ] },
  };
  let recordScope: URLSearchParams | undefined;
  let receptionAccess = true;
  let appointmentsAccess = true;
  await page.route(url => url.pathname.startsWith("/api/") || url.pathname === "/ready/", async route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/ready/": return route.fulfill({ json: { status: "ok" } });
      case "/api/auth/csrf/": return route.fulfill({ json: { csrf_token: "test-csrf" } });
      case "/api/auth/token/refresh/": return route.fulfill({ json: { access: "mock-token" } });
      case "/api/auth/me/": return route.fulfill({ json: appointmentsAccess ? receptionist : {
        ...receptionist, effective_permissions: { [clinic.id]: receptionist.effective_permissions[clinic.id].filter(grant => grant.resource !== "appointments") },
      } });
      case "/api/businesses/": return route.fulfill({ json: [clinic] });
      case "/api/branches/": return route.fulfill({ json: [] });
      case "/api/appointments/":
        return route.fulfill({ json: [{ id: 72, client_name: "Пациент в расписании", status: "confirmed",
          start_at: `${url.searchParams.get("start_from")}T05:00:00Z`, end_at: `${url.searchParams.get("start_from")}T05:45:00Z` }] });
      case "/api/medical/patients/search-access/":
        if (!receptionAccess) return route.fulfill({ status: 403, json: { code: "permission_denied" } });
        return route.fulfill({ json: { business_id: clinic.id, branches: [{ id: 12, name: "Test branch" }], actions: { create: true } } });
      case "/api/reception/booking-requests/":
        expect(url.searchParams.get("branch_id")).toBe("12");
        return route.fulfill({ json: { next_offset: null, results: [{
          id: 21, client_name: "Тестовый Клиент", service_name: "Консультация", preferred_resource_name: "Тестовый Специалист",
          referring_clinician_name: "Направляющий специалист", recommended_from: "2026-11-27", recommended_until: "2026-11-30",
          state: "pending", actions: { book: true, link: true },
        }] } });
      case "/api/appointments/workspace/":
        recordScope = url.searchParams;
        return route.fulfill({ json: { count: 1, previous: null, next: null, results: [{
          id: 71, client_name: "Клиент в расписании", resource_name: "Тестовый Специалист", status: "confirmed",
          start_at: "2026-11-27T04:00:00Z", end_at: "2026-11-27T04:30:00Z",
        }] } });
      default: return route.fulfill({ status: 403, json: { code: "permission_denied" } });
    }
  });
  await page.goto("/app");
  await expect(page).toHaveURL(/\/app\/dashboard$/, { timeout: 25_000 });
  const desktop = page.getByTestId("desktop-sidebar");
  await expect(desktop.locator('a[href="/app/dashboard"][aria-current="page"]')).toBeVisible();
  await expect(desktop.locator('a[href="/app/medical/reception"]')).toHaveCount(0);
  await expect(page.getByTestId("clinic-home").getByRole("tablist")).toHaveCount(0);
  await expect(page.getByTestId("dental-calendar-home").getByRole("button", { name: /Пациент в расписании/ })).toBeVisible();
  const scheduleGrid = page.getByTestId("calendar-day-grid").getByRole("region", { name: "Расписание дня" });
  await expect(scheduleGrid).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("administrator-schedule-desktop.png"), animations: "disabled" });
  const toolbar = page.getByTestId("dental-schedule-toolbar");
  const waitlist = toolbar.getByRole("link", { name: "Лист ожидания", exact: true });
  const requests = toolbar.getByRole("button", { name: "Поручения", exact: true });
  await expect(requests).toBeVisible();
  const waitlistBox = (await waitlist.boundingBox())!;
  expect((await requests.boundingBox())!.y).toBeGreaterThanOrEqual(waitlistBox.y + waitlistBox.height);
  await requests.press("Enter");
  const queue = page.getByTestId("reception-queue");
  await expect(queue.getByRole("heading", { name: "Поручения", exact: true })).toBeVisible();
  await expect(queue.getByRole("button", { name: "Создать приём" })).toHaveCount(0);
  await queue.getByRole("button", { name: "Тестовый Клиент", exact: true }).click();
  await expect(queue.getByRole("heading", { name: "Оформление записи" })).toBeFocused();
  await expect(queue.getByRole("button", { name: "Связать с существующим приёмом", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("reception-reference-desktop.png"), animations: "disabled" });
  await queue.getByRole("tab", { name: "Записи на день" }).click();
  await expect(queue.getByText("Клиент в расписании")).toBeVisible();
  expect(recordScope?.get("branch")).toBe("12");
  expect(recordScope?.get("start_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(page.locator('nav a[href="/app/dashboard"]:visible')).toBeVisible();
  await expect(page.locator('nav a[href="/app/medical/reception"]')).toHaveCount(0);
  await queue.getByRole("tab", { name: "Очередь", exact: true }).click();
  await expect(queue.getByRole("button", { name: "Тестовый Клиент", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("reception-reference-mobile.png"), animations: "disabled" });
  await queue.getByRole("button", { name: "К расписанию" }).click();
  await expect(requests).toBeVisible();
  await expect(queue).toHaveCount(0);
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  await page.goto("/app/dashboard?date=2026-12-11");
  await requests.click();
  await expect(queue.getByTestId("reception-request-21")).toBeVisible();
  await queue.getByRole("button", { name: "К расписанию" }).click();
  await expect(waitlist).toHaveAttribute("href", "/app/appointments/waitlist?date=2026-12-11");
  const mobileWaitlist = (await waitlist.boundingBox())!;
  const mobileRequests = (await requests.boundingBox())!;
  expect(mobileRequests.x).toEqual(mobileWaitlist.x);
  expect(mobileRequests.y).toBeGreaterThanOrEqual(mobileWaitlist.y + mobileWaitlist.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  appointmentsAccess = false;
  await page.goto("/app/medical/reception?branch=12&request=21");
  await expect(page).toHaveURL(/\/app\/dashboard\?branch=12&request=21&workspace=reception$/);
  await expect(queue.getByRole("button", { name: "Тестовый Клиент", exact: true })).toBeVisible();
  await expect(queue.getByRole("tab", { name: "Записи на день" })).toHaveCount(0);
  await expect(queue.getByRole("button", { name: "К расписанию" })).toHaveCount(0);
  receptionAccess = false;
  await page.goto("/app/dashboard?workspace=reception");
  await expect(page.getByTestId("page-fallback")).toBeVisible();
  await expect(queue).toHaveCount(0);
});

test("clinic Home opens the day schedule for both assistant and doctor with scoped data", async ({ page }, info) => {
  test.setTimeout(60_000);
  const clinic = { id: 91, name: "Test clinic", currency: "KZT", timezone: "Asia/Qyzylorda", business_type: "dentistry" };
  let assistant = true;
  let generalScheduleReadsByAssistant = 0;
  let assistantScheduleReadsByDoctor = 0;
  const appointmentAccess = { resource: "appointments", action: "view", scope: "own" };
  await page.route(url => url.pathname.startsWith("/api/") || url.pathname === "/ready/", async route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/ready/": return route.fulfill({ json: { status: "ok" } });
      case "/api/auth/csrf/": return route.fulfill({ json: { csrf_token: "test-csrf" } });
      case "/api/auth/token/refresh/": return route.fulfill({ json: { access: "mock-token" } });
      case "/api/auth/me/": return route.fulfill({ json: {
        id: assistant ? 52 : 53, full_name: assistant ? "Test Assistant" : "Test Doctor", role: "staff",
        is_platform_user: false, is_merchant_user: true, businesses: [clinic],
        memberships: [{ business: clinic.id, role: "specialist", staff_position: assistant ? "assistant" : "doctor", is_active: true }],
        capabilities: { [clinic.id]: { business_type: "dentistry", modules: { medical_records: true, appointments: true } } },
        effective_permissions: { [clinic.id]: assistant ? [{ resource: "medical_records", action: "view", scope: "own" }] : [appointmentAccess] },
      } });
      case "/api/businesses/": return route.fulfill({ json: [clinic] });
      case "/api/branches/": return route.fulfill({ json: [] });
      case "/api/appointments/":
        if (assistant) generalScheduleReadsByAssistant++;
        return route.fulfill({ json: [{ id: 456, client_name: "Запись врача", status: "confirmed",
          start_at: `${url.searchParams.get("start_from")}T05:00:00Z`, end_at: `${url.searchParams.get("start_from")}T05:45:00Z` }] });
      case "/api/medical/appointment-assistants/mine/":
        if (assistant) return route.fulfill({ json: { results: [], next_before_id: null } });
        break;
      case "/api/medical/appointment-assistants/schedule/": {
        if (!assistant) assistantScheduleReadsByDoctor++;
        const day = url.searchParams.get("day");
        return route.fulfill({ json: { day, results: [{
          invitation_id: 123, branch_name: "Тестовый филиал", clinician_name: "Пригласивший врач",
          status: "confirmed", start_at: `${day}T05:00:00Z`, end_at: `${day}T05:45:00Z`,
          rooms: [{ id: 31, name: "Кабинет 1" }],
        }] } });
      }
    }
    return route.fulfill({ status: 403, json: { code: "permission_denied" } });
  });
  await page.goto("/app");
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  const schedule = page.getByTestId("dental-calendar-home");
  const assistantVisit = schedule.getByRole("button", { name: /Пригласивший врач/ });
  await expect(schedule.getByTestId("dental-mini-calendar")).toBeVisible();
  await expect(schedule.getByText("Кабинет 1", { exact: true })).toBeVisible();
  await expect(assistantVisit).toBeVisible();
  await expect(schedule.getByRole("button", { name: "Поручения" })).toHaveCount(0);
  await expect(page.getByTestId("assistant-inbox")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("assistant-schedule-desktop.png"), animations: "disabled" });
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(assistantVisit).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("assistant-schedule-mobile.png"), animations: "disabled" });
  await assistantVisit.click();
  await expect(page).toHaveURL(/\/app\/dashboard\?workspace=assistant&invitation=123$/);
  await expect(page.getByTestId("assistant-inbox")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId("desktop-sidebar").locator('a[href="/app/medical/assistants"]')).toHaveCount(0);
  await page.goto("/app/medical/assistants?invitation=123#detail");
  await expect(page).toHaveURL(/\/app\/dashboard\?invitation=123&workspace=assistant#detail$/);
  assistant = false;
  await page.goto("/app");
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  await expect(schedule.getByRole("button", { name: /Запись врача/ })).toBeVisible();
  await expect(schedule.getByRole("button", { name: "Поручения" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("doctor-schedule-desktop.png"), animations: "disabled" });
  await expect(page.getByTestId("assistant-inbox")).toHaveCount(0);
  await page.goto("/app/dashboard?workspace=assistant");
  await expect(page.getByTestId("page-fallback")).toBeVisible();
  await expect(page.getByTestId("assistant-inbox")).toHaveCount(0);
  expect(generalScheduleReadsByAssistant).toBe(0);
  expect(assistantScheduleReadsByDoctor).toBe(0);
});
