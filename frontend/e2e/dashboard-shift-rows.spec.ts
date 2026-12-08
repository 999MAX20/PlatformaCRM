import { readFileSync } from "node:fs";
import { expect, test, type Locator } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";

const path = process.env.DASHBOARD_SHIFTS_FIXTURE;
const fixture = path ? JSON.parse(readFileSync(path, "utf8")) as { email: string; room: number; neighbor: number; date: string } : null;

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test("dental day aligns both scales and keeps a selected hour across a neighboring shift", async ({ page }, info) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1" || !fixture, "Requires a disposable dental schedule");
  const { email, room, neighbor, date } = fixture!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await crmSession(page, email);
  await page.goto(`/app/dashboard?date=${date}`);
  const grid = page.getByTestId("calendar-day-grid");
  const scroll = grid.getByRole("region", { name: "Расписание дня" });
  const leftAxis = grid.locator('[data-calendar-time-axis="left"]');
  const rightAxis = grid.locator('[data-calendar-time-axis="right"]');
  const heading = grid.locator("[data-calendar-room-heading]").filter({ hasText: /^Кабинет 1$/ });
  const currentShift = grid.locator(`[data-calendar-active-shift="${room}"]`);
  const column = grid.locator(`[data-calendar-room-column="${room}"]`);
  const otherColumn = grid.locator(`[data-calendar-room-column="${neighbor}"]`);
  const headings = grid.locator("[data-calendar-room-heading]");
  await expect(headings).toHaveCount(12);
  await expect(heading).toHaveText("Кабинет 1");
  await expect(rightAxis).toBeVisible();
  const leftTime = leftAxis.locator('[data-time-tick="10:30"]');
  const rightTime = rightAxis.locator('[data-time-tick="10:30"]');
  const leftBounds = await bounds(leftAxis);
  const rightBounds = await bounds(rightAxis);
  expect(leftBounds.width).toBe(38);
  expect(rightBounds.width).toBe(38);
  const frame = await bounds(scroll);
  expect(rightBounds.x + rightBounds.width).toBeCloseTo(frame.x + await scroll.evaluate(el => el.clientLeft + el.clientWidth), 0);
  expect(await headings.evaluateAll(items => items.map(item => item.getBoundingClientRect().width))).toEqual(Array(12).fill(176));
  await scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  expect(await scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(500);
  expect((await bounds(leftAxis)).x).toBeCloseTo(leftBounds.x, 0);
  expect((await bounds(rightAxis)).x).toBeCloseTo(rightBounds.x, 0);
  const lastRoom = await bounds(headings.last());
  expect(lastRoom.x + lastRoom.width).toBeCloseTo(rightBounds.x, 0);
  expect((await bounds(leftTime)).y).toBeCloseTo((await bounds(rightTime)).y, 0);
  await scroll.evaluate(el => { el.scrollLeft = 0; });

  const firstShift = column.locator('[data-calendar-shift-row="09:00"]');
  const nextShift = column.locator('[data-calendar-shift-row="11:45"]');
  await expect(firstShift).toHaveText("Анна Соколова");
  await expect(firstShift.locator("span")).toHaveAttribute("title", "Анна Соколова");
  await expect(nextShift).toHaveText("Илья Ким");
  const headingTop = (await bounds(heading)).y;
  const headingHeight = (await bounds(heading)).height;
  expect(headingHeight).toBeLessThan(40);
  await expect(currentShift).toHaveCount(0);
  await expect(grid.getByText("Нет смены", { exact: true })).toHaveCount(0);
  const firstTop = await firstShift.evaluate(el => (el as HTMLElement).offsetTop);
  const nextTop = await nextShift.evaluate(el => (el as HTMLElement).offsetTop);
  await scroll.evaluate((el, top) => { el.scrollTop = top + 35; }, firstTop);
  await expect(currentShift).toHaveText("Анна Соколова");
  await expect(currentShift).toHaveAttribute("title", "Анна Соколова");
  expect((await bounds(currentShift)).y).toBeCloseTo(headingTop + headingHeight, 0);
  await scroll.evaluate((el, top) => { el.scrollTop = top - 7; }, nextTop);
  await expect(currentShift).toHaveCount(0);
  await scroll.evaluate((el, top) => { el.scrollTop = top + 35; }, nextTop);
  await expect(currentShift).toHaveText("Илья Ким");
  await expect(currentShift).toHaveAttribute("title", "Илья Ким");
  await expect(heading).toHaveText("Кабинет 1");
  expect((await bounds(heading)).y).toBeCloseTo(headingTop, 0);
  expect((await bounds(currentShift)).y).toBeCloseTo(headingTop + headingHeight, 0);
  expect((await bounds(heading)).height).toBe(headingHeight);
  await page.screenshot({ path: info.outputPath("01-compact-grid.png") });

  await scroll.evaluate(el => { el.scrollTop = 0; });
  const strip = column.locator('[data-calendar-shift-row="10:30"]');
  await expect(otherColumn.locator('[data-calendar-shift-row="10:30"]')).toHaveText("София Ли");
  const stripBox = await bounds(strip);
  expect(stripBox.height).toBe(28);
  const slots = ["10:15", "10:30", "10:45", "11:00"].map(time => column.locator(`[data-slot-time="${time}"]`));
  const boxes = await Promise.all(slots.map(bounds));
  expect(boxes.every(box => Math.abs(box.height - 24.75) < 0.2)).toBe(true);
  const viewport = await bounds(scroll);
  expect(boxes.every(box => box.x + 40 > viewport.x + leftBounds.width && box.x + 40 < viewport.x + viewport.width - rightBounds.width
    && box.y + 12 < viewport.y + viewport.height)).toBe(true);
  expect(boxes[0].y + boxes[0].height).toBeCloseTo(stripBox.y, 0);
  expect(boxes[1].y).toBeCloseTo(stripBox.y + stripBox.height, 0);
  await page.mouse.click(stripBox.x + 40, stripBox.y + stripBox.height / 2);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(0);
  const x = boxes[0].x + 40;
  const highlighted = column.locator("[data-calendar-selected-slot]");
  const expectedSlots = ["10:15–10:30", "10:30–10:45", "10:45–11:00", "11:00–11:15"];
  await page.mouse.move(x, boxes[0].y + 12);
  await page.mouse.down();
  for (const box of boxes.slice(1)) await page.mouse.move(x, box.y + 12, { steps: 6 });
  await expect(column.locator('[aria-live="polite"]')).toHaveText("10:15–11:15");
  await expect(highlighted).toHaveText(expectedSlots);
  expect((await bounds(highlighted.nth(1))).y).toBeCloseTo(stripBox.y + stripBox.height, 0);
  await page.screenshot({ path: info.outputPath("02-hour-across-shift.png") });
  await page.mouse.up();
  const dialogTitle = dialog.getByRole("heading", { level: 2, name: /Новая запись/ });
  await expect(dialogTitle).toContainText("10:15–11:15");
  await expect(dialogTitle).toContainText("Кабинет 1");
  await page.screenshot({ path: info.outputPath("03-hour-in-form.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(highlighted).toHaveCount(0);

  await page.mouse.move(x, boxes[3].y + 12);
  await page.mouse.down();
  for (const box of boxes.slice(0, 3).reverse()) await page.mouse.move(x, box.y + 12, { steps: 6 });
  await expect(highlighted).toHaveText(expectedSlots);
  await page.mouse.up();
  await expect(dialogTitle).toContainText("10:15–11:15");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await slots[3].press("Shift+ArrowUp");
  await expect(highlighted).toHaveText(expectedSlots.slice(2));
  await slots[3].press("Enter");
  await expect(dialogTitle).toContainText("10:45–11:15");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(leftAxis).toBeVisible();
  await expect(rightAxis).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await slots[1].click();
  await expect(dialogTitle).toContainText("10:30–10:45");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("04-mobile.png") });
});

test("dental day keeps the visible room across dates and offers a mobile room jump", async ({ page }, info) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1" || !fixture, "Requires a disposable dental schedule");
  const { email, date } = fixture!;
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextDate = next.toISOString().slice(0, 10);
  const session = await crmSession(page, email);
  const historicalRooms = [
    { id: 900_001, name: "Кабинет прежней записи 1", is_active: false, resource_type: "room" },
    { id: 900_002, name: "Кабинет прежней записи 2", is_active: false, resource_type: "room" },
  ];
  await page.route(/\/api\/branches\/\d+\/catalog\//, async route => {
    const response = await route.fetch();
    const catalog = await response.json();
    await route.fulfill({ response, json: { ...catalog, physical_resources: [...catalog.physical_resources, ...historicalRooms] } });
  });
  await page.route(/\/api\/appointments\/\?/, async route => {
    if (new URL(route.request().url()).searchParams.get("start_from") !== date) return route.continue();
    const response = await route.fetch();
    const appointments = await response.json();
    const historical = historicalRooms.map((room, index) => ({ id: 900_101 + index, business: session.business,
      status: "completed", start_at: `${date}T09:00:00+05:00`, end_at: `${date}T09:30:00+05:00`,
      client_name: "Учебный пациент", reserved_resources: [{ resource: room.id, resource_name: room.name }] }));
    await route.fulfill({ response, json: { ...appointments, count: appointments.count + historical.length,
      results: [...appointments.results, ...historical] } });
  });

  await page.goto(`/app/dashboard?date=${date}`);
  const grid = page.getByTestId("calendar-day-grid");
  const scroll = grid.getByRole("region", { name: "Расписание дня" });
  const headings = grid.locator("[data-calendar-room-heading]");
  const desktopCalendar = page.getByTestId("dental-mini-calendar");
  await expect(headings).toHaveCount(14);
  await scroll.evaluate(el => { el.scrollLeft = 3 * 176 + 23; el.scrollTop = 240; });
  await desktopCalendar.getByRole("button", { name: "Следующий день" }).click();
  await expect(page).toHaveURL(new RegExp(`date=${nextDate}`));
  await expect(headings).toHaveCount(12);
  await expect.poll(() => scroll.evaluate(el => [el.scrollLeft, el.scrollTop])).toEqual([551, 0]);
  await page.goBack();
  await expect(headings).toHaveCount(14);
  await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBe(551);

  await page.setViewportSize({ width: 390, height: 844 });
  const jump = grid.getByRole("combobox", { name: /Перейти к кабинету/ });
  await jump.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.screenshot({ path: info.outputPath("01-mobile-room-list.png") });
  await page.getByRole("option", { name: "Учебный кабинет 08" }).click();
  const eighth = headings.filter({ hasText: "Учебный кабинет 08" });
  const leftAxis = grid.locator('[data-calendar-time-axis="left"]');
  await expect.poll(async () => Math.abs((await bounds(eighth)).x - (await bounds(leftAxis)).x - 38)).toBeLessThan(1);

  await page.setViewportSize({ width: 320, height: 844 });
  await jump.click();
  await page.getByRole("option", { name: historicalRooms[0].name }).click();
  await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBe(12 * 176);
  await page.getByTestId("dental-schedule-toolbar").locator("[data-calendar-trigger]").click();
  await page.getByRole("dialog", { name: "Выбранный день" }).locator(`[data-date="${nextDate}"]`).click();
  await expect(headings).toHaveCount(12);
  await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(10 * 176);
  const finalHeading = await bounds(headings.last());
  const frame = await bounds(scroll);
  expect(finalHeading.x + finalHeading.width).toBeLessThanOrEqual(frame.x + frame.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.screenshot({ path: info.outputPath("02-mobile-room-fallback.png") });
});
