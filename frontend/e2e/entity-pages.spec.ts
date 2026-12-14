import { execFileSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";

requireIsolatedEnvironment();
for (const role of ["head", "primary-head", "reception", "assistant"] as const) test(`appointment page role ${role}`, async ({ page }) => {
  const output = execFileSync(process.env.E2E_PYTHON!, ["e2e/entity-pages-fixture.py", ...(role === "primary-head" ? ["--primary-head"] : [])], { env: process.env, windowsHide: true, encoding: "utf8" });
  const fixture = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(role === "primary-head" ? fixture.email : fixture[`${role}_email`]);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  const login = page.waitForResponse(response => response.url().endsWith("/api/auth/token/") && response.request().method() === "POST");
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  const token = (await (await login).json()).access;
  const administrative = role === "reception" || role === "assistant";
  let clinicalRequests = 0;
  page.on("request", request => {
    if (request.url().includes("/encounters/appointment-context/")) clinicalRequests++;
  });
  const access = administrative ? null : page.waitForResponse(response =>
    response.url().includes("/encounters/appointment-context/") && response.request().method() === "GET", { timeout: 35_000 });
  await page.goto(`/app/appointments/${fixture.appointment_id}`);
  const screen = page.getByTestId("appointment-reference-page");
  await expect(screen).toBeVisible();
  if (access) {
    expect((await access).status()).toBe(role === "primary-head" ? 200 : 403);
  } else {
    await expect(screen.locator(".info-visit")).toBeVisible();
    const context = await page.request.get(`${process.env.E2E_API_BASE_URL}/api/medical/encounters/appointment-context/`, {
      params: { business_id: fixture.business_id, appointment_id: fixture.appointment_id },
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(context.status()).toBe(403);
    expect(clinicalRequests).toBe(0);
    await expect(screen.getByRole("textbox", { name: ru["medical.clinical.complaints"] })).toHaveCount(0);
    await expect(screen.getByRole("button", { name: ru["medical.completion.title"] })).toHaveCount(0);
  }
  if (role === "primary-head") {
    await expect(screen.getByLabel(ru["medical.clinical.complaints"], { exact: true })).toBeVisible();
    await expect(screen.locator(".visit-acts").getByRole("button", { name: ru["common.saved"], exact: true })).toBeVisible();
  } else await expect(screen.getByTestId("clinical-appointment-entry")).toHaveCount(0);
});

test("appointment page: clinical desktop and mobile", async ({ page }, info) => {
  const output = execFileSync(process.env.E2E_PYTHON!, ["e2e/entity-pages-fixture.py"], { env: process.env, windowsHide: true, encoding: "utf8" });
  const fixture = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(fixture.email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  await page.goto(`/app/appointments/${fixture.appointment_id}`);
  const screen = page.getByTestId("appointment-reference-page");
  await expect(screen.getByTestId("tooth-chart")).toBeVisible();
  const complaints = screen.getByRole("textbox", { name: ru["medical.clinical.complaints"], exact: true });
  await complaints.fill(`Page appointment ${fixture.appointment_id}`);
  await screen.locator("#appointment-page-tab-history").click();
  const guard = page.getByTestId("clinical-unsaved");
  await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: ru["medical.clinical.continueEditing"], exact: true }).click();
  await expect(guard).toBeHidden();
  await expect(complaints).toHaveValue(`Page appointment ${fixture.appointment_id}`);
  await screen.locator(".visit-acts").getByRole("button", { name: ru["common.save"], exact: true }).click();
  await expect(screen.getByRole("status").filter({ hasText: ru["common.saved"] })).toBeVisible();
  const details = screen.getByRole("button", { name: /^Зуб 16,/ });
  await details.click();
  const tooth = page.getByRole("dialog", { name: "Зуб 16", exact: true });
  await expect(tooth).toBeVisible();
  await tooth.getByRole("textbox", { name: ru["dental.page.toothComment"], exact: true }).fill(`Tooth observation ${fixture.appointment_id}`);
  await page.keyboard.press("Escape");
  await page.getByTestId("tooth-unsaved").getByRole("button", { name: ru["medical.clinical.continueEditing"], exact: true }).click();
  await expect(tooth.getByRole("textbox", { name: ru["dental.page.toothComment"], exact: true })).toHaveValue(`Tooth observation ${fixture.appointment_id}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath("appointment-tooth-desktop.png"), fullPage: true });
  await tooth.getByRole("button", { name: ru["medical.tooth.save"], exact: true }).click();
  await expect(tooth).toHaveCount(0);
  for (const width of [1536, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await details.click();
    await expect(tooth).toBeVisible();
    const observation = tooth.getByRole("textbox", { name: ru["dental.page.toothComment"], exact: true });
    await observation.fill("Unsaved tooth modal draft");
    await page.keyboard.press("Escape");
    const unsaved = page.getByTestId("tooth-unsaved");
    await expect(unsaved).toBeVisible();
    await unsaved.getByRole("button", { name: ru["medical.clinical.continueEditing"], exact: true }).click();
    await expect(observation).toHaveValue("Unsaved tooth modal draft");
    await page.screenshot({ path: info.outputPath(`tooth-modal-${width}.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await unsaved.getByRole("button", { name: ru["medical.clinical.leaveUnsaved"], exact: true }).click();
    await expect(tooth).toBeHidden();
    await expect(details).toBeFocused();
  }
  for (const width of [1536, 390, 320]) {
    await page.setViewportSize({ width, height: 1024 });
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const treatment = screen.getByRole("region", { name: ru["medical.page.treatment"] });
    if (width === 1536) {
      const exam = await screen.locator(".visit-main .exam-form").first().boundingBox();
      const visit = await screen.locator(".visit-aside .info-visit").boundingBox();
      expect(exam?.y).toBeCloseTo(visit!.y, 0);
    } else {
      // The application shell clips overflow, so checking document.scrollWidth alone misses this regression.
      const rightEdges = await screen.locator(".visit-main .exam-form textarea:visible").evaluateAll(fields =>
        fields.map(field => field.getBoundingClientRect().right));
      expect(rightEdges.length).toBeGreaterThan(0);
      for (const edge of rightEdges) expect(edge).toBeLessThanOrEqual(width);
      // The compact list replaces the wide table. Both the controls and the list must now fit.
      expect(await treatment.evaluate(region => region.scrollWidth - region.clientWidth)).toBeLessThanOrEqual(1);
      await expect(treatment.getByRole("button", { name: ru["dental.page.addService"] })).toBeVisible();
      const treatmentBounds = (await treatment.boundingBox())!;
      expect(treatmentBounds.x + treatmentBounds.width).toBeLessThanOrEqual(width);
    }
    await page.screenshot({ path: info.outputPath(`appointment-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 1024 });
  await screen.getByRole("button", { name: ru["medical.completion.title"], exact: true }).click();
  const completion = page.getByTestId("encounter-completion");
  await expect(completion).toBeVisible();
  const dialog = page.getByRole("dialog", { name: ru["dental.page.closeVisit"], exact: true });
  await page.keyboard.press("Tab");
  expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await expect(page).toHaveURL(new RegExp(`/app/appointments/${fixture.appointment_id}`));
  await dialog.getByRole("button", { name: ru["common.cancel"], exact: true }).click();
  await expect(dialog).toBeHidden();
  await screen.locator("#appointment-page-tab-documents").click();
  await expect(screen.getByTestId("medical-documents")).toBeVisible();
  await screen.locator("#appointment-page-tab-visit").click();
  await complaints.fill("Discard this independent draft");
  await screen.locator("#appointment-page-tab-history").click();
  await page.getByTestId("clinical-unsaved").getByRole("button", { name: ru["medical.clinical.leaveUnsaved"], exact: true }).click();
  await screen.locator("#appointment-page-tab-visit").click();
  await expect(complaints).toHaveValue(`Page appointment ${fixture.appointment_id}`);
});

test("appointment administrative page and navigation", async ({ page }, info) => {
  const output = execFileSync(process.env.E2E_PYTHON!, ["e2e/entity-pages-fixture.py"], { env: process.env, windowsHide: true, encoding: "utf8" });
  const fixture = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(fixture.reception_email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  await page.goto(`/app/appointments?client=${fixture.client_id}`);
  await page.getByRole("row").filter({ hasText: "Анна Тестова" }).click();
  const booking = page.getByTestId("calendar-appointment-dialog");
  await expect(booking).toBeVisible();
  const openVisit = booking.getByRole("button", { name: ru["calendar.card.openDetails"], exact: true });
  await openVisit.click();
  await expect(page).toHaveURL(new RegExp(`/app/appointments/${fixture.appointment_id}`));
  const screen = page.getByTestId("appointment-reference-page");
  await expect(screen).toBeVisible();
  const back = screen.locator(".entity-back, .crumb button").first();
  await expect(screen.getByTestId("clinical-appointment-entry")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(screen.getByRole("button", { name: ru["appointment.actionComplete"], exact: true })).toHaveCount(0);
  await back.click();
  await expect(page).toHaveURL(new RegExp(`client=${fixture.client_id}`));
  await page.goto(`/app/calendar?appointment=${fixture.appointment_id}&view=month`);
  // Legacy calendar links route directly to the full appointment page.
  await expect(screen).toBeVisible();
  await expect(booking).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/app/appointments/${fixture.appointment_id}`));
  await back.click();
  await expect(page).toHaveURL(/\/app\/calendar\?/);
  expect(new URL(page.url()).searchParams.get("view")).toBe("month");
  await page.goto(`/app/clients/${fixture.client_id}`);
  const patient = page.getByTestId("client-reference-page");
  await patient.locator("#client-page-tab-visits").click();
  await patient.locator(`[data-visit-id="${fixture.appointment_id}"]`).first().click();
  await expect(screen).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/app/patients/${fixture.client_id}/visits`));
  expect(new URL(page.url()).searchParams.get("v")).toBe(String(fixture.appointment_id));
});

for (const language of ["ru", "kk"] as const) test(`client clinical page ${language}: save and protect draft`, async ({ page }, info) => {
  const output = execFileSync(process.env.E2E_PYTHON!, ["e2e/entity-pages-fixture.py"], { env: process.env, windowsHide: true, encoding: "utf8" });
  const fixture = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  const t = { ru, kk }[language];
  await page.addInitScript(value => localStorage.setItem("ai_smb_language", value), language);
  await page.setViewportSize({ width: language === "ru" ? 1536 : 390, height: 1024 });
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(fixture.email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  const session = page.waitForResponse(response => response.url().endsWith("/api/auth/token/") && response.request().method() === "POST");
  await page.locator('form button[type="submit"]').click();
  const { access } = await (await session).json();
  await expect(page).toHaveURL(/\/app\//);
  const preference = await page.request.patch(process.env.E2E_API_BASE_URL + "/api/auth/me/", {
    headers: { Authorization: "Bearer " + access }, data: { preferences: { language } },
  });
  expect(preference.status()).toBe(200);
  // Clinical changes belong to the selected visit. The chart is a snapshot of completed work.
  await page.goto(`/app/clients/${fixture.client_id}?v=${fixture.appointment_id}`);
  const screen = page.getByTestId("client-reference-page");
  await expect(screen).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", language);
  await page.screenshot({ path: info.outputPath(`client-overview-${language}.png`), fullPage: true });
  await screen.locator("#client-page-tab-medical").click();
  await expect(screen.locator("#client-page-tab-medical")).toHaveAttribute("aria-current", "page");
  await expect(screen.getByTestId("clinical-workspace")).toHaveCount(0);
  await screen.locator(".patient-acts .primary").click();
  await expect(page).toHaveURL(new RegExp(`/app/appointments/${fixture.appointment_id}\\b`));
  const visit = page.getByTestId("appointment-reference-page");
  const workspace = visit.getByTestId("clinical-workspace");
  const complaint = workspace.getByRole("textbox", { name: t["medical.clinical.complaints"], exact: true });
  const text = `Independent page draft ${fixture.client_id}`;
  await complaint.fill(text);
  const back = visit.locator(".crumb button").first();
  await back.click();
  const guard = page.getByTestId("clinical-unsaved");
  await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: t["medical.clinical.continueEditing"], exact: true }).click();
  await expect(complaint).toHaveValue(text);
  await visit.locator(".visit-acts").getByRole("button", { name: t["common.save"], exact: true }).click();
  await expect(visit.getByRole("status").filter({ hasText: t["common.saved"] })).toBeVisible();
  await page.reload();
  await expect(complaint).toHaveValue(text);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`client-clinical-${language}.png`), fullPage: true });
  await back.click();
  await expect(screen.locator("#client-page-tab-medical")).toHaveAttribute("aria-current", "page");
  expect(new URL(page.url()).searchParams.get("v")).toBe(String(fixture.appointment_id));
  await expect(workspace).toHaveCount(0);
});

test("client edit recovery, list return and denied medical context", async ({ page }, info) => {
  const output = execFileSync(process.env.E2E_PYTHON!, ["e2e/entity-pages-fixture.py"], { env: process.env, windowsHide: true, encoding: "utf8" });
  const fixture = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(fixture.owner_email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  await page.goto("/app/clients?page=2&page_size=20");
  await page.getByRole("row").filter({ hasText: "Анна Тестова" }).click();
  await expect(page).toHaveURL(new RegExp(`/app/patients/${fixture.client_id}`));
  const screen = page.getByTestId("client-reference-page");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await screen.getByRole("button", { name: ru["dental.page.editContact"], exact: true }).click();
  const form = page.getByRole("dialog");
  const notes = form.locator('textarea[name="notes"]');
  await notes.fill(`Сохранённая заметка ${fixture.client_id}`);
  let fail = true;
  await page.route(`**/api/clients/${fixture.client_id}/`, route => {
    if (route.request().method() === "PATCH" && fail) { fail = false; return route.fulfill({ status: 503, json: { detail: "Synthetic temporary failure" } }); }
    return route.continue();
  });
  await form.getByTestId("client-action-submit").click();
  await expect(notes).toHaveValue(`Сохранённая заметка ${fixture.client_id}`);
  await form.getByTestId("client-action-submit").click();
  await expect(form).toHaveCount(0);
  await expect(screen.getByText(`Сохранённая заметка ${fixture.client_id}`, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("client-owner-desktop.png"), fullPage: true });
  await screen.locator("#client-page-tab-medical").click();
  await expect(screen.getByTestId("clinical-workspace")).toHaveCount(0);
  await screen.locator("#client-page-tab-overview").click();
  await screen.locator(".crumb").getByRole("button", { name: ru["dental.page.toPeople"] }).click();
  await expect(page).toHaveURL(/\/app\/patients\?/);
  expect(new URL(page.url()).searchParams.get("page")).toBe("2");
  await expect(page.getByRole("row").filter({ hasText: "Анна Тестова" })).toBeVisible();
});

test("client standalone desktop and mobile", async ({ page }, info) => {
  const output = execFileSync(process.env.E2E_PYTHON!, ["e2e/entity-pages-finalized.py", "--reference"], { env: process.env, windowsHide: true, encoding: "utf8" });
  const fixture = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  const id = fixture.appointment_id;
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(fixture.email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  await page.goto(`/app/clients/${fixture.client_id}`);
  const screen = page.getByTestId("client-reference-page");
  await expect(screen).toBeVisible();
  await expect(screen.getByText("Реакция на пенициллин", { exact: true })).toBeVisible();
  await expect(screen.getByText("Кариес зуба 16", { exact: false })).toBeVisible();
  await expect(screen.locator(".overview-chart .tooth")).toHaveCount(32);
  await expect(screen.locator('.overview-chart [aria-label^="Зуб 16,"]')).toHaveAttribute("aria-label", /кариес/i);
  for (const width of [1536, 390]) {
    await page.setViewportSize({ width, height: 1024 });
    await expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`client-${width}.png`), fullPage: true });
  }
  await screen.locator("#client-page-tab-visits").click();
  await expect(screen.locator(`[data-visit-id="${id}"]`).first()).toBeVisible();
  await screen.locator("#client-page-tab-overview").click();
  await expect(screen.getByRole("heading", { name: ru["dental.page.contacts"], exact: true })).toBeVisible();
  await expect(screen.getByText("Реакция на пенициллин", { exact: true })).toBeVisible();
  const revoked = page.waitForResponse(response => response.url().includes("/encounters/overview/") && response.status() === 403);
  await page.route("**/api/medical/encounters/overview/**", route => route.fulfill({ status: 403, json: { detail: "Synthetic revoked access" } }));
  await screen.locator("#client-page-tab-visits").click();
  await screen.locator("#client-page-tab-overview").click();
  await revoked;
  await expect(screen.locator(".overview-chart")).toHaveCount(0);
  await expect(screen.getByText("Кариес зуба 16", { exact: false })).toHaveCount(0);
  await expect(screen.getByText("Реакция на пенициллин", { exact: true })).toHaveCount(0);
});
