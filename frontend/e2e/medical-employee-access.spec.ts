import { expect, test, type Browser, type Page, type BrowserContext } from "@playwright/test";
import { readFileSync } from "node:fs";
import { ru } from "../src/lib/i18n/ru";
import { dirname, join } from "node:path";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();
const base = process.env.E2E_BASE_URL!;
const api = process.env.E2E_API_BASE_URL!;
const directory = dirname(process.env.DATABASE_URL!.slice("sqlite:///".length));
const staff = ["administrator", "doctor", "assistant", "accountant"] as const;
type Position = typeof staff[number] | "director";
type Visit = { client: number; appointment: number };
const f: {
  business: number; central: number; north: number; members: Record<Position, number>;
  own: Visit; directorVisit: Visit; northVisit: Visit; invitation: number;
} = JSON.parse(readFileSync(join(directory, "employee-access.json"), "utf8"));
const team = "/app/settings#team-access";
const table = (page: Page) => page.getByTestId("employee-access-table");
const cell = (page: Page, id: number | string, key: string) =>
  page.locator('input[data-employee="' + id + '"][data-permission="' + key + '"]');
const start = (page: Page) => page.getByRole("button", { name: "Начать приём", exact: true });
const denied = (page: Page) => page.getByText("У вас нет доступа к этому разделу", { exact: true }).first();
const visitPath = (visit: Visit) => "/app/appointments/" + visit.appointment;
const scope = (visit: Visit) => ({ business_id: f.business, appointment_id: visit.appointment });
const contextUrl = "/api/medical/encounters/appointment-context/";
const reportUrl = "/api/cash-shifts/accounting-report/";
const errors: string[] = [];
const sessions: BrowserContext[] = [];

async function isolated(browser: Browser, width = 1440) {
  const context = await browser.newContext({ baseURL: base, locale: "ru-RU", timezoneId: "Asia/Almaty",
    viewport: { width, height: width === 390 ? 844 : 950 }, hasTouch: width === 390, serviceWorkers: "block" });
  sessions.push(context);
  await context.addInitScript(origin => {
    if (location.origin === origin && window === window.top) localStorage.setItem("ai_smb_language", "ru");
  }, base);
  await context.route("**/*", route => {
    const host = new URL(route.request().url()).hostname;
    return !host || host === "127.0.0.1" || host === "localhost" ? route.continue() : route.abort();
  });
  context.on("response", response => {
    if (response.status() >= 500) errors.push(String(response.status()) + " " + new URL(response.url()).pathname);
  });
  context.on("page", page => page.on("pageerror", error => {
    errors.push(error.name + " " + error.message.replace(/[\w.-]{28,}/g, "…").slice(0, 150));
  }));
  return context;
}

test.afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
  expect(errors.splice(0)).toEqual([]);
});

async function login(browser: Browser, role: Position, width = 1440) {
  const context = await isolated(browser, width);
  const page = await context.newPage();
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(role + "@dental.example");
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  const token = page.waitForResponse(r => r.url().endsWith("/api/auth/token/") && r.request().method() === "POST");
  const current = page.waitForResponse(r => r.url().endsWith("/api/auth/me/") && r.ok());
  await page.locator('form button[type="submit"]').click();
  const me = await (await current).json();
  const member = me.memberships.find((m: { business: number; is_active: boolean }) => m.business === f.business && m.is_active);
  expect(member.role === "owner" ? "director" : member.staff_position).toBe(role);
  await page.waitForURL(/\/app\//);
  const headers = { Authorization: "Bearer " + (await (await token).json()).access };
  const get = (path: string, params?: Record<string, number | string>) => context.request.get(api + path, { params, headers });
  return { page, context, get };
}

async function openTable(page: Page) {
  await page.goto(team);
  await expect(table(page)).toBeVisible();
  await expect(cell(page, f.members.doctor, "medical_records.view")).toBeAttached();
}

async function change(page: Page, role: Position, permission: string | string[], next: boolean) {
  const id = f.members[role];
  const boxes = (Array.isArray(permission) ? permission : [permission]).map(key => cell(page, id, key));
  for (const box of boxes) await expect(box).toBeChecked({ checked: !next });
  const response = page.waitForResponse(r => r.url().endsWith("/api/team/members/" + id + "/individual-access/")
    && r.request().method() === "POST");
  for (const box of boxes) await box.setChecked(next);
  await table(page).locator("tfoot").getByRole("button", { name: /^Сохранить/ }).click();
  expect((await response).status()).toBe(200);
  await expect(table(page).locator("tfoot")).toHaveCount(0);
  await page.reload();
  for (const box of boxes) await expect(box).toBeChecked({ checked: next });
}

for (const width of [1440, 390]) {
  for (const role of ["director", ...staff] as const) {
    test(role + " " + width + " – clinic, branch, personal visit and staff boundaries", async ({ browser }, info) => {
      const { page, get } = await login(browser, role, width);
      if (width === 1440) {
        for (const visit of [f.own, f.directorVisit, f.northVisit]) {
          const result = await get(contextUrl, scope(visit));
          const allowed = role === "director" || (role === "doctor" && visit === f.own);
          expect(result.status()).toBe(allowed ? 200 : 403);
          if (allowed) {
            const reply = await result.json();
            expect(reply.appointment.id).toBe(visit.appointment);
            if (role === "director") {
              expect(reply.director).toBe(true);
              expect(reply.owner_read_only).toBe(visit !== f.directorVisit);
            }
          }
          if (role === "doctor") {
            const client = await get("/api/clients/" + visit.client + "/");
            expect(client.status()).toBe(visit === f.own ? 200 : 404);
          }
        }
        expect((await get(reportUrl, { business: f.business })).status()).toBe(
          role === "director" || role === "accountant" ? 200 : 403);
      }
      if (role === "director") {
        await openTable(page);
        await expect(page.locator("#direct-invite-trigger")).toBeVisible();
        await expect(page.locator("#employee-duty-trigger")).toBeVisible();
        await expect(table(page).locator('input[data-employee="' + f.members.director + '"]')).toHaveCount(0);
        await page.screenshot({ path: info.outputPath("employees.png"), animations: "disabled" });
        const names = { administrator: "Администраторы", doctor: "Врачи", assistant: "Ассистенты", accountant: "Бухгалтеры" };
        for (const position of staff) {
          await page.getByRole("button", { name: names[position], exact: true }).click();
          const key = position === "accountant" ? "cash_accounting_reports.view"
            : position === "administrator" ? "medical_documents.print_ready" : "medical_records.view";
          const box = cell(page, f.members[position], key);
          await expect(box).toBeVisible();
          await expect(box).toBeChecked();
          await expect(box).toBeEnabled();
          const excluded = position === "accountant" ? "medical_records.view" : "cash_accounting_reports.view";
          await expect(cell(page, f.members[position], excluded)).toBeDisabled();
          await page.locator("#employee-access-" + f.members[position]).click();
          const details = page.getByTestId("employee-individual-access");
          await expect(details).toBeVisible();
          const records = details.getByRole("checkbox", { name: "Лидия Орлова — Медкарты", exact: true });
          if (position === "accountant") {
            await expect(details.getByText(ru["medical.colleagues.grant"], { exact: true })).toHaveCount(0);
          } else {
            await expect(details.getByRole("checkbox", { name: "Лидия Орлова — Приёмы", exact: true })).toBeEnabled();
            if (position === "doctor") await expect(records).toBeEnabled();
            else await expect(records).toBeDisabled();
          }
          await page.keyboard.press("Escape");
          await expect(details).toHaveCount(0);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
        await page.screenshot({ path: info.outputPath("matrix.png"), animations: "disabled" });
      } else {
        await page.goto(team);
        await expect(role === "doctor" ? page.getByTestId("settings-workspace-ready") : denied(page)).toBeVisible();
        await expect(table(page)).toHaveCount(0);
        await expect(page.locator("#employee-duty-trigger, #direct-invite-trigger")).toHaveCount(0);
      }
      await page.goto(visitPath(f.own));
      if (role === "accountant" || role === "assistant") {
        await expect(denied(page)).toBeVisible();
        await expect(page.getByText(/Попросите директора проверить ваши права в разделе «Сотрудники»/)).toBeVisible();
        await expect(page.getByText("Сергей Миронов", { exact: true })).toHaveCount(0);
      } else {
        await expect(page.getByText("Сергей Миронов", { exact: true }).first()).toBeVisible();
        if (role === "doctor") await expect(start(page)).toBeVisible();
      }
      if (role !== "doctor") await expect(start(page)).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("visit.png") });
      if (role === "director") {
        await page.goto(visitPath(f.northVisit));
        await expect(page.getByText("Андрей Карпов", { exact: true }).first()).toBeVisible();
        await page.goto(visitPath(f.directorVisit));
        await expect(start(page)).toBeVisible();
      } else if (role === "doctor" || role === "administrator") {
        await page.goto(visitPath(f.northVisit));
        await expect(page.getByText(/Эта запись больше недоступна/).first()).toBeVisible();
        await expect(page.getByText("Андрей Карпов", { exact: true })).toHaveCount(0);
        await expect(start(page)).toHaveCount(0);
      }
      if (role === "administrator") {
        await page.goto("/app/patients/" + f.own.client + "/documents");
        await expect(page.getByText("Готовых документов для печати пока нет.", { exact: true })).toBeVisible();
        await expect(page.getByTestId("client-clinical-entry")).toHaveCount(0);
        await expect(page.locator(".entity-heading")).toContainText(ru["medical.pagePatientData"]);
        await expect(page.locator(".entity-heading")).not.toContainText(ru["medical.clinical.title"]);
        await page.screenshot({ path: info.outputPath("ready-print.png") });
        await page.goto("/app/patients/" + f.own.client + "/medical-record");
        await expect(denied(page)).toBeVisible();
      }
      const shifts = "/app/finance/shifts";
      const accounting = page.getByTestId("cash-accounting-report");
      if (role === "director") {
        await page.goto(shifts);
        const workspace = page.getByTestId("cash-shifts");
        await workspace.getByRole("link", { name: ru["financeCashflow.movements"], exact: true }).click();
        await expect(accounting.getByRole("button", { name: /Скачать CSV/ })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
        await accounting.getByRole("link", { name: ru["cashShifts.title"], exact: true }).click();
        await expect(workspace).toBeVisible();
      } else {
        await page.goto(shifts + "?report=accounting");
        if (role === "accountant") {
          await expect(accounting.getByRole("button", { name: /Скачать CSV/ })).toBeVisible();
          await expect(accounting.getByRole("link", { name: ru["cashShifts.title"] })).toHaveCount(0);
          await expect(page.getByTestId("cash-shifts")).toHaveCount(0);
        } else {
          await expect(denied(page)).toBeVisible();
          await expect(accounting).toHaveCount(0);
        }
      }
    });
  }
}

async function downloadNorthReport(employee: Awaited<ReturnType<typeof login>>, path: string) {
  const { page, get } = employee;
  const preview = await (await get(reportUrl, { business: f.business })).json();
  const branchIds = preview.shifts.map((row: { register: { branch: number } }) => row.register.branch);
  expect(branchIds).toEqual(expect.arrayContaining([f.central, f.north]));
  const shift = preview.shifts.find((row: { register: { branch: number } }) => row.register.branch === f.north);
  await page.goto(path);
  const screen = page.getByTestId("cash-accounting-report");
  await screen.getByRole("combobox", { name: /^Филиал/ }).click();
  await page.getByRole("option", { name: "Северный", exact: true }).click();
  await screen.getByRole("combobox", { name: /^Смена/ }).click();
  await expect(page.getByRole("option", { name: /Касса Центральный/ })).toHaveCount(0);
  await page.getByRole("option", { name: /Касса Северный/ }).click();
  const filtered = page.waitForResponse(r => r.url().includes(reportUrl)
    && new URL(r.url()).searchParams.get("shift_id") === String(shift.id));
  await screen.getByRole("button", { name: "Показать движения", exact: true }).click();
  const report = await (await filtered).json();
  expect(report.shifts.map((row: { id: number }) => row.id)).toEqual([shift.id]);
  expect(report.filters).toMatchObject({ branch_id: f.north, shift_id: shift.id });
  const download = page.waitForEvent("download");
  await screen.getByRole("button", { name: /Скачать CSV/ }).click();
  const csv = await download;
  expect(csv.suggestedFilename()).toBe("cash-accounting.csv");
  expect(await csv.failure()).toBeNull();
  await csv.delete();
  return () => get(reportUrl, { business: f.business, ...report.filters, revision: report.revision, export_format: "csv" });
}

for (const role of ["doctor", "accountant", "administrator"] as const) {
  test("existing session follows revoke and restore for " + role, async ({ browser }) => {
    const employee = await login(browser, role);
    const permission = role === "doctor" ? "medical_records.view" :
      role === "accountant" ? "cash_accounting_reports.view" : "medical_documents.print_ready";
    const request = () => role === "doctor" ? employee.get(contextUrl, scope(f.own))
      : role === "accountant" ? employee.get(reportUrl, { business: f.business })
      : employee.get("/api/medical/documents/ready-prints/", {
        business_id: f.business, client_id: f.own.client, branch_id: f.central,
      });
    const path = role === "doctor" ? visitPath(f.own) : role === "accountant" ? "/app/finance/shifts"
      : "/app/patients/" + f.own.client + "/documents";
    expect((await request()).status()).toBe(200);
    const exportReport = role === "accountant" ? await downloadNorthReport(employee, path) : null;
    await employee.page.close();
    const director = await login(browser, "director");
    await openTable(director.page);
    await change(director.page, role, permission, false);
    try {
      expect((await request()).status()).toBe(403);
      if (exportReport) expect((await exportReport()).status()).toBe(403);
      await director.page.close();
      const restricted = await employee.context.newPage();
      await restricted.goto(path);
      if (role === "doctor") {
        await expect(restricted.getByText("Сергей Миронов", { exact: true }).first()).toBeVisible();
        await expect(start(restricted)).toHaveCount(0);
        await restricted.goto("/app/documents");
        await expect(restricted.locator("[data-dental-documents] h1")).toHaveText(ru["medical.documents.clinicSection"]);
        await restricted.goto("/app/documents/records");
        await expect(denied(restricted)).toBeVisible();
      } else {
        await expect(denied(restricted)).toBeVisible();
        await expect(restricted.getByRole("button", { name: /Скачать|Выгрузить|Экспортировать/ })).toHaveCount(0);
        await expect(restricted.getByTestId("ready-prints")).toHaveCount(0);
      }
      await restricted.close();
    } finally {
      const owner = await director.context.newPage();
      await openTable(owner);
      await change(owner, role, permission, true);
      await owner.close();
    }
    expect((await request()).status()).toBe(200);
    const restored = await employee.context.newPage();
    await restored.goto(path);
    if (role === "doctor") await expect(start(restored)).toBeVisible();
    if (role === "accountant") await expect(restored.getByText("Центральный", { exact: true }).first()).toBeAttached();
    if (role === "administrator") await expect(restored.getByText("Готовых документов для печати пока нет.")).toBeVisible();
  });
}

test("administrative data and print remain independent from the calendar", async ({ browser }, info) => {
  const editor = await login(browser, "director");
  await openTable(editor.page);
  await change(editor.page, "administrator", "appointments.view", false);
  try {
    const { page, context } = await login(browser, "administrator");
    const path = "/app/patients/" + f.own.client;
    const details = page.waitForResponse(r => r.url().includes("/api/medical/patients/by-client/" + f.own.client + "/")
      && r.request().method() === "GET");
    await page.goto(path + "/patient-data");
    expect((await details).status()).toBe(200);
    const panel = page.getByTestId("patient-administration");
    await expect(panel.getByRole("button", { name: ru["medical.correct"], exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("patient-data-without-calendar.png"), animations: "disabled" });
    await page.goto(path + "/documents");
    await expect(page.getByText(ru["medical.documents.noReady"], { exact: true })).toBeVisible();
    await page.goto(path + "/medical-record");
    await expect(denied(page)).toBeVisible();
    await page.goto(visitPath(f.own));
    await expect(denied(page)).toBeVisible();
    await context.close();
  } finally {
    await change(editor.page, "administrator", "appointments.view", true);
    await editor.context.close();
  }
});

test("a shift selects eligible administrators without adding any permissions", async ({ browser }, info) => {
  const { page } = await login(browser, "director");
  await openTable(page);
  const trigger = page.locator("#employee-duty-trigger");
  await trigger.click();
  const form = page.getByTestId("reception-duty");
  const select = (label: string) => form.getByRole("combobox", { name: new RegExp("^" + label) });
  const option = (name: string) => page.getByRole("option", { name, exact: true });
  await select("Филиал").click();
  await option("Центральный").click();
  await select("Старший смены").click();
  for (const name of ["Даниил Сафин", "Мира Тен", "Роман Волков"]) await expect(option(name)).toHaveCount(0);
  await option("Алина Лебедева").click();
  await form.getByLabel("Начало дежурства", { exact: true }).fill("13.12.2026 08:00");
  await form.getByLabel("Конец дежурства", { exact: true }).fill("13.12.2026 20:00");
  await form.locator("textarea").fill("Дневная смена");
  await page.setViewportSize({ width: 390, height: 844 });
  const save = form.getByRole("button", { name: "Сохранить дежурство", exact: true });
  await expect(save).toBeEnabled();
  await save.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("duty.png") });
  const saved = page.waitForResponse(r => r.url().endsWith("/api/medical/reception-duty/") && r.request().method() === "POST");
  await save.click();
  expect((await saved).status()).toBe(200);
  await expect(form).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await select("Филиал").click();
  await option("Центральный").click();
  await expect(form.getByLabel("Конец дежурства", { exact: true })).toHaveValue("13.12.2026 20:00");
  await expect(select("Старший смены")).toContainText("Алина Лебедева");
});

test("manual invitation keeps only the selected permissions and branch", async ({ browser }, info) => {
  const { page, context } = await login(browser, "director");
  await openTable(page);
  await page.locator("#direct-invite-trigger").click();
  const form = page.locator("#employee-invitation-column-form");
  await form.getByTestId("invitation-column-name").fill("Ольга Терехова");
  await form.locator("input[type=email]").fill("olga@dental.example");
  for (const [index, name] of ["Врач", "Ссылка вручную"].entries()) {
    await form.getByRole("combobox").nth(index).click();
    await page.getByRole("option", { name, exact: true }).click();
  }
  await form.getByText("Центральный", { exact: true }).click();
  await expect(cell(page, "invitation", "medical_records.view")).toBeChecked();
  await expect(cell(page, "invitation", "medical_records.update")).toBeChecked();
  await expect(cell(page, "invitation", "appointments.update")).toBeChecked();
  await expect(page.getByText(ru["settings.table.completionHint"], { exact: true })).toBeVisible();
  const colleagues = form.locator("summary").filter({ hasText: ru["medical.colleagues.grant"] });
  await colleagues.click();
  const charts = form.getByRole("checkbox", { name: "Даниил Сафин — Медкарты", exact: true });
  await charts.check();
  await cell(page, "invitation", "medical_records.view").uncheck();
  await expect(charts).toBeDisabled();
  await expect(charts).not.toBeChecked();
  await cell(page, "invitation", "medical_records.view").check();
  await expect(charts).toBeEnabled();
  await expect(charts).not.toBeChecked();
  await colleagues.click();
  await cell(page, "invitation", "medical_records.update").uncheck();
  await expect(cell(page, "invitation", "cash_accounting_reports.view")).toBeDisabled();
  await form.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("invite.png") });
  const creation = page.waitForResponse(r => r.url().endsWith("/api/team/invitations/") && r.request().method() === "POST");
  await page.locator('button[type="submit"][form="employee-invitation-column-form"]').click();
  const res = await creation;
  expect(res.status()).toBe(201);
  const value = await res.json();
  expect(value.delivery_channel).toBe("manual");
  expect(value.branch_access.all_branches).toBe(false);
  expect(value.branch_access.branch_ids).toEqual([f.central]);
  const invitation = new URL(value.invite_path, base);
  expect(invitation.origin).toBe(base);
  await context.close();
  const signup = await isolated(browser);
  const accept = await signup.newPage();
  await accept.goto(invitation.href);
  await accept.locator('input[name="full_name"]').fill("Ольга Терехова");
  for (const name of ["password", "password_confirm"]) {
    await accept.locator("input[name=" + name + "]").fill(process.env.E2E_PASSWORD!);
  }
  const response = accept.waitForResponse(r => r.url().endsWith("/api/team/invitations/accept/") && r.request().method() === "POST");
  const current = accept.waitForResponse(r => r.url().endsWith("/api/auth/me/") && r.ok());
  await accept.locator("form button[type=submit]").click();
  expect((await response).ok()).toBe(true);
  const me = await (await current).json();
  const employee = me.memberships.find((m: { business: number; is_active: boolean }) => m.business === f.business && m.is_active);
  expect(employee.staff_position).toBe("doctor");
  const grants = me.effective_permissions[f.business].map((g: { resource: string; action: string }) => g.resource + "." + g.action);
  expect(grants).toContain("medical_records.view");
  expect(grants).toContain("appointments.update");
  expect(grants).not.toContain("medical_records.update");
  expect(grants).not.toContain("cash_accounting_reports.view");
  await accept.waitForURL(/\/app\//);
});

test("clinician authorship and personal assistant invitation", async ({ browser }, info) => {
  test.setTimeout(240_000);
  for (const [role, visit] of [["doctor", f.own], ["director", f.directorVisit]] as const) {
    const { page, context, get } = await login(browser, role);
    await page.goto(visitPath(visit));
    await expect(start(page)).toBeVisible();
    const opened = page.waitForResponse(r => r.url().endsWith("/api/medical/encounters/") && r.request().method() === "POST");
    await start(page).click();
    expect((await opened).ok()).toBe(true);
    const current = await (await get(contextUrl, scope(visit))).json();
    expect(current.appointment.id).toBe(visit.appointment);
    expect(current.encounter.id).toBeTruthy();
    expect(current.owner_read_only).toBeFalsy();
    await page.reload();
    await expect(page.getByTestId("clinical-appointment-entry")).toBeVisible();
    await expect(start(page)).toHaveCount(0);
    const finish = page.getByRole("button", { name: ru["medical.completion.title"], exact: true });
    expect(current.actions).toMatchObject({ save_draft: true, complete: role === "director" });
    await expect(page.getByRole("button", { name: "Создать документ", exact: true })).toBeVisible();
    if (role === "director") await expect(finish).toBeVisible();
    else await expect(finish).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(role + "-exam.png") });
    if (role === "doctor") {
      const editor = await login(browser, "director");
      await openTable(editor.page);
      await change(editor.page, "doctor", "appointments.update", true);
      try {
        expect((await (await get(contextUrl, scope(visit))).json()).actions.complete).toBe(true);
        await page.reload();
        await expect(finish).toBeVisible();
        await finish.click();
        await expect(page.getByTestId("encounter-completion")).toBeVisible();
      } finally {
        await change(editor.page, "doctor", "appointments.update", false);
        await editor.context.close();
      }
      expect((await (await get(contextUrl, scope(visit))).json()).actions.complete).toBe(false);
      await page.reload();
      await expect(page.getByRole("button", { name: "Создать документ", exact: true })).toBeVisible();
      await expect(finish).toHaveCount(0);
    }
    if (role === "director") {
      const view = await (await get(contextUrl, scope(f.own))).json();
      expect(view.owner_read_only).toBe(true);
      expect(view.actions.complete).toBe(false);
      expect(view.encounter.id).toBeTruthy();
      await page.goto(visitPath(f.own));
      await expect(page.getByText("Сергей Миронов", { exact: true }).first()).toBeVisible();
      await expect(start(page)).toHaveCount(0);
    }
    await context.close();
  }
  const { page, get } = await login(browser, "assistant");
  const workspace = () => get("/api/medical/appointment-assistants/" + f.invitation + "/workspace/", { business_id: f.business });
  expect((await workspace()).status()).toBe(403);
  await page.goto("/app/dashboard?workspace=assistant");
  const inbox = page.getByTestId("assistant-inbox");
  const button = inbox.getByRole("button", { name: "Принять приглашение", exact: true });
  await expect(button).toBeVisible();
  await expect(inbox).not.toContainText("Сергей Миронов");
  await button.click();
  await inbox.getByRole("button", { name: "Открыть приём", exact: true }).click();
  await expect(page.getByTestId("assistant-drafts")).toContainText("Сергей Миронов");
  const active = await workspace();
  expect(active.status()).toBe(200);
  expect(await active.json()).toMatchObject({ appointment_id: f.own.appointment, actions: { create: true, update: true } });
  await expect(page.getByRole("button", { name: /Завершить приём|Подписать|Выдать документ/ })).toHaveCount(0);
  expect((await get(contextUrl, scope(f.directorVisit))).status()).toBe(403);
  await page.screenshot({ path: info.outputPath("assistant-exam.png") });
});

test("the doctor retains an exam when the director removes document creation and then document visibility", async ({ browser }, info) => {
  test.setTimeout(240_000);
  const { page, get } = await login(browser, "doctor");
  const path = visitPath(f.own);
  const patient = "/app/patients/" + f.own.client;
  const visit = async () => (await get(contextUrl, scope(f.own))).json();
  await page.goto(path);
  if (!(await visit()).encounter) {
    await start(page).click();
  }
  const create = page.getByRole("button", { name: ru["medical.documents.create"], exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const documents = tab(ru["medical.documents.title"]);
  const complaint = page.getByRole("textbox", { name: ru["medical.clinical.complaints"], exact: true });
  await expect(create).toBeVisible();
  const initial = await visit();
  const access = () => get("/api/medical/documents/workspace-access/", { ...scope(f.own),
    patient_id: initial.patient.id, encounter_id: initial.encounter.id });
  expect((await (await access()).json()).actions.create).toBe(true);
  const editor = await login(browser, "director");
  await openTable(editor.page);
  await change(editor.page, "doctor", "medical_documents.create", false);
  try {
    expect((await (await access()).json()).actions).toMatchObject({ view: true, create: false });
    await page.reload();
    await expect(complaint).toBeEditable();
    await expect(documents).toBeVisible();
    await expect(create).toHaveCount(0);
    await page.goto(path + "?tab=document-new");
    await expect(denied(page)).toBeVisible();
    await page.goto(path + "?tab=documents");
    await expect(documents).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("medical-documents")).toContainText(ru["medical.documents.empty"]);
    await expect(create).toHaveCount(0);
    const views = ["medical_documents.view", "medical_files.view", "medical_prescriptions.view"];
    await change(editor.page, "doctor", views, false);
    try {
      expect((await access()).status()).toBe(403);
      expect(await visit()).toMatchObject({ actions: { save_draft: true }, sections: { orders: false, files: false } });
      await page.goto(path);
      await expect(complaint).toBeEditable();
      const note = "Чувствительность к холодному";
      await complaint.fill(note);
      const save = page.getByTestId("appointment-reference-page").locator(".appointment-save-slot")
        .getByRole("button", { name: ru["common.save"], exact: true });
      const saved = page.waitForResponse(r => r.url().endsWith("/api/medical/encounters/" + initial.encounter.id + "/draft/")
        && r.request().method() === "POST");
      await save.click();
      expect((await saved).ok()).toBe(true);
      await expect(save).toBeDisabled();
      await page.reload();
      await expect(complaint).toHaveValue(note);
      await expect(complaint).toBeEditable();
      for (const deniedTab of [documents, tab(ru["medical.files.title"]), tab(ru["medical.orders.title"])]) {
        await expect(deniedTab).toHaveCount(0);
      }
      await expect(create).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("exam-without-documents.png"), animations: "disabled" });
      const charts = ru["medical.colleagues.medical_records"];
      const link = page.getByTestId("desktop-sidebar").locator('a[href="/app/documents"]');
      await expect(link).toHaveAttribute("title", charts);
      await link.click();
      await expect(page.locator("[data-dental-documents] h1")).toHaveText(charts);
      await expect(page.getByRole("searchbox", { name: ru["medical.registry.search"] })).toBeVisible();
      for (const url of [path + "?tab=documents", patient + "/documents", patient + "/documents?section=files",
        "/app/documents/patients", "/app/documents/registry", "/app/documents/form-057"]) {
        await page.goto(url);
        await expect(denied(page)).toBeVisible();
      }
    } finally {
      await change(editor.page, "doctor", views, true);
    }
  } finally {
    await change(editor.page, "doctor", "medical_documents.create", true);
    await editor.context.close();
  }
  expect((await (await access()).json()).actions.create).toBe(true);
  await page.goto(path);
  await expect(create).toBeVisible();
  await expect(documents).toBeVisible();
});

test("the director can create a clinic template while the ordinary doctor has only personal drafts", async ({ browser }, info) => {
  const title = "Рекомендации после консультации";
  for (const role of ["director", "doctor"] as const) {
    const { page, context } = await login(browser, role);
    await page.goto("/app/settings?templates=library#medical-templates");
    const workspace = page.getByTestId("medical-template-workspace");
    await expect(workspace).toBeVisible();
    const entry = workspace.getByRole("listitem").filter({ has: page.getByText(ru["medical.catalog.name.aftercare"], { exact: true }) });
    await entry.getByRole("button", { name: ru["medical.catalog.preview"], exact: true }).click();
    const preview = page.getByRole("dialog");
    await expect(preview.getByRole("button", { name: ru["medical.catalog.createPersonal"], exact: true })).toBeVisible();
    const common = preview.getByRole("button", { name: ru["medical.catalog.createCommon"], exact: true });
    if (role === "director") {
      await common.click();
      await preview.getByLabel(ru["medical.templates.title"], { exact: true }).fill(title);
      const saved = page.waitForResponse(response =>
        response.request().method() === "POST" && response.url().endsWith("/api/medical/document-templates/common/"));
      await preview.getByRole("button", { name: ru["common.save"], exact: true }).click();
      expect((await saved).status()).toBe(201);
      await expect(preview).toHaveCount(0);
      await expect(page).toHaveURL(/templates=common#medical-templates/);
      await page.reload();
      const draft = workspace.getByRole("listitem").filter({ hasText: title });
      await expect(draft).toContainText(ru["medical.templates.state.draft"]);
      await page.screenshot({ path: info.outputPath("clinic-template.png") });
    } else {
      await expect(common).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.goto("/app/settings?templates=common#medical-templates");
      await expect(workspace).toBeVisible();
      await expect(workspace).not.toContainText(title);
      await expect(workspace.getByRole("button", { name: ru["medical.templates.commonCreate"], exact: true })).toHaveCount(0);
    }
    await context.close();
  }
});
