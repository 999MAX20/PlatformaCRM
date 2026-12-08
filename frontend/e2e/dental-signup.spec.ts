import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";
import { authPost } from "./support/auth-request";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();
for (const language of ["ru", "kk", "en"] as const) {
  test(`signup duplicate email ${language}: clear error and retained input`, async ({ page }, info) => {
    const t = { ru, kk, en }[language];
    await page.setViewportSize({ width: language === "ru" ? 1440 : 390, height: 900 });
    await page.addInitScript(lang => localStorage.setItem("ai_smb_language", lang), language);
    const submitted: string[] = [];
    await page.route("**/api/auth/signup/owner/", route => {
      submitted.push(route.request().postDataJSON().email);
      return route.fulfill(submitted.length === 1 ? { status: 400, json: {
        code: "validation_error", errors: { email: ["User with this email already exists."] },
      } } : { status: 503, json: { detail: "Synthetic retry failure" } });
    });
    await page.goto("/signup");
    for (const [name, value] of Object.entries({ full_name: "Synthetic owner", email: "existing@example.com",
      business_name: "Synthetic clinic", password: "SyntheticDental82!", password_confirm: "SyntheticDental82!" })) {
      await page.locator(`input[name="${name}"]`).fill(value);
    }
    await page.locator('form button[type="submit"]').click();
    const email = page.locator('input[name="email"]');
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toBeFocused();
    await expect(page.getByRole("alert").filter({ hasText: t["signup.emailAlreadyRegistered"] })).toHaveCount(2);
    await expect(page.locator('input[name="business_name"]')).toHaveValue("Synthetic clinic");
    await expect(page.locator('input[name="password"]')).toHaveValue("SyntheticDental82!");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("duplicate-email.png"), fullPage: true });
    await email.fill("corrected@example.com");
    await page.locator('form button[type="submit"]').click();
    await expect.poll(() => submitted).toEqual(["existing@example.com", "corrected@example.com"]);
    await expect(email).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText(t["signup.emailAlreadyRegistered"], { exact: true })).toHaveCount(0);
  });
}

test("signup compact business row desktop and mobile", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/signup");
  const name = page.locator('input[name="business_name"]');
  const niche = page.getByRole("combobox", { name: "Ниша Стоматология", exact: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await name.fill("Стоматологическая клиника с длинным названием");
    await niche.focus();
    await niche.press("Enter");
    await page.getByRole("option", { name: "Стоматология", exact: true }).click();
    await expect(niche).toBeFocused();
    await expect(name).toHaveValue("Стоматологическая клиника с длинным названием");
    const a = (await name.boundingBox())!;
    const b = (await niche.boundingBox())!;
    expect(a.height).toBe(44);
    expect(b.height).toBe(44);
    if (width === 1440) {
      expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
      expect(b.x).toBeGreaterThan(a.x + a.width);
      expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1);
    } else {
      expect(b.y).toBeGreaterThan(a.y + a.height);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`compact-signup-${width}.png`), fullPage: true });
  }
});

for (const [language, width] of [["ru", 1440], ["ru", 390], ["kk", 390], ["en", 1440]] as const) {
  test(`dental signup ${language} ${width}: real module survives login`, async ({ page }, info) => {
    const t = { ru, kk, en }[language];
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(lang => localStorage.setItem("ai_smb_language", lang), language);
    await page.goto("/signup");
    const selector = page.getByRole("combobox", { name: `${t["signup.businessType"]} ${t["businessType.dentistry"]}`, exact: true });
    await expect(selector).toContainText(t["businessType.dentistry"]);
    await selector.focus();
    await selector.press("Enter");
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(page.getByRole("option")).toHaveText(t["businessType.dentistry"]);
    await page.keyboard.press("Escape");
    await expect(selector).toBeFocused();
    expect((await selector.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('form').analyze()).violations).toEqual([]);
    await page.screenshot({ path: info.outputPath("signup-selector.png"), fullPage: true });
    const email = `dental-${randomUUID()}@example.com`;
    const password = "SyntheticDental82!";
    for (const [name, value] of Object.entries({ full_name: "Synthetic owner", email,
      business_name: `Synthetic clinic ${randomUUID()}`, password, password_confirm: password })) {
      await page.locator(`input[name="${name}"]`).fill(value);
    }
    let attempts = 0;
    await page.route("**/api/auth/signup/owner/", async route => {
      expect(route.request().postDataJSON().business_type).toBe("dentistry");
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { detail: "Synthetic temporary failure" } });
      return route.continue();
    });
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.locator('input[name="email"]')).toHaveValue(email);
    await expect(selector).toContainText(t["businessType.dentistry"]);
    const created = page.waitForResponse(r => r.url().endsWith("/api/auth/signup/owner/") && r.status() === 201);
    await page.locator('form button[type="submit"]').click();
    const result = await (await created).json();
    await expect(page).toHaveURL(/\/app/);
    const businessId = String(result.business.id);
    expect(result.user.capabilities[businessId].modules.medical_records).toBe(true);
    await page.context().clearCookies();
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.goto("/login");
    await page.locator('input[name="email"]').fill(email);
    await page.locator('input[name="password"]').fill(password);
    const login = page.waitForResponse(r => r.url().endsWith("/api/auth/token/") && r.status() === 200);
    await page.locator('form button[type="submit"]').click();
    const headers = { Authorization: `Bearer ${(await (await login).json()).access}` };
    await expect(page).toHaveURL(/\/app/);
    const me = await page.request.get(`${process.env.E2E_API_BASE_URL}/api/auth/me/`, { headers });
    expect((await me.json()).capabilities[businessId].modules.medical_records).toBe(true);
    await page.goto("/app/settings#business-profile");
    await expect(page.getByTestId("settings-workspace-ready")).toBeVisible();
    await expect(page.locator("#business-profile")).toBeVisible();
    const employees = t["settings.redesign.employees"];
    if (width === 1440) {
      await page.getByRole("link", { name: employees, exact: true }).click();
    } else {
      await page.getByRole("combobox", { name: new RegExp(t["settings.navigationTitle"]) }).click();
      await page.getByRole("option", { name: employees, exact: true }).click();
    }
    await expect(page).toHaveURL(/#team-access$/);
    const content = page.getByTestId("settings-section-content");
    const emptyMatrix = content.getByRole("table");
    const ownerColumn = emptyMatrix.getByRole("columnheader", { name: "Synthetic owner", exact: true });
    await expect(ownerColumn).toBeVisible();
    expect((await ownerColumn.boundingBox())!.width).toBeCloseTo(224, 0);
    const region = emptyMatrix.locator("..");
    const regionBox = (await region.boundingBox())!;
    const settingsBox = (await content.locator("#team-access").boundingBox())!;
    const headerBox = (await content.locator("#team-access > header").boundingBox())!;
    expect(regionBox.width).toBeCloseTo(settingsBox.width - 2, 0);
    expect(regionBox.y).toBeCloseTo(headerBox.y + headerBox.height, 0);
    expect(regionBox.y + regionBox.height).toBeCloseTo(settingsBox.y + settingsBox.height - 1, 0);
    await expect(content.getByRole("searchbox")).toHaveCount(0);
    const historyButton = content.getByRole("button", { name: t["settings.redesign.invitations"], exact: true });
    await historyButton.click();
    const history = page.getByRole("dialog", { name: t["settings.redesign.invitations"], exact: true });
    await expect(history.getByText(t["settings.noInvites"], { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(history).toHaveCount(0);
    await content.getByRole("button", { name: t["settings.redesign.invite"], exact: true }).click();
    const dialog = page.getByRole("dialog", { name: t["settings.redesign.invite"], exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: t["common.cancel"], exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.goto("/app/settings?team=invite#roles");
    await expect(page).toHaveURL(/\?team=invite#team-access$/);
    await expect(dialog).toBeVisible();
  });
}

for (const width of [1440, 390]) {
  test(`dental employees matrix ${width}: individual permissions and modal invitation`, async ({ page, request }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
    const api = process.env.E2E_API_BASE_URL;
    const scenario = randomUUID();
    const email = `owner-${scenario}@example.test`;
    const password = "SyntheticDental82!";
    const account = await authPost(request, `${api}/api/auth/signup/owner/`, { data: {
      full_name: "Владелец QA", email, business_name: `Клиника QA ${scenario}`, business_type: "dentistry", password,
      accepted_documents: ["terms", "privacy", "personal-data", "company-data"],
    } });
    expect(account.status(), await account.text()).toBe(201);
    const { business, access } = await account.json();
    const headers = { Authorization: `Bearer ${access}` };

    const branch = await request.post(`${api}/api/branches/`, { headers, data: { business: business.id, name: "Филиал для приглашения", address: "Тестовая улица, 10" } });
    expect(branch.status(), await branch.text()).toBe(201);
    const branchId = (await branch.json()).id;

    for (const name of ["Менеджер Первый", "Менеджер Второй"]) {
      const seed = await request.post(`${api}/api/team/invitations/`, { headers, data: {
        business: business.id, email: `staff-${randomUUID()}@example.test`, full_name: name, role: "manager", delivery_channel: "manual",
        ...(name === "Менеджер Первый" && { branch_access: { all_branches: false, branch_ids: [branchId] } }),
      } });
      expect(seed.status(), await seed.text()).toBe(201);
      const joined = await page.context().browser()!.newContext();
      try {
        const accepted = await joined.request.post(`${api}/api/team/invitations/accept/`, { data: { token: (await seed.json()).token, password } });
        expect(accepted.status(), await accepted.text()).toBe(200);
      } finally { await joined.close(); }
    }
    await page.goto("/login");
    await page.locator('input[name="email"]').fill(email);
    await page.locator('input[name="password"]').fill(password);
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByTestId("header-account-link")).toBeVisible();
    await page.goto("/app/settings#roles");
    await expect(page).toHaveURL(/#team-access$/);
    const panel = page.locator("#team-access");
    const grid = panel.getByRole("table", { name: "Матрица прав сотрудников" });
    const heading = panel.getByRole("heading", { name: "Сотрудники", exact: true });
    const invite = panel.getByRole("button", { name: "Пригласить сотрудника", exact: true });
    await expect(heading.locator("..")).toContainText("Пригласить сотрудника");
    const [titleBox, inviteBox] = await Promise.all([heading.boundingBox(), invite.boundingBox()]);
    expect(Math.abs(titleBox!.y + titleBox!.height / 2 - inviteBox!.y - inviteBox!.height / 2)).toBeLessThan(3);
    await expect(panel.getByRole("heading", { name: "Матрица прав сотрудников" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Роли и доступ", exact: true })).toHaveCount(0);
    await expect(grid.getByRole("columnheader", { name: /Владелец QA/ })).toBeVisible();
    const firstColumn = grid.getByRole("columnheader", { name: /Менеджер Первый/ });
    const secondColumn = grid.getByRole("columnheader", { name: /Менеджер Второй/ });
    expect((await firstColumn.boundingBox())!.width).toBeCloseTo(224, 0);
    expect((await secondColumn.boundingBox())!.width).toBeCloseTo(224, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(firstColumn.getByText("Филиал для приглашения", { exact: true })).toHaveCount(0);
    const memberName = firstColumn.getByRole("button", { name: "Менеджер Первый", exact: true });
    await memberName.focus();
    await expect(page.getByRole("tooltip")).toContainText("Филиал для приглашения");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(memberName).toBeFocused();
    const appointments = grid.getByRole("rowheader", { name: "Календарь приёма", exact: true });
    await expect(appointments.locator("..").getByRole("cell").first()).toHaveText(/\d+ из \d+/);
    await expect(grid.getByRole("button", { name: "Календарь приёма", exact: true })).toHaveCount(0);
    for (const action of ["Переносить приёмы", "Возвращать оплату", "Редактировать внутренние заметки"]) {
      await expect(grid.getByRole("rowheader", { name: action, exact: true })).toBeVisible();
    }
    await expect(grid.getByText("Частично", { exact: true })).toHaveCount(0);
    const createRow = grid.getByRole("rowheader", { name: "Создавать приёмы", exact: true }).locator("..");
    await expect(createRow.getByText("Разрешено", { exact: true })).toHaveCount(3);
    await expect(createRow.getByText(/Свои записи|Записи своей команды|Весь бизнес/)).toHaveCount(3);
    const search = panel.getByRole("searchbox");
    await search.fill("второй");
    await expect(firstColumn).toHaveCount(0);
    await expect(secondColumn).toBeVisible();
    await search.clear();
    const roleFilter = panel.getByRole("combobox", { name: "Роль", exact: true });
    await roleFilter.click();
    await page.getByRole("option", { name: "Специалист", exact: true }).click();
    await expect(firstColumn).toHaveCount(0);
    await roleFilter.click();
    await page.getByRole("option", { name: "Все роли", exact: true }).click();
    const branchFilter = panel.getByRole("combobox", { name: "Филиал", exact: true });
    await branchFilter.click();
    await page.getByRole("option", { name: "Филиал для приглашения", exact: true }).click();
    await expect(firstColumn).toBeVisible();
    await branchFilter.click();
    await page.getByRole("option", { name: "Все филиалы", exact: true }).click();
    const editFirst = grid.getByRole("button", { name: "Редактировать права · Менеджер Первый", exact: true });
    const editSecond = grid.getByRole("button", { name: "Редактировать права · Менеджер Второй", exact: true });
    await expect(grid.getByRole("checkbox")).toHaveCount(0);
    await editFirst.click();
    const first = grid.getByRole("checkbox", { name: /Менеджер Первый.*Создавать приёмы/ });
    const second = grid.getByRole("checkbox", { name: /Менеджер Второй.*Создавать приёмы/ });
    await expect(first).toBeChecked();
    await expect(second).toHaveCount(0);
    await expect(editSecond).toBeDisabled();
    await first.uncheck();
    const saved = page.waitForResponse(r => r.url().includes("/individual-access/") && r.request().method() === "POST");
    await panel.getByRole("button", { name: "Сохранить права", exact: true }).click();
    expect((await saved).status()).toBe(200);
    await expect(panel.getByText("Сохранено", { exact: true })).toBeVisible();
    await page.reload();
    await expect(createRow.getByText("Закрыто", { exact: true })).toHaveCount(1);
    await expect(createRow.getByText("Разрешено", { exact: true })).toHaveCount(2);
    await editFirst.click();
    await expect(first).not.toBeChecked();
    await panel.getByRole("button", { name: "Отмена", exact: true }).click();
    await editSecond.click();
    await expect(second).toBeChecked();
    await panel.getByRole("button", { name: "Отмена", exact: true }).click();
    await grid.getByRole("button", { name: "Менеджер Первый", exact: true }).click();
    const member = page.getByRole("dialog", { name: "Менеджер Первый" });
    await expect(member.getByTestId("team-role-select")).toBeVisible();
    await expect(member.getByTestId("team-branch-access")).toBeVisible();
    await member.getByRole("button", { name: "Отмена", exact: true }).click();
    await page.screenshot({ path: info.outputPath(`employees-${width}.png`), fullPage: true });

    await invite.click();
    const draft = page.getByRole("dialog", { name: "Пригласить сотрудника", exact: true });
    await expect(draft).toBeVisible();
    const draftEmail = `inline-${scenario}@example.test`;
    const emailField = draft.getByRole("textbox", { name: "Email для входа" });
    await draft.getByRole("textbox", { name: /Имя/ }).fill("Новый сотрудник QA");
    await emailField.fill(draftEmail);
    await draft.getByRole("combobox", { name: /Роль в CRM/ }).click();
    await page.getByRole("option", { name: "Менеджер", exact: true }).click();
    await draft.getByRole("checkbox", { name: "Филиал для приглашения", exact: true }).check();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`modal-invitation-${width}.png`), fullPage: true });
    await expect(draft.getByRole("button", { name: "Отправить приглашение" })).toHaveCount(0);
    await draft.getByRole("button", { name: "Настроить доступы", exact: true }).click();
    await expect(draft).toHaveCount(0);
    await expect(panel.getByText("Проверьте и настройте права в колонке черновика.", { exact: true })).toHaveCount(0);
    const draftColumn = grid.getByRole("columnheader", { name: /Новый сотрудник QA.*Черновик приглашения/ });
    await expect(draftColumn).toBeVisible();
    const reschedule = grid.getByRole("checkbox", { name: /Новый сотрудник QA.*Переносить приёмы/ });
    await expect(reschedule).toBeChecked();
    await reschedule.uncheck();
    await page.screenshot({ path: info.outputPath(`invitation-access-${width}.png`), fullPage: true });

    let failed = false;
    await page.route("**/api/team/invitations/", route => {
      if (route.request().method() !== "POST" || failed) return route.continue();
      failed = true;
      return route.fulfill({ status: 503, json: { detail: "Synthetic retry failure" } });
    });
    const send = panel.getByRole("button", { name: "Отправить приглашение", exact: true });
    await send.click();
    await expect(panel.getByRole("alert").filter({ hasText: "Не удалось получить ответ" })).toBeVisible();
    await expect(reschedule).not.toBeChecked();
    const created = page.waitForResponse(r => r.url().endsWith("/api/team/invitations/") && r.request().method() === "POST", { timeout: 15000 });
    await send.click({ timeout: 8000 });
    const response = await created;
    expect(response.status(), await response.text()).toBe(201);
    const invitation = await response.json();
    expect(invitation.branch_access).toEqual({ all_branches: false, branch_ids: [branchId] });
    expect(response.request().postDataJSON().access_cells).toEqual(expect.arrayContaining([
      { resource: "appointments", action: "reschedule", scope: "none" },
    ]));
    await expect(grid.getByRole("columnheader", { name: /Новый сотрудник QA/ })).toHaveCount(0);
    const historyButton = panel.getByRole("button", { name: "Приглашения", exact: true });
    const history = page.getByRole("dialog", { name: "Приглашения", exact: true });
    const sentInvitation = history.getByText(draftEmail, { exact: true }).locator("../..");
    await historyButton.click();
    await expect(sentInvitation.getByText("Ожидает принятия", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`sent-invitations-${width}.png`), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(history).toHaveCount(0);
    await expect(historyButton).toBeFocused();
    await page.reload();
    await historyButton.click();
    await expect(sentInvitation.getByText("Ожидает принятия", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    const recipient = await page.context().browser()!.newContext();
    try {
      const accepted = await recipient.request.post(`${api}/api/team/invitations/accept/`, { data: { token: invitation.token, password } });
      expect(accepted.status(), await accepted.text()).toBe(200);
      const memberList = await request.get(`${api}/api/team/members/?business=${business.id}`, { headers });
      expect(memberList.status()).toBe(200);
      const recipientMember = (await memberList.json()).results.find((member: { user: { email: string } }) => member.user.email === draftEmail);
      expect(recipientMember?.branch_access).toEqual({ all_branches: false, branch_ids: [branchId] });
      const recipientLogin = await authPost(recipient.request, `${api}/api/auth/token/`, { data: { email: draftEmail, password } });
      expect(recipientLogin.ok()).toBeTruthy();
      const recipientHeaders = { Authorization: `Bearer ${(await recipientLogin.json()).access}` };
      const me = await recipient.request.get(`${api}/api/auth/me/`, { headers: recipientHeaders });
      const allowed = (await me.json()).effective_permissions[String(business.id)];
      expect(allowed).toEqual(expect.arrayContaining([expect.objectContaining({ resource: "appointments", action: "update" })]));
      expect(allowed).toEqual(expect.arrayContaining([
        expect.objectContaining({ resource: "appointments", action: "view" }),
        expect.objectContaining({ resource: "appointments", action: "create" }),
      ]));
      expect(allowed).not.toEqual(expect.arrayContaining([expect.objectContaining({ resource: "appointments", action: "reschedule" })]));
      const branchList = await recipient.request.get(`${api}/api/branches/?business=${business.id}`, { headers: recipientHeaders });
      expect(branchList.status()).toBe(200);
      const visible: { id: number; can_book: boolean }[] = await branchList.json();
      expect(visible.filter(item => item.can_book).map(item => item.id)).toEqual([branchId]);
    } finally { await recipient.close(); }
    await page.reload();
    await expect(grid.getByRole("button", { name: "Новый сотрудник QA", exact: true })).toBeVisible();
    await historyButton.click();
    await expect(sentInvitation.getByText("Принято", { exact: true })).toBeVisible();
  });
}

for (const width of [1440, 390]) {
  test(`google dental choice ${width}: only dentistry and retained input`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
    await page.route("**/api/auth/google/flow/**", route => route.fulfill({ json: {
      code: "google_signup_required", email: "synthetic-google@example.com", full_name: "Synthetic owner", expires_in: 600,
    } }));
    let submitted: Record<string, unknown> | undefined;
    await page.route("**/api/auth/google/signup/", route => {
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 503, json: { detail: "Synthetic temporary failure" } });
    });
    await page.goto("/google/complete");
    const selector = page.getByRole("combobox", { name: `${ru["signup.businessType"]} ${ru["businessType.dentistry"]}`, exact: true });
    await selector.click();
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.getByRole("option", { name: ru["businessType.dentistry"], exact: true }).click();
    await expect(selector).toBeFocused();
    await page.locator('input[name="phone"]').fill("+77000000000");
    await page.locator('input[name="business_name"]').fill("Synthetic Google clinic");
    for (const checkbox of await page.getByRole("checkbox").all()) await checkbox.check();
    await page.locator('form button[type="submit"]').click();
    await expect.poll(() => submitted?.business_type).toBe("dentistry");
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.locator('input[name="business_name"]')).toHaveValue("Synthetic Google clinic");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await selector.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("google-dental-choice.png"), fullPage: true });
  });
}
