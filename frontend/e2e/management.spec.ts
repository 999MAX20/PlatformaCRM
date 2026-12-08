import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";
import type { ManagementCatalog } from "../src/api/management";
import { shiftDate, weekdayOf } from "../src/features/business/schedule";

type Fixture = { email: string; business: number; branch: number; staff: number; room: number; service: number; manager_email: string; stock_appointment?: number };
const fixtures: Record<string, Fixture> = process.env.MANAGEMENT_FIXTURE ? JSON.parse(readFileSync(process.env.MANAGEMENT_FIXTURE, "utf8")) : {};
test.beforeEach(() => { test.skip(process.env.ZANI_QUALITY_GATE !== "1" || !process.env.MANAGEMENT_FIXTURE, "Requires disposable Management fixtures"); });

async function choose(page: Page, label: string, value: string, within: Page | Locator = page) {
  await within.getByRole("combobox", { name: new RegExp(`^${label} `) }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
async function save(dialog: Locator, dictionary = ru) {
  await dialog.getByRole("button", { name: dictionary["common.save"], exact: true }).click();
  await expect(dialog).not.toBeVisible();
}

test("management navigation: real service, specialist and room links survive reload", async ({ page }, info) => {
  const f = fixtures.desktop;
  const session = await crmSession(page, f.email);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app/business");
  await expect(page).toHaveURL(/business\/services/);
  await expect(page.getByTestId("management-workspace")).toBeVisible();
  const nav = page.getByRole("navigation", { name: ru["business.navigationLabel"], exact: true });
  await expect(nav.getByRole("link")).toHaveCount(6);
  const sidebar = page.locator(".management-sidebar");
  const sidebarBounds = await sidebar.boundingBox();
  const pageTitle = await page.locator("[data-app-header]").getByText(ru["nav.business"], { exact: true }).boundingBox();
  expect(sidebarBounds?.x).toBe(pageTitle?.x);
  await nav.getByRole("link", { name: ru["management.specialists"], exact: true }).click();
  await page.getByRole("button", { name: ru["management.addSpecialist"], exact: true }).first().click();
  let dialog = page.getByRole("dialog", { name: ru["management.addSpecialist"], exact: true });
  await dialog.getByLabel(ru["management.fullName"], { exact: true }).fill("Dana Management");
  await dialog.getByLabel(ru["management.profession"], { exact: true }).fill("Consultant");
  await expect(dialog.getByRole("checkbox", { name: "Consultation", exact: true })).toHaveCount(0);
  await save(dialog);
  let catalog = await session.read("management", { business: f.business }) as ManagementCatalog;
  const specialist = catalog.resources.find(row => row.name === "Dana Management")!;
  expect(specialist).toBeTruthy();
  expect(catalog.assignments.find(row => row.resource === specialist.id)?.service_ids).toEqual([]);
  await nav.getByRole("link", { name: ru["nav.services"], exact: true }).click();
  await page.getByRole("button", { name: "Consultation", exact: true }).click();
  dialog = page.getByRole("dialog", { name: ru["management.editService"], exact: true });
  await dialog.getByRole("checkbox", { name: "Dana Management", exact: true }).check();
  await dialog.getByLabel(ru["management.price"], { exact: true }).fill("0");
  await dialog.getByRole("checkbox", { name: ru["management.requiresRoom"], exact: true }).check();
  await dialog.getByRole("checkbox", { name: "Main room", exact: true }).check();
  await save(dialog);
  await page.reload();
  await expect(page.locator("tbody")).toContainText(ru["management.free"]);
  await expect(page.locator("tbody")).toContainText("Dana Management");
  catalog = await session.read("management", { business: f.business }) as ManagementCatalog;
  expect(catalog.services.find(row => row.id === f.service)?.price_from).toBe("0.00");
  expect(catalog.room_options.some(row => row.resource_id === f.room && row.service_id === f.service)).toBe(true);
  await page.screenshot({ path: info.outputPath("services-desktop.png"), fullPage: true });
  await nav.getByRole("link", { name: ru["management.specialists"], exact: true }).click();
  await page.getByRole("button", { name: "Dana Management", exact: true }).click();
  dialog = page.getByRole("dialog", { name: ru["management.editSpecialist"], exact: true });
  await dialog.getByLabel(ru["management.profession"], { exact: true }).fill("Senior Consultant");
  await save(dialog);
  catalog = await session.read("management", { business: f.business }) as ManagementCatalog;
  expect(catalog.assignments.find(row => row.resource === specialist.id)?.service_ids).toEqual([f.service]);
  await nav.getByRole("link", { name: ru["management.rooms"], exact: true }).click();
  await expect(page.locator("tbody")).toContainText("Consultation");
  await page.getByRole("button", { name: ru["management.addRoom"], exact: true }).first().click();
  dialog = page.getByRole("dialog", { name: ru["management.addRoom"], exact: true });
  await dialog.getByLabel(ru["management.name"], { exact: true }).fill("Second room");
  await dialog.getByRole("checkbox", { name: "Consultation", exact: true }).check();
  await save(dialog);
  await nav.getByRole("link", { name: ru["branches.title"], exact: true }).click();
  await expect(page.getByRole("article")).toContainText("Second room");
  await page.getByRole("button", { name: ru["common.edit"], exact: true }).click();
  dialog = page.getByRole("dialog", { name: ru["management.editBranch"], exact: true });
  await dialog.getByLabel(ru["management.city"], { exact: true }).fill("Almaty");
  await dialog.getByLabel(ru["management.address"], { exact: true }).fill("Example street 22");
  await save(dialog);
  await page.reload();
  await expect(page.getByRole("article")).toContainText("Almaty, Example street 22");
  await page.screenshot({ path: info.outputPath("branch-desktop.png"), fullPage: true });
  await nav.getByRole("link", { name: ru["nav.workingHours"], exact: true }).click();
  await expect(page.getByRole("table")).toContainText("Anna");
  await expect(page.getByRole("table")).toContainText(`Management desktop`);
  await expect(page.getByText("Asia/Almaty", { exact: true })).toHaveCount(0);
  for (const selector of ["services", "staff", "resources", "branches", "working-hours", "stock"]) {
    await nav.locator(`a[href$="/app/business/${selector}"]`).click();
    await expect(nav.locator('a[aria-current="page"]')).toHaveAttribute("href", `/app/business/${selector}`);
    expect(await sidebar.boundingBox()).toEqual(sidebarBounds);
  }
  await nav.getByRole("link", { name: ru["nav.workingHours"], exact: true }).click();
  const toolbar = page.getByTestId("management-schedule-toolbar");
  await expect(toolbar).toBeVisible();
  const controlBottoms = await toolbar.evaluate(node => [...node.children].map(element => element.getBoundingClientRect().bottom));
  expect(Math.max(...controlBottoms) - Math.min(...controlBottoms)).toBeLessThan(2);
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("schedule-desktop.png"), fullPage: true });
});

test("stock opens from Management and displays merchandise, zero, missing stock and SKU search", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await crmSession(page, fixtures.desktop.email);
  await page.goto("/app/business");
  await page.getByRole("link", { name: ru["management.stock.title"], exact: true }).click();
  await expect(page).toHaveURL(/business\/stock/);
  await page.getByRole("tab", { name: "МойСклад" }).click();
  const table = page.getByRole("table", { name: ru["management.stock.title"] });
  const paper = table.getByRole("row", { name: /Pilot paper/ });
  await expect(paper.getByRole("cell", { name: "3", exact: true })).toHaveCount(2);
  await expect(paper.getByRole("cell", { name: "0", exact: true })).toBeVisible();
  const pen = table.getByRole("row", { name: /Pilot pen/ });
  await expect(pen.getByRole("cell", { name: ru["management.stock.unknown"], exact: true })).toHaveCount(3);
  await page.screenshot({ path: info.outputPath("stock-desktop.png"), fullPage: true });
  await page.getByLabel(ru["management.stock.search"], { exact: true }).fill("PEN-01");
  await expect(paper).toHaveCount(0);
  await expect(pen).toBeVisible();
  await page.getByLabel(ru["management.stock.search"], { exact: true }).fill("unknown SKU");
  await expect(page.getByText(ru["management.stock.noMatch"], { exact: true })).toBeVisible();
});

test("stock rows fit a mobile viewport", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await crmSession(page, fixtures.mobile.email);
  await page.goto("/app/business/stock");
  await page.getByRole("tab", { name: "МойСклад" }).click();
  await expect(page.getByRole("heading", { name: ru["management.stock.title"], exact: true })).toBeVisible();
  await expect(page.getByText("Pilot paper", { exact: true })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("stock-mobile.png"), fullPage: true });
});

test("internal stock creates a material, counts it and issues it from a visit", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = fixtures.desktop;
  expect(fixture.stock_appointment).toBeTruthy();
  const session = await crmSession(page, fixture.email);
  await page.goto("/app/business/stock");
  await page.getByRole("button", { name: ru["stock.add"], exact: true }).click();
  const material = "Перчатки нитриловые, M";
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel(ru["management.name"], { exact: true }).fill(material);
  await dialog.getByLabel(ru["stock.sku"], { exact: true }).fill("GL-M");
  await dialog.getByLabel(ru["stock.category"], { exact: true }).fill("Расходники");
  await dialog.getByLabel(ru["stock.initial"], { exact: true }).fill("20");
  await save(dialog);
  const row = page.getByRole("row").filter({ hasText: material });
  await expect(row.getByRole("cell", { name: "20", exact: true })).toBeVisible();
  await page.getByRole("button", { name: ru["stock.count"], exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel(`${ru["stock.actual"]} · ${material}`, { exact: true }).fill("18");
  await dialog.getByRole("button", { name: ru["stock.post"], exact: true }).click();
  await expect(row.getByRole("cell", { name: "18", exact: true })).toBeVisible();
  await page.goto(`/app/appointments/${fixture.stock_appointment}`);
  await page.getByRole("button", { name: ru["stock.consume"], exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: new RegExp(material) }).click();
  await dialog.getByLabel(`${material} · ${ru["stock.unit.piece"]}`, { exact: true }).fill("2");
  await dialog.getByRole("button", { name: ru["stock.post"], exact: true }).click();
  await expect(page.getByText(material, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("stock-appointment.png"), fullPage: true });
  await page.goto("/app/business/stock");
  await expect(row.getByRole("cell", { name: "16", exact: true })).toBeVisible();
  const result = await session.read("stock", { business: fixture.business, branch: fixture.branch });
  expect(Number(result.items.find((item: { name: string }) => item.name === material).quantity)).toBe(16);
  await page.screenshot({ path: info.outputPath("stock-internal.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("stock-internal-mobile.png"), fullPage: true });
  await page.getByRole("tab", { name: "МойСклад" }).click();
  await expect(page.getByText("Pilot paper", { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("save error retains fields, draft guard, date-effective schedule and absences", async ({ page }, info) => {
  const f = fixtures.recovery;
  const session = await crmSession(page, f.email);
  await page.goto("/app/business/services");
  await page.getByRole("button", { name: ru["management.addService"], exact: true }).first().click();
  let dialog = page.getByRole("dialog", { name: ru["management.addService"], exact: true });
  await dialog.getByLabel(ru["management.name"], { exact: true }).fill("Recovery service");
  await page.route("**/api/management/services/", route => route.fulfill({ status: 503, json: { detail: "Temporary test failure" } }), { times: 1 });
  await dialog.getByRole("button", { name: ru["common.save"], exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByLabel(ru["management.name"], { exact: true })).toHaveValue("Recovery service");
  await save(dialog);
  await page.goto(`/app/business/working-hours?branch=${f.branch}&resource=${f.staff}&date=2030-01-07`);
  await page.getByRole("button", { name: ru["business.weekTemplate"], exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel(ru["management.effectiveFrom"], { exact: true }).fill("14.01.2030");
  await dialog.getByLabel(ru["branches.start"], { exact: true }).fill("10:00");
  await save(dialog);
  const config = await session.read(`branches/${f.branch}/configuration`);
  expect(config.days.some((row: { resource: number; effective_from: string; intervals: { start: string }[] }) => row.resource === f.staff && row.effective_from === "2030-01-14" && row.intervals[0].start === "10:00")).toBe(true);
  await page.goto(`/app/business/staff`);
  await page.getByLabel(`${ru["management.actions"]}: Anna`, { exact: true }).click();
  await page.getByRole("button", { name: ru["management.unavailability"], exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel(ru["branches.absenceStart"], { exact: true }).fill("01.02.2030");
  await dialog.getByLabel(ru["branches.absenceEnd"], { exact: true }).fill("02.02.2030");
  await save(dialog);
  expect(await session.read(`resources/${f.staff}/absences`)).toHaveLength(1);
  await page.getByRole("button", { name: "Anna", exact: true }).click();
  dialog = page.getByRole("dialog", { name: ru["management.editSpecialist"], exact: true });
  await dialog.getByLabel(ru["management.fullName"], { exact: true }).fill("Unsaved name");
  await dialog.getByRole("button", { name: ru["common.cancel"], exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(2);
  await page.getByRole("button", { name: ru["actions.discardChanges"], exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Anna", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("recovery-staff.png"), fullPage: true });
});

for (const [label, dictionary, width] of [["mobile", ru, 320], ["kk", kk, 390], ["en", en, 768]] as const) {
  test(`${label} responsive navigation, all five pages and keyboard form`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await crmSession(page, fixtures[label].email);
    await page.evaluate(value => localStorage.setItem("ai_smb_language", value), label === "mobile" ? "ru" : label);
    await page.goto("/app/business/services");
    for (const key of ["nav.services", "management.specialists", "management.rooms", "branches.title", "nav.workingHours"]) {
      await choose(page, dictionary["management.section"], dictionary[key]);
      await expect(page.getByRole("heading", { name: new RegExp(`^${dictionary[key]}`) }).first()).toBeVisible();
      await noOverflow(page);
      await page.screenshot({ path: info.outputPath(`${label}-${key.replace(".", "-")}.png`), fullPage: true });
    }
    await choose(page, dictionary["management.section"], dictionary["management.rooms"]);
    await page.getByRole("button", { name: dictionary["management.addRoom"], exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: dictionary["management.addRoom"], exact: true });
    await dialog.getByLabel(dictionary["management.name"], { exact: true }).fill(`Room ${label}`);
    await page.keyboard.press("Tab");
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath(`${label}-room-form.png`), fullPage: true });
    await save(dialog, dictionary);
    await expect(page.locator("tbody")).toContainText(`Room ${label}`);
  });
}

test("manager views real data without configuration writes", async ({ page }) => {
  const f = fixtures.desktop;
  const session = await crmSession(page, f.manager_email);
  await page.goto("/app/business/services");
  await expect(page.locator("tbody")).toContainText("Consultation");
  await expect(page.getByRole("button", { name: ru["management.addService"], exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: ru["common.edit"], exact: true })).toHaveCount(0);
  const response = await page.request.post(`${process.env.E2E_API_BASE_URL}/api/management/services/`, { headers: session.headers, data: { business: f.business, name: "Denied", duration_minutes: 30, price_from: null, locations: [] } });
  expect(response.status()).toBe(403);
});


test("service activity, archive, restore and unused deletion persist", async ({ page }) => {
  const f = fixtures.recovery;
  const session = await crmSession(page, f.email);
  await page.goto("/app/business/services");
  await page.getByRole("button", { name: ru["management.addService"], exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: ru["management.addService"], exact: true });
  await dialog.getByLabel(ru["management.name"], { exact: true }).fill("Lifecycle service");
  await dialog.getByRole("checkbox", { name: ru["management.active"], exact: true }).uncheck();
  await dialog.getByRole("checkbox", { name: "Management recovery", exact: true }).uncheck();
  await save(dialog);
  let catalog = await session.read("management", { business: f.business }) as ManagementCatalog;
  const id = catalog.services.find(row => row.name === "Lifecycle service")!.id;
  expect(catalog.services.find(row => row.id === id)?.is_active).toBe(false);
  const perform = async (operation: "activate" | "archive" | "restore" | "delete") => {
    await page.getByLabel(`${ru["management.actions"]}: Lifecycle service`, { exact: true }).click();
    await page.getByRole("button", { name: ru[`management.${operation}`], exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: ru[`management.${operation}`], exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(async () => {
      catalog = await session.read("management", { business: f.business }) as ManagementCatalog;
      const row = catalog.services.find(item => item.id === id);
      return operation === "delete" ? !row : operation === "activate" ? row?.is_active : operation === "archive" ? row?.is_archived : row && !row.is_archived && !row.is_active;
    }).toBeTruthy();
    await page.reload();
  };
  await perform("activate");
  await perform("archive");
  await choose(page, ru["management.state"], ru["management.archived"]);
  await perform("restore");
  await choose(page, ru["management.state"], ru["management.current"]);
  await perform("delete");
});

test("dental layout stays fixed, long options are searchable and shift hours save", async ({ page }, info) => {
  const f = fixtures.dental;
  const session = await crmSession(page, f.email);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/business/services?branch=${f.branch}`);
  const nav = page.getByRole("navigation", { name: ru["business.navigationLabel"], exact: true });
  const sidebar = page.locator(".management-sidebar");
  const rows = page.locator(".management-catalog-table tbody tr");
  await expect(rows).toHaveCount(100);
  expect(await rows.evaluateAll(rows => new Set(rows.map(row => row.getBoundingClientRect().height)).size)).toBe(1);
  const startBounds = await sidebar.boundingBox();
  await page.evaluate(() => window.scrollTo(0, 800));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect(await sidebar.boundingBox()).toEqual(startBounds);
  await nav.getByRole("link", { name: ru["management.rooms"], exact: true }).click();
  await expect(rows).toHaveCount(2);
  expect(await sidebar.boundingBox()).toEqual(startBounds);
  expect(await rows.evaluateAll(rows => new Set(rows.map(row => row.getBoundingClientRect().height)).size)).toBe(1);
  await page.getByRole("button", { name: ru["management.addRoom"], exact: true }).click();
  const dialog = page.getByRole("dialog");
  const choices = dialog.getByRole("group", { name: ru["nav.services"], exact: true });
  await expect(choices.getByRole("checkbox")).toHaveCount(100);
  const list = choices.locator(".management-choice-list");
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight && element.clientHeight <= 160)).toBe(true);
  const search = choices.getByRole("textbox");
  await search.fill("100");
  await search.press("Enter");
  await expect(choices.getByRole("checkbox")).toHaveCount(1);
  await expect(choices.getByRole("checkbox", { name: "Клиническая услуга 100" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("room-100-services.png") });
  await dialog.getByRole("button", { name: ru["common.cancel"], exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.goto(`/app/business/shifts?branch=${f.branch}&view=exceptions&date=2030-01-07`);
  const toolbar = page.getByTestId("management-schedule-toolbar");
  await expect(toolbar).toBeVisible();
  const toolbarBoxes = await toolbar.evaluate(node => [...node.children].map(element => element.getBoundingClientRect().bottom));
  expect(Math.max(...toolbarBoxes) - Math.min(...toolbarBoxes)).toBeLessThan(2);
  await expect(page.getByText("Asia/Almaty", { exact: true })).toHaveCount(0);
  const cell = page.getByRole("table").getByRole("button", { name: /Анна Соколова.*09:00–12:00.*13:00–17:00/ });
  await expect(cell).toBeVisible();
  await expect(cell.getByText("+1", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("shifts-desktop.png") });
  await cell.click();
  await expect(dialog.getByLabel(ru["branches.start"], { exact: true })).toHaveCount(2);
  await expect(dialog.getByRole("combobox", { name: new RegExp(ru["calendar.shiftRoom"]) })).toHaveCount(2);
  await dialog.getByLabel(ru["branches.start"], { exact: true }).first().fill("09:15");
  await dialog.getByRole("button", { name: ru["common.save"], exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const config = await session.read(`branches/${f.branch}/configuration`);
  expect(config.days.find((row: {resource: number; date: string}) => row.resource === f.staff && row.date === "2030-01-07")?.intervals[0])
    .toMatchObject({ start: "09:15", room: f.room });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toolbar).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("tab", { name: ru["workingHours.weekTitle"], exact: true }).click();
  await page.getByRole("button", { name: ru["weekday.mon"], exact: true }).click();
  await page.getByRole("button", { name: /Анна Соколова, Понедельник/ }).click();
  await dialog.getByText(ru["management.shiftPlanChange"], { exact: true }).click();
  await expect(dialog.getByLabel(ru["management.effectiveFrom"], { exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading")).toHaveCSS("white-space", "normal");
  await page.screenshot({ path: info.outputPath("shifts-template-mobile.png") });
});

test("dental weekly shift recurs next week and date exceptions stay separate", async ({ page }, info) => {
  const f = fixtures.dental;
  const session = await crmSession(page, f.email);
  await page.setViewportSize({ width: 1440, height: 900 });
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Almaty", dateStyle: "short" }).format(new Date());
  const monday = shiftDate(today, (7 - weekdayOf(today)) % 7);
  const nextMonday = shiftDate(monday, 7);
  const weeklyTab = page.getByRole("tab", { name: ru["workingHours.weekTitle"], exact: true });
  const exceptionsTab = page.getByRole("tab", { name: ru["management.shiftExceptions"], exact: true });
  const table = page.getByRole("table");
  const toolbar = page.getByTestId("management-schedule-toolbar");
  const doctor = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Анна Соколова", exact: true }) });
  const mondayCell = doctor.getByRole("button").first();
  const dialog = page.getByRole("dialog");
  const start = dialog.getByLabel(ru["branches.start"], { exact: true }).first();
  const datedLabel = (date: string) => `${date.slice(-2)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;

  await page.goto(`/app/business/shifts?branch=${f.branch}&date=${monday}`);
  await expect(weeklyTab).toHaveAttribute("aria-selected", "true");
  await expect(toolbar.getByLabel(ru["appointment.date"], { exact: true })).toHaveCount(0);
  await expect(table.getByRole("columnheader")).toHaveText([
    ru["management.specialists"],
    ru["weekday.monShort"], ru["weekday.tueShort"], ru["weekday.wedShort"], ru["weekday.thuShort"],
    ru["weekday.friShort"], ru["weekday.satShort"], ru["weekday.sunShort"],
  ]);
  await expect(table.getByRole("rowheader", { name: "Дневной филиал" })).toHaveCount(0);
  await mondayCell.click();
  await expect(dialog.getByRole("heading")).toContainText("Анна Соколова");
  await expect(dialog.getByRole("heading")).toContainText("Дневной филиал");
  await expect(dialog.getByRole("heading")).toContainText(ru["weekday.mon"]);
  await expect(dialog.getByLabel(ru["management.effectiveFrom"], { exact: true })).toBeHidden();
  await expect(dialog.getByLabel(ru["branches.start"], { exact: true })).toHaveCount(2);
  const dayOff = dialog.getByRole("switch", { name: ru["workingHours.dayOff"], exact: true });
  await dayOff.click();
  await expect(start).toHaveCount(0);
  await dayOff.click();
  await expect(start).toHaveValue("09:00");
  await start.fill("09:30");
  await expect(dialog.getByText("09:30–12:00, Кабинет 1", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("weekly-editor.png") });
  await save(dialog);
  await expect(mondayCell).toContainText("09:30–12:00");
  const config = await session.read(`branches/${f.branch}/configuration`);
  expect(config.days).toEqual(expect.arrayContaining([expect.objectContaining({
    date: null, weekday: 0, resource: f.staff, effective_from: today,
    intervals: [{ start: "09:30", end: "12:00", room: f.room }, { start: "13:00", end: "17:00", room: f.room }],
  })]));

  await exceptionsTab.click();
  await expect(exceptionsTab).toHaveAttribute("aria-selected", "true");
  await expect(toolbar.getByLabel(ru["appointment.date"], { exact: true })).toHaveValue(datedLabel(monday));
  await expect(mondayCell).toContainText("09:30–12:00");
  await page.getByRole("button", { name: ru["business.nextWeek"], exact: true }).click();
  await expect(toolbar.getByLabel(ru["appointment.date"], { exact: true })).toHaveValue(datedLabel(nextMonday));
  await expect(mondayCell).toContainText("09:30–12:00");
  await page.screenshot({ path: info.outputPath("following-week.png") });
  await mondayCell.click();
  await expect(dialog.getByRole("heading")).toContainText("Дневной филиал");
  await expect(dialog.getByText(ru["management.shiftPlanChange"], { exact: true })).toHaveCount(0);
  await start.fill("10:15");
  await save(dialog);
  await expect(mondayCell).toContainText("10:15–12:00");
  await expect(mondayCell).toHaveAccessibleName(/Исключение/);
  await weeklyTab.click();
  await expect(mondayCell).toContainText("09:30–12:00");
  await exceptionsTab.click();
  await mondayCell.click();
  await dialog.getByRole("button", { name: ru["branches.removeOverride"], exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(mondayCell).toContainText("09:30–12:00");

  await page.setViewportSize({ width: 390, height: 844 });
  await weeklyTab.click();
  await page.getByRole("button", { name: ru["weekday.mon"], exact: true }).click();
  await page.getByRole("button", { name: /Анна Соколова, Понедельник.*09:30–12:00/ }).click();
  await expect(dialog.getByRole("heading")).toContainText("Дневной филиал");
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("weekly-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/dashboard?date=${nextMonday}`);
  const grid = page.getByTestId("calendar-day-grid");
  await expect(grid.getByText("Анна Соколова · 09:30–12:00", { exact: true }).last()).toBeVisible();
  await page.screenshot({ path: info.outputPath("next-week-dental-calendar.png") });
});
