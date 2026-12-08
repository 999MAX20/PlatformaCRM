import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { ru } from "../src/lib/i18n/ru";
import { crmSession } from "./support/crm-workspace";

const path = "/api/appointment-waitlist/";
const unavailable = { status: 503, json: { detail: "Synthetic unavailable" } };
const matchesQueue = (url: URL) => url.pathname === path;

test("reception recovers the waitlist and saves an entry from the same form", async ({ page, browser }) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable fixture database required");
  test.setTimeout(90_000);
  const fixture = JSON.parse(execFileSync(process.env.E2E_PYTHON!, ["e2e/waitlist-fixture.py"], {
    encoding: "utf8", windowsHide: true,
  }));
  const url = `/app/appointments/waitlist?date=${fixture.day}`;
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await crmSession(page, fixture.north.email);

  // The list query retries a transient response once before showing recovery.
  let releaseRead!: () => void;
  const pendingRead = new Promise<void>(resolve => { releaseRead = resolve; });
  await page.route(matchesQueue, async route => {
    await pendingRead;
    await route.fulfill(unavailable);
  }, { times: 2 });
  await page.goto(url);
  const workspace = page.getByTestId("waitlist-page");
  const queue = workspace.getByRole("region", { name: ru["dental.waitlist.queue"] });
  try {
    await expect(queue.getByRole("status", { name: ru["common.loadingData"] })).toBeVisible();
    await expect(queue.getByText(ru["dental.waitlist.empty"], { exact: true })).toBeHidden();
  } finally {
    releaseRead();
  }
  await queue.getByRole("button", { name: ru["common.retry"], exact: true }).click();
  await expect(queue.getByText(ru["dental.waitlist.empty"], { exact: true })).toBeVisible();
  await expect(workspace.getByText(ru["dental.waitlist.emptyOpenings"], { exact: true })).toBeVisible();

  const add = ru["dental.waitlist.add"];
  await workspace.getByRole("button", { name: add, exact: true }).click();
  const form = page.getByRole("dialog", { name: add, exact: true });
  const save = form.getByRole("button", { name: ru["common.save"], exact: true });
  await expect(save).toBeDisabled();
  const patient = form.getByRole("button", { name: "Пациент Выберите пациента", exact: true });
  await patient.click();
  await page.getByRole("option", { name: fixture.north.patient, exact: true }).click();
  const service = form.getByRole("combobox", { name: /^Услуга/ }).filter({ visible: true });
  await service.click();
  await page.getByRole("option", { name: "Осмотр", exact: true }).click();

  await page.route(matchesQueue, route => route.fulfill(unavailable), { times: 1 });
  await save.click();
  await expect(form.getByTestId("inline-fallback")).toBeVisible();
  await expect(form.getByRole("button", { name: new RegExp(fixture.north.patient) })).toBeVisible();
  await expect(service).toContainText("Осмотр");
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === "POST");
  await save.click();
  expect((await saved).status()).toBe(201);
  await expect(form).toBeHidden();
  const row = queue.getByRole("row").filter({ hasText: fixture.north.patient });
  await expect(row).toContainText(ru["dental.waitlist.state.waiting"]);
  await page.reload();
  await expect(row).toContainText(ru["dental.waitlist.state.waiting"]);
  await expect(workspace.getByRole("link", { name: ru["dental.waitlist.back"] })).toHaveAttribute("href", `/app/dashboard?date=${fixture.day}`);

  const viewer = await browser.newContext();
  try {
    const view = await viewer.newPage();
    await view.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
    const session = await crmSession(view, fixture.south.email);
    await view.goto(url);
    const list = view.getByTestId("waitlist-page");
    await expect(list.getByRole("row").filter({ hasText: fixture.south.patient })).toBeVisible();
    await expect(list.getByText(fixture.north.patient, { exact: true })).toHaveCount(0);
    await expect(list.getByRole("button", { name: add, exact: true })).toHaveCount(0);
    await expect(list.getByRole("button", { name: ru["dental.waitlist.remove"], exact: true })).toHaveCount(0);

    const denied = await view.request.post(`${process.env.E2E_API_BASE_URL}${path}`, {
      headers: session.headers, data: {
        business_id: session.business, branch: fixture.south.branch, client: fixture.south.client,
        service: fixture.service, from_date: fixture.day, to_date: fixture.day,
      },
    });
    expect(denied.status()).toBe(403);
    const persisted = await session.read("appointment-waitlist", { business_id: session.business });
    expect(persisted.items).toHaveLength(1);
    expect(persisted.items[0].client).toBe(fixture.south.patient);
  } finally {
    await viewer.close();
  }
});
