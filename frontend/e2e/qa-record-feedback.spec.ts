import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

test("today dashboard link preserves the counted record scope", async ({ page }, info) => {
  const session = await crmSession(page);
  const queues = await session.read("work-queues", { business: session.business, workflow: "appointments" });
  await page.goto("/app/dashboard");
  const metric = page.getByTestId("dashboard-metric-today_appointments");
  await expect(metric).toContainText(String(queues.summary.today_appointments));
  const loaded = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/appointments/workspace/" && url.searchParams.get("workflow") === "not_cancelled" && response.status() === 200;
  });
  await metric.click();
  const result = await (await loaded).json();
  expect(result.count).toBe(queues.summary.today_appointments);
  expect(result.results.every((record: { status: string }) => record.status !== "cancelled")).toBeTruthy();
  expect(new URL(page.url()).searchParams.get("from")).toBe(queues.day);
  expect(new URL(page.url()).searchParams.get("to")).toBe(queues.day);
  await expect(page.getByRole("combobox", { name: ru["records.pipeline"], exact: true })).toContainText(ru["records.notCancelled"]);
  await page.screenshot({ path: info.outputPath("qa008-filter.png") });
});

test("absence conflict explains recovery and retains dates", async ({ page }, info) => {
  const session = await crmSession(page);
  const catalog = await session.read("management", { business: session.business });
  const name = `QA010 ${info.project.name} ${Date.now()}`;
  if (!catalog.branches.length) {
    const visits = await session.list<{ id: number; business: number; status: string; end_at: string }>("appointments");
    for (const visit of visits.filter(item => item.business === session.business && ["created", "confirmed", "rescheduled"].includes(item.status) && new Date(item.end_at).getTime() > Date.now())) {
      await session.action(`appointments/${visit.id}/cancel`, { reason: "Prepare isolated Management fixture" });
    }
  }
  const branch = (catalog.branches.find((item: { archived_at: string | null }) => !item.archived_at)
    || await session.create<{ id: number }>("management/branches", { name, city: "", address: "Synthetic QA", phone: "", service_ids: [], specialist_ids: [] })).id;
  const client = await session.create<{ id: number }>("clients", { full_name: name });
  const staff = await session.create<{ id: number }>("management/staff", { name, locations: [{ branch, service_ids: [] }] });
  const service = await session.create<{ id: number }>("management/services", { name, duration_minutes: 30, price_from: null, locations: [{ branch, specialist_ids: [staff.id], room_ids: [] }] });
  for (const resource of [null, staff.id]) await session.action(`branches/${branch}/schedule`, { resource, date: "2030-01-07", intervals: [{ start: "09:00", end: "18:00" }] });
  const visit = await session.create<{ id: number }>("appointments", { branch, client: client.id, resource: staff.id, service: service.id, start_at: "2030-01-07T10:00:00+05:00" });
  await page.goto(`/app/business/staff?resource=${staff.id}&absence=1`);
  const dialog = page.getByRole("dialog", { name: `${ru["management.unavailability"]}: ${name}`, exact: true });
  const start = dialog.getByLabel(ru["branches.absenceStart"], { exact: true });
  const end = dialog.getByLabel(ru["branches.absenceEnd"], { exact: true });
  await start.fill("2030-01-07");
  await end.fill("2030-01-07");
  const rejected = page.waitForResponse(response => response.url().endsWith(`/api/resources/${staff.id}/absences/`) && response.request().method() === "POST");
  await dialog.getByRole("button", { name: ru["common.save"], exact: true }).click();
  expect((await rejected).status()).toBe(409);
  await expect(dialog.getByText(ru["actions.errorFutureAppointments"], { exact: true })).toBeVisible();
  await expect(start).toHaveValue("2030-01-07");
  await expect(end).toHaveValue("2030-01-07");
  expect(await session.read(`resources/${staff.id}/absences`)).toHaveLength(0);
  await expect.poll(async () => dialog.getByText(ru["actions.errorFutureAppointments"], { exact: true }).evaluate(element => {
    const box = element.getBoundingClientRect();
    return box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight;
  })).toBe(true);
  await page.screenshot({ path: info.outputPath("qa010-retained-error.png"), animations: "disabled" });
  await session.action(`appointments/${visit.id}/cancel`, { reason: "Synthetic absence recovery" });
  await dialog.getByRole("button", { name: ru["common.save"], exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await session.read(`resources/${staff.id}/absences`)).toHaveLength(1);
});

test("resource history identifies the permitted object", async ({ page }, info) => {
  const session = await crmSession(page);
  const name = `QA005 ${info.project.name} ${Date.now()}`;
  const resource = await session.create<{ id: number }>("resources", { name, kind: "staff" });
  const events = await session.read("activity-events", { business: session.business, entity_type: "Resource", entity_id: resource.id });
  expect(events.results.length).toBeGreaterThan(0);
  const event = events.results[0];
  expect(event.entity_name).toBe(name);
  await page.goto(`/app/timeline?entity_type=Resource&entity_id=${resource.id}`);
  const row = page.locator(`[data-testid="timeline-event-${event.id}"]:visible`);
  await expect(row).toContainText(name);
  await row.click();
  await expect(page.getByTestId("timeline-details")).toContainText(name);
  await page.screenshot({ path: info.outputPath("qa005-resource-history.png"), animations: "disabled" });
});

test("specialist schedule opens an assigned branch", async ({ page }, info) => {
  const session = await crmSession(page);
  const name = `QA012 ${info.project.name} ${Date.now()}`;
  const branch = await session.create<{ id: number }>("management/branches", { name, city: "", address: "Synthetic QA", phone: "", service_ids: [], specialist_ids: [] });
  const staff = await session.create<{ id: number }>("management/staff", { name, locations: [{ branch: branch.id, service_ids: [] }] });
  await page.goto("/app/business/staff");
  const row = page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });
  await row.getByRole("link", { name: ru["management.editSchedule"], exact: true }).click();
  expect(new URL(page.url()).searchParams.get("branch")).toBe(String(branch.id));
  expect(new URL(page.url()).searchParams.get("resource")).toBe(String(staff.id));
  await expect(page.getByRole("combobox", { name: `${ru["branches.branch"]} ${name}`, exact: true })).toContainText(name);
  await expect(page.getByRole("button", { name: new RegExp(`^${name},`) }).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("qa012-branch-context.png") });
});
