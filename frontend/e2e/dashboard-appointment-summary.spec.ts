import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";

type Fixture = { email: string; limitedEmail: string; room: number; date: string; paid: number; unpaid: number; client: number; loadDays?: Record<string, number> };
const path = process.env.DASHBOARD_SUMMARY_FIXTURE;
const fixture = path ? JSON.parse(readFileSync(path, "utf8")) as Fixture : null;
const note = "Просит предупредить за 15 минут";

function paymentRequests(page: Page) {
  const requests: URL[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/client-payments/" && url.searchParams.has("appointment")) requests.push(url);
  });
  return requests;
}

test.beforeEach(() => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1" || !fixture, "Requires isolated appointment and payment fixtures");
});

test("the mini calendar switches the dental grid by date and follows browser history", async ({ page }, info) => {
  const { email, date, paid } = fixture!;
  const nextDay = new Date(`${date}T12:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const tomorrow = nextDay.toISOString().slice(0, 10);
  const firstOfNextMonth = new Date(`${date.slice(0, 7)}-01T12:00:00Z`);
  firstOfNextMonth.setUTCMonth(firstOfNextMonth.getUTCMonth() + 1);
  const followingMonth = firstOfNextMonth.toISOString().slice(0, 10);
  await crmSession(page, email);
  await page.goto(`/app/dashboard?date=${date}`);
  const calendar = page.getByTestId("dental-mini-calendar");
  const grid = page.getByTestId("calendar-day-grid");
  const visit = grid.locator(`[data-appointment-id="${paid}"]`);
  await expect(visit).toBeVisible();
  await expect(calendar.locator(`[data-date="${date}"]`)).toHaveAttribute("aria-selected", "true");
  await expect(calendar.locator(`[data-date="${date}"]`)).toHaveAttribute("title", /Приёмы: 2[\s\S]*Подтверждена: 2/);
  for (const [dayLabel, monthLabel] of [["Предыдущий день", "Предыдущий месяц"], ["Следующий день", "Следующий месяц"]]) {
    const dayButton = (await calendar.getByRole("button", { name: dayLabel }).boundingBox())!;
    const monthButton = (await calendar.getByRole("button", { name: monthLabel }).boundingBox())!;
    expect(dayButton.x).toBe(monthButton.x);
    expect(dayButton.width).toBe(monthButton.width);
  }
  expect((await calendar.boundingBox())?.width).toBe(220);
  expect((await calendar.boundingBox())?.y).toBe((await grid.boundingBox())?.y);
  const headings = grid.locator("[data-calendar-room-heading]");
  const columns = grid.locator("[data-calendar-room-column]");
  await expect(headings).toHaveCount(2);
  await expect(columns).toHaveCount(2);
  for (const cells of [headings, columns]) {
    expect(await cells.evaluateAll(items => items.map(item => item.getBoundingClientRect().width))).toEqual([176, 176]);
  }
  const rightAxis = grid.locator('[data-calendar-time-axis="right"]');
  const lastRoom = (await headings.last().boundingBox())!;
  const ruler = (await rightAxis.boundingBox())!;
  const scroll = grid.getByRole("region", { name: "Расписание дня" });
  const frame = (await scroll.boundingBox())!;
  expect(frame.width).toBeLessThan((await grid.boundingBox())!.width);
  expect(ruler.x).toBe(lastRoom.x + lastRoom.width);
  expect(ruler.x + ruler.width).toBeCloseTo(frame.x + await scroll.evaluate(el => el.clientLeft + el.clientWidth), 0);
  expect(900 - (frame.y + frame.height)).toBeCloseTo(8, 0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(900);
  expect(await scroll.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
  await page.screenshot({ path: info.outputPath("01-mini-calendar.png") });

  const dailyResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/appointments/" && url.searchParams.get("start_from") === tomorrow && response.ok();
  });
  await calendar.getByRole("button", { name: "Следующий день" }).click();
  await dailyResponse;
  await expect(page).toHaveURL(new RegExp(`date=${tomorrow}`));
  await expect(grid).toBeVisible();
  await expect(visit).toHaveCount(0);
  await expect(calendar.locator(`[data-date="${tomorrow}"]`)).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: info.outputPath("02-next-day.png") });
  await calendar.getByRole("button", { name: "Предыдущий день" }).click();
  await expect(visit).toBeVisible();

  await page.goBack();
  await expect(visit).toHaveCount(0);
  await page.goBack();
  await expect(visit).toBeVisible();
  const selected = calendar.locator(`[data-date="${date}"]`);
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await selected.press("ArrowRight");
  await expect(calendar.locator(`[data-date="${tomorrow}"]`)).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`date=${date}`));

  await calendar.getByRole("button", { name: "Следующий месяц" }).click();
  await expect(page).toHaveURL(new RegExp(`date=${date}`));
  await calendar.locator(`[data-date="${followingMonth}"]`).click();
  await expect(page).toHaveURL(new RegExp(`date=${followingMonth}`));
  await expect(calendar.locator(`[data-date="${followingMonth}"]`)).toHaveAttribute("aria-selected", "true");
  await calendar.getByRole("button", { name: "Сегодня", exact: true }).click();
  await expect(calendar.locator('[aria-current="date"]')).toHaveAttribute("aria-selected", "true");
});

test("the mini calendar shows only the opened month across year and month boundaries", async ({ page }, info) => {
  await crmSession(page, fixture!.email);
  await page.goto("/app/dashboard?date=2026-12-31");
  const calendar = page.getByTestId("dental-mini-calendar");
  const cells = calendar.getByRole("gridcell");
  const nextMonth = calendar.getByRole("button", { name: "Следующий месяц" });
  const januarySummary = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/appointments/calendar-summary/"
      && url.searchParams.get("start_from") === "2027-01-01"
      && url.searchParams.get("start_to") === "2027-02-01" && response.ok();
  });
  await nextMonth.click();
  await januarySummary;
  await expect(cells).toHaveText(Array.from({ length: 31 }, (_, index) => String(index + 1)));
  await expect(cells.first()).toHaveAttribute("data-date", "2027-01-01");
  await expect(cells.first()).toHaveAttribute("aria-colindex", "5");
  await expect(page).toHaveURL(/date=2026-12-31/);
  await calendar.screenshot({ path: info.outputPath("january-only.png") });

  await cells.first().press("Home");
  await expect(cells.first()).toBeFocused();
  await cells.last().press("ArrowRight");
  await expect(cells).toHaveText(Array.from({ length: 28 }, (_, index) => String(index + 1)));
  await expect(cells.first()).toHaveAttribute("data-date", "2027-02-01");
  await expect(cells.first()).toBeFocused();
  await cells.first().press("Enter");
  await expect(page).toHaveURL(/date=2027-02-01/);
  await expect(cells.first()).toHaveAttribute("aria-selected", "true");
});

test("the mini calendar preserves day-load colors and navigation on a summary error", async ({ page }, info) => {
  test.skip(!fixture?.loadDays, "Requires the synthetic month with multiple load levels");
  const { email, loadDays } = fixture!;
  const days = Object.entries(loadDays!);
  const selectedDay = days.find(([, count]) => count === 15)![0];
  await crmSession(page, email);
  await page.goto(`/app/dashboard?date=${selectedDay}`);
  const calendar = page.getByTestId("dental-mini-calendar");
  await expect(calendar.getByText("Записей за день", { exact: true })).toHaveCount(0);
  const colors = ["rgb(221, 239, 201)", "rgb(255, 237, 179)", "rgb(248, 211, 201)"];
  for (const [date, count] of days) {
    const cell = calendar.locator(`[data-date="${date}"]`);
    await expect(cell).toHaveAttribute("title", new RegExp(`Приёмы: ${count}(?:\\n|$)`));
    await expect(cell).toHaveCSS("background-color", count === 0 ? "rgba(0, 0, 0, 0)" : colors[count > 50 ? 2 : count > 10 ? 1 : 0]);
  }
  const current = calendar.locator(`[data-date="${selectedDay}"]`);
  await expect(current).toHaveAttribute("aria-selected", "true");
  await expect(current).toHaveAttribute("title", /Подтверждена: 3[\s\S]*Не пришёл: 3/);
  await expect(page.getByTestId("calendar-day-grid").getByRole("region", { name: "Расписание дня" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("load-colors.png") });
  await calendar.screenshot({ path: info.outputPath("mini-calendar-load.png") });

  const endpoint = /\/api\/appointments\/calendar-summary\//;
  await page.route(endpoint, route => route.fulfill({ status: 503, json: {} }));
  const unavailable = page.waitForResponse(response => endpoint.test(response.url()) && response.status() === 503);
  await calendar.getByRole("button", { name: "Следующий месяц" }).click();
  await unavailable;
  const availableDay = calendar.getByRole("gridcell").nth(10);
  const nextDate = await availableDay.getAttribute("data-date");
  await expect(availableDay).not.toHaveAttribute("title");
  await availableDay.click();
  await expect(page).toHaveURL(new RegExp(`date=${nextDate}`));
  await expect(availableDay).toHaveAttribute("aria-selected", "true");
});

for (const roomCount of [0, 1]) test(`the dental day renders only available rooms with ${roomCount} rooms`, async ({ page }, info) => {
  const { email, date, room } = fixture!;
  await crmSession(page, email);
  await page.route(/\/api\/branches\/\d+\/catalog\//, async route => {
    const response = await route.fetch();
    const catalog = await response.json();
    const physical_resources = roomCount ? (catalog.physical_resources ?? []).filter((resource: { id: number }) => resource.id === room) : [];
    await route.fulfill({ response, json: { ...catalog, physical_resources } });
  });
  await page.route(/\/api\/appointments\/\?/, async route => {
    await route.fulfill({ json: { count: 0, next: null, previous: null, results: [] } });
  });
  await page.goto(`/app/dashboard?date=${date}`);
  const grid = page.getByTestId("calendar-day-grid");
  const headings = grid.locator("[data-calendar-room-heading]");
  const scroll = grid.getByRole("region", { name: "Расписание дня" });
  await expect(headings).toHaveCount(roomCount);
  if (roomCount === 0) {
    await expect(grid.getByText("Нет доступных кабинетов")).toBeVisible();
    await expect(grid.locator("[data-room-slot]")).toHaveCount(0);
    await expect(scroll).toHaveCount(0);
  } else {
    const heading = (await headings.first().boundingBox())!;
    const ruler = (await grid.locator('[data-calendar-time-axis="right"]').boundingBox())!;
    const frame = (await scroll.boundingBox())!;
    expect(heading.width).toBe(176);
    expect(ruler.x).toBe(heading.x + heading.width);
    expect(ruler.x + ruler.width).toBeCloseTo(frame.x + await scroll.evaluate(el => el.clientLeft + el.clientWidth), 0);
    expect(await scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await page.screenshot({ path: info.outputPath(`0${roomCount + 4}-rooms.png`) });
});

test("dental day shows slot time and a scoped summary while preserving card click", async ({ page }, info) => {
  const { email, room, date, paid, unpaid } = fixture!;
  await crmSession(page, email);
  const requests = paymentRequests(page);
  await page.goto(`/app/dashboard?date=${date}`);
  const grid = page.getByTestId("calendar-day-grid");
  const slot = grid.locator(`[data-room-slot="${room}"][data-slot-time="10:30"]`);
  const time = slot.getByText("10:30–10:45", { exact: true });
  const dialog = page.getByRole("dialog");
  await expect(slot).toBeVisible();
  await expect(time).toBeHidden();
  await slot.hover();
  await expect(time).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(grid.locator(`[data-room-slot="${room}"][data-slot-time="09:30"]`)).toHaveCount(0);
  expect(requests).toHaveLength(0);
  await page.screenshot({ path: info.outputPath("01-slot-hover.png") });

  const card = grid.locator(`[data-appointment-id="${paid}"]`);
  await expect(card).toHaveText("09:30–10:00 (30 мин)Пациент со сводкой");
  const summary = page.getByTestId("calendar-appointment-summary");
  await card.hover();
  await expect(summary).toContainText("Пациент со сводкой");
  await expect(summary).toContainText("Подтверждена");
  await expect(summary).toContainText(note);
  await expect(summary.getByTestId("calendar-summary-payment")).toContainText(/6[\s\u00a0\u202f]*500/);
  expect(new Set(requests.map(url => url.searchParams.get("appointment")))).toEqual(new Set([String(paid)]));
  await summary.hover();
  await expect(summary).toBeVisible();
  await page.screenshot({ path: info.outputPath("02-appointment-summary.png") });
  await page.keyboard.press("Escape");
  await expect(summary).toHaveCount(0);
  await page.keyboard.press("Tab");
  await card.focus();
  await expect(card).toBeFocused();
  await expect(summary).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(summary).toHaveCount(0);
  await card.click();
  await expect(dialog.getByRole("heading", { level: 2, name: /Пациент со сводкой/ })).toBeVisible();
  await expect(summary).toHaveCount(0);
  const payments = dialog.getByRole("tab", { name: "Оплата" });
  await expect(payments).toBeVisible();
  await page.screenshot({ path: info.outputPath("03-existing-modal.png") });
  await payments.click();
  await expect(dialog.getByRole("tabpanel")).toContainText(/6[\s\u00a0\u202f]*500/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const unpaidCard = grid.locator(`[data-appointment-id="${unpaid}"]`);
  await unpaidCard.hover();
  await expect(summary).toContainText("Оплат не найдено");
  await expect(summary).not.toContainText(note);
  const scroll = grid.getByRole("region", { name: "Расписание дня" });
  await scroll.evaluate(element => { element.scrollTop += 16; });
  await expect(summary).toHaveCount(0);
});

test("dental visit summary stays available without disclosing payments to an unauthorized role", async ({ page }, info) => {
  const { limitedEmail, date, paid, client } = fixture!;
  const session = await crmSession(page, limitedEmail);
  const requests = paymentRequests(page);
  await page.goto(`/app/dashboard?date=${date}`);
  const card = page.locator(`[data-appointment-id="${paid}"]`);
  await card.hover();
  const summary = page.getByTestId("calendar-appointment-summary");
  await expect(summary).toContainText(note);
  await expect(summary).toContainText("Подтверждена");
  await expect(summary.getByTestId("calendar-summary-payment")).toHaveCount(0);
  expect(requests).toHaveLength(0);
  const response = await page.request.get(`${process.env.E2E_API_BASE_URL}/api/client-payments/`, {
    headers: session.headers, params: { business: session.business, appointment: paid, client },
  });
  expect(response.status()).toBe(403);
  await page.screenshot({ path: info.outputPath("04-summary-without-payment.png") });
  await card.click();
  await expect(page.getByRole("dialog").getByRole("heading", { level: 2, name: /Пациент со сводкой/ })).toBeVisible();
});

test.describe("dental day touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("switches the date from the mobile picker", async ({ page }, info) => {
    const { email, date, paid } = fixture!;
    await crmSession(page, email);
    await page.goto(`/app/dashboard?date=${date}`);
    const visit = page.locator(`[data-appointment-id="${paid}"]`);
    await expect(visit).toBeVisible();
    const headings = page.locator("[data-calendar-room-heading]");
    await expect(headings).toHaveCount(2);
    expect(await headings.evaluateAll(items => items.map(item => item.getBoundingClientRect().width))).toEqual([176, 176]);
    await expect(page.getByTestId("dental-mini-calendar")).toBeHidden();
    await page.getByTestId("dental-schedule-toolbar").locator("[data-calendar-trigger]").tap();
    const dialog = page.getByRole("dialog", { name: "Выбранный день" });
    const months = await dialog.getByRole("gridcell").evaluateAll(cells =>
      [...new Set(cells.map(cell => cell.getAttribute("data-date")?.slice(0, 7)))]);
    expect(months).toEqual([date.slice(0, 7)]);
    const today = dialog.locator('[aria-current="date"]');
    await expect(today).toBeVisible();
    const selected = await today.getAttribute("data-date");
    await page.screenshot({ path: info.outputPath("03-mobile-date-picker.png") });
    await today.tap();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`date=${selected}`));
    await expect(page.getByTestId("calendar-day-grid")).toBeVisible();
    await expect(visit).toHaveCount(0);
  });

  test("opens the same appointment directly on tap", async ({ page }) => {
    const { email, date, paid } = fixture!;
    await crmSession(page, email);
    await page.goto(`/app/dashboard?date=${date}`);
    await page.locator(`[data-appointment-id="${paid}"]`).tap();
    await expect(page.getByRole("dialog").getByRole("heading", { level: 2, name: /Пациент со сводкой/ })).toBeVisible();
    await expect(page.getByTestId("calendar-appointment-summary")).toHaveCount(0);
  });
});
