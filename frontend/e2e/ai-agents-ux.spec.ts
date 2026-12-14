import { expect, test, type Page } from "@playwright/test";
import { crmSession } from "./support/agent-session";
import type { Bot, BotChannel, BusinessKnowledgeItem } from "../src/types";

const cleanupAgents: Array<() => Promise<void>> = [];
async function createAgent(page: Page, session: Awaited<ReturnType<typeof crmSession>>, data: Record<string, unknown>) {
  const bot = await session.create<Bot>("bots", data);
  cleanupAgents.push(async () => {
    const response = await page.request.delete(`${process.env.E2E_API_BASE_URL}/api/bots/${bot.id}/`, { headers: session.headers });
    expect(response.ok(), await response.text()).toBeTruthy();
  });
  return bot;
}

test.afterEach(async () => {
  for (const cleanup of cleanupAgents.splice(0)) await cleanup();
});

async function openSection(page: Page, label: string) {
  const navigation = page.getByRole("navigation", { name: "Разделы редактора агента" });
  const section = navigation.locator("#agent-section-links").getByRole("button", { name: label, exact: true });
  if (!await section.isVisible()) await navigation.locator(":scope > button").click();
  await section.click();
}

async function choose(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: new RegExp(`^${label} `) }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.beforeEach(() => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Requires disposable API fixtures");
  test.setTimeout(120_000);
});

test("overview preparation links and selected channel setup preserve editor navigation", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: `Overview ${info.project.name}`, status: "draft", settings_json: { use_management_data: false } });
  await session.action(`bots/${bot.id}/channels/ensure`, { channel: "website" });
  await page.goto(`/app/ai-agents/${bot.id}/overview`);
  const overview = page.getByTestId("agent-overview");
  const preparation = overview.getByRole("list", { name: "Готовность к запуску", exact: true });
  await expect(preparation.getByRole("link")).toHaveCount(3);
  await expect(preparation).not.toContainText(/\d\s*\/\s*3/);
  for (const [section, action] of [["profile", "Заполнить профиль"], ["knowledge", "Добавить знания"], ["channels", "Подключить канал"]]) {
    await preparation.getByRole("link", { name: new RegExp(action) }).click();
    await expect(page).toHaveURL(new RegExp(`/${bot.id}/${section}$`));
    await openSection(page, "Обзор");
  }
  const channel = overview.getByRole("article").filter({ has: page.getByRole("heading", { name: "Сайт", exact: true }) });
  await expect(channel.getByText("Требуется настройка", { exact: true })).toBeVisible();
  await channel.getByRole("link", { name: "Завершить подключение", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${bot.id}/channels\\?channel=website$`));
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /Сайт/ }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/${bot.id}/channels$`));
  await expect(page.locator(`[data-focus-return-id="ai-agent-channel-${bot.id}-website"]`)).toBeFocused();
  await page.reload();
  await expect(page.locator("#ai-agent-editor-panel-channels")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.goto(`/app/ai-agents/${bot.id}/channels?channel=invalid`);
  await expect(page.locator("#ai-agent-editor-panel-channels")).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test("overview confirms activation and can pause without changing settings", async ({ page }, info) => {
  const session = await crmSession(page);
  if (!(await session.list("branches")).length) {
    await session.create("branches", { name: "Основной филиал" });
  }
  const clinic = await session.create<{ id: number }>("branches", { name: "Восток", address: "" });
  const settings = { branch_ids: [clinic.id], use_management_data: false, business_notes: "Keep this note", auto_crm_pipeline: {
    mode: "customer_actions", enabled: true, auto_send_reply: true, create_appointment: false,
  } };
  const bot = await createAgent(page, session, { name: "Launch approval", status: "draft", settings_json: settings });
  await session.create("ai/agent-profiles", { bot: bot.id, name: bot.name, is_active: true, system_prompt: "Reply with saved facts" });
  await page.goto(`/app/ai-agents/${bot.id}/overview`);
  const overview = page.getByTestId("agent-overview");
  const activate = overview.getByRole("button", { name: "Активировать", exact: true });
  await expect(activate).toBeDisabled();
  await session.create("ai/knowledge-items", { bot: bot.id, title: "Public hours", content: "Open weekdays", is_active: true, customer_visible: true });
  const channel = await session.create<BotChannel>("bot-channels", { bot: bot.id, channel: "website" });
  const connected = await page.request.patch(`${process.env.E2E_API_BASE_URL}/api/bot-channels/${channel.id}/`, {
    headers: session.headers, data: { status: "active" },
  });
  expect(connected.ok(), await connected.text()).toBeTruthy();
  await page.reload();
  await expect(overview.getByTestId("agent-clinic-gaps")).toBeVisible();
  await expect(activate).toBeDisabled();
  const denied = await page.request.post(`${process.env.E2E_API_BASE_URL}/api/bots/${bot.id}/activate/`, { headers: session.headers });
  expect(denied.status()).toBe(409);
  expect((await session.read(`bots/${bot.id}`)).status).toBe("draft");
  await page.screenshot({ path: info.outputPath("blocked-empty-clinic.png"), fullPage: true });
  const location = await page.request.patch(`${process.env.E2E_API_BASE_URL}/api/branches/${clinic.id}/`, {
    headers: session.headers, data: { address: "ул. Садовая, 8" },
  });
  expect(location.ok(), await location.text()).toBeTruthy();
  const service = await session.create<{ id: number }>("services", { name: "Осмотр у врача", duration_minutes: 30, price_from: "7200" });
  const doctor = await session.create<{ id: number }>("resources", { name: "Олег Колесов", resource_type: "staff" });
  const base = `branches/${clinic.id}`;
  await session.action(`${base}/offers`, { service: service.id, duration_minutes: 30, price_from: "7200", is_active: true });
  await session.action(`${base}/assignments`, { resource: doctor.id, service_ids: [service.id], is_active: true });
  const schedule = { weekdays: [0, 1, 2, 3, 4, 5], intervals: [{ start: "09:00", end: "16:00" }] };
  await session.action(`${base}/schedule-weekdays`, schedule);
  await session.action(`${base}/schedule-weekdays`, { ...schedule, resource: doctor.id });
  await page.reload();
  await expect(activate).toBeEnabled();
  await expect(overview.getByText("Готов отвечать в разделе «Сообщения»", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("overview-ready.png"), fullPage: true });
  await activate.click();
  const dialog = page.getByRole("dialog", { name: "Активировать агента?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  expect((await session.read(`bots/${bot.id}`)).status).toBe("draft");
  await activate.click();
  const activateUrl = `**/api/bots/${bot.id}/activate/`;
  await page.route(activateUrl, route => route.fulfill({ status: 503, json: { detail: "Synthetic activation failure" } }));
  await dialog.getByRole("button", { name: "Активировать", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect((await session.read(`bots/${bot.id}`)).status).toBe("draft");
  await page.unroute(activateUrl);
  await dialog.getByRole("button", { name: "Активировать", exact: true }).click();
  const pause = overview.getByRole("button", { name: "Поставить на паузу", exact: true });
  await expect(pause).toBeEnabled();
  expect((await session.read(`bots/${bot.id}`)).status).toBe("active");
  await pause.click();
  await expect(activate).toBeEnabled();
  expect((await session.read(`bots/${bot.id}`))).toMatchObject({ status: "paused", settings_json: bot.settings_json });
});

test("visible instructions without template retain navigation draft protection", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: `UX ${info.project.name}`, status: "draft" });
  await session.create("ai/agent-profiles", { bot: bot.id, name: "Legacy profile name", is_active: true, role_description: "Existing role", system_prompt: "Keep this instruction", allowed_tools_json: { tools: [] } });
  await page.goto(`/app/ai-agents/${bot.id}/instructions`);
  const editor = page.getByTestId("ai-agent-editor");
  const instruction = editor.getByRole("textbox", { name: "Инструкция агента", exact: true });
  await expect(instruction).toBeVisible();
  await expect(editor.getByLabel("Название профиля", { exact: true })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Шаблон: администратор бизнеса", exact: true })).toHaveCount(0);
  await expect(editor.getByRole("heading", { name: "Инструкции", exact: true })).toHaveCount(0);
  const dialog = page.getByRole("dialog");
  await expect(instruction).toHaveValue("Keep this instruction");
  await instruction.fill("Edited instruction");
  await page.locator('a[href="/app/conversations"]:visible').first().click();
  await expect(page.getByRole("dialog", { name: "Несохранённые изменения" })).toBeVisible();
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(instruction).toHaveValue("Edited instruction");
  await page.locator('a[href="/app/conversations"]:visible').first().click();
  await dialog.getByRole("button", { name: "Отменить изменения", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/conversations(?:\?|$)/);
  await page.goto(`/app/ai-agents/${bot.id}/instructions`);
  await expect(instruction).toHaveValue("Keep this instruction");
  await page.screenshot({ path: info.outputPath("instructions-draft-guard.png"), fullPage: true });
});

for (const scenario of ["inbox", "crm"]) {
  test(`${scenario}: instruction and actions link preserve the shared draft without expansion`, async ({ page }, info) => {
    const session = await crmSession(page);
    const bot = await createAgent(page, session, { name: `Instruction editor ${scenario}`, scenario });
    await page.goto(`/app/ai-agents/${bot.id}/instructions`);
    if (scenario === "inbox") {
      const notes = page.getByRole("textbox", { name: "Особенности бизнеса", exact: true });
      const showNotes = async () => {
        const disclosure = page.locator("details").filter({ has: page.getByText("Дополнительные особенности бизнеса", { exact: true }) });
        await expect(disclosure.locator("summary")).toBeVisible();
        if (await disclosure.getAttribute("open") === null) await disclosure.locator("summary").click();
        await expect(notes).toBeVisible();
      };
      await showNotes();
      await expect(notes).toHaveAccessibleDescription(/Необязательно/);
      await expect(page.getByRole("textbox", { name: "Роль агента", exact: true })).toHaveCount(0);
      await notes.fill("Предложи звонок по запросу клиента.");
      await page.getByRole("link", { name: "Перейти к действиям", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${bot.id}/actions$`));
      await openSection(page, "Инструкции");
      await showNotes();
      await expect(notes).toHaveValue("Предложи звонок по запросу клиента.");
      await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
      await expect(page.getByRole("button", { name: "Сохранить изменения", exact: true })).toBeDisabled();
      expect((await session.read(`bots/${bot.id}`)).settings_json.business_notes).toBe("Предложи звонок по запросу клиента.");
      await page.reload();
      await showNotes();
      await expect(notes).toHaveValue("Предложи звонок по запросу клиента.");
      return;
    }
    const role = page.getByRole("textbox", { name: "Роль агента", exact: true });
    const instruction = page.getByRole("textbox", { name: "Главная инструкция", exact: true });
    const rules = page.getByRole("textbox", { name: "Правила ответов", exact: true });
    await expect(role).toHaveAccessibleDescription(/кем выступает агент/);
    await expect(instruction).toHaveAccessibleDescription(/уточни, какая услуга нужна клиенту, ответь по базе знаний и предложи проверить свободное время/);
    await expect(rules).toHaveAccessibleDescription(/по одному правилу на строку/);
    const initial = await instruction.inputValue();
    await role.fill("Помощник поддержки");
    await role.press("Tab");
    const expand = page.getByRole("button", { name: "Развернуть редактор", exact: true });
    await expect(expand).toHaveCount(0);
    await expect(instruction).toBeFocused();
    await expect(instruction).toHaveValue(initial);
    const draft = "Уточни запрос клиента.\n".repeat(30) + "Предложи следующий шаг.";
    await instruction.fill(draft);
    await instruction.press("Escape");
    await expect(instruction).toBeFocused();
    await expect(instruction).toHaveValue(draft);
    await rules.fill("Один вопрос за раз\nНе выдумывай условия");
    const actions = page.getByRole("link", { name: "Перейти к действиям", exact: true });
    await expect(actions).toHaveAttribute("href", `/app/ai-agents/${bot.id}/actions`);
    await actions.click();
    await expect(page).toHaveURL(new RegExp(`/${bot.id}/actions$`));
    await expect(page.getByRole("dialog", { name: "Несохранённые изменения" })).toHaveCount(0);
    await openSection(page, "Инструкции");
    await expect(role).toHaveValue("Помощник поддержки");
    await expect(instruction).toHaveValue(draft);
    await expect(rules).toHaveValue("Один вопрос за раз\nНе выдумывай условия");
    await page.screenshot({ path: info.outputPath(`${scenario}-instructions.png`), fullPage: true });
    await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
    await expect(page.getByRole("button", { name: "Сохранить изменения", exact: true })).toBeDisabled();
    const profiles = (await session.read("ai/agent-profiles")).results;
    expect(profiles.find((profile: { bot: number }) => profile.bot === bot.id)).toMatchObject({
      role_description: "Помощник поддержки", system_prompt: draft,
      rules_json: { items: ["Один вопрос за раз", "Не выдумывай условия"] },
    });
    await page.reload();
    await expect(instruction).toHaveValue(draft);
    await instruction.fill("");
    await instruction.press("Escape");
    await expect(instruction).toHaveValue("");
    await page.getByTestId("agent-save-bar").getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(instruction).toHaveValue(draft);
  });
}

test("knowledge explains requirements, rejects whitespace, retains failed save and persists retry", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Knowledge UX", status: "draft" });
  await page.goto(`/app/ai-agents/${bot.id}/knowledge`);
  await page.getByRole("button", { name: "Добавить знание", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Для сохранения заполните название и содержание.")).toBeVisible();
  await dialog.getByRole("textbox", { name: /^Содержание/ }).fill("  ");
  const save = dialog.getByRole("button", { name: "Сохранить", exact: true });
  const submitted: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/api/ai/knowledge-items/")) submitted.push(request.url());
  });
  await save.click();
  await expect(dialog.getByRole("textbox", { name: /^Название/ })).toBeFocused();
  const title = `Knowledge ${info.project.name} ${Date.now()}`;
  await dialog.getByRole("textbox", { name: /^Название/ }).fill(title);
  await save.click();
  await expect(dialog.getByRole("textbox", { name: /^Содержание/ })).toBeFocused();
  expect(submitted).toHaveLength(0);
  await dialog.getByRole("textbox", { name: /^Содержание/ }).fill("Company reference content");
  await page.route("**/api/ai/knowledge-items/", route => route.request().method() === "POST" ? route.fulfill({ status: 503, json: { detail: "Synthetic failure" } }) : route.continue());
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось получить ответ" })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: /^Название/ })).toHaveValue(title);
  await page.unroute("**/api/ai/knowledge-items/");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await session.read("ai/knowledge-items", { agent: bot.id })).results.some((item: BusinessKnowledgeItem) => item.title === title && item.bot === bot.id)).toBeTruthy();
  await page.screenshot({ path: info.outputPath("knowledge-saved.png"), fullPage: true });
});

test("agent configuration recovers from a failed load and stays unavailable to managers", async ({ page }) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Recovery", status: "draft" });
  const profileUrl = /\/api\/ai\/agent-profiles\/(?:\?.*)?$/;
  await page.route(profileUrl, route => route.fulfill({ status: 503, json: { detail: "Synthetic failure" } }));
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  await expect(page.getByRole("heading", { name: "Раздел не открылся", exact: true })).toBeVisible();
  await expect(page.getByTestId("ai-agent-editor")).toHaveCount(0);
  await page.unroute(profileUrl);
  await page.getByRole("button", { name: "Повторить", exact: true }).first().click();
  await expect(page.getByTestId("ai-agent-editor")).toBeVisible();
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.clear());
  await crmSession(page, "business_manager@example.com");
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  await expect(page.getByText("CRM-агент ещё не создан. Обратитесь к владельцу компании.")).toBeVisible();
  await expect(page.getByTestId("ai-agent-editor")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Новый агент", exact: true })).toHaveCount(0);
});

test("configuration survives section changes and a failed atomic save", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Сохранение настроек", status: "draft", settings_json: {
    memory_enabled: true, temperature: 0.4, business_notes: "Исходные особенности",
    booking_contact_fields: ["full_name", "date_of_birth"],
  } });
  await session.create("ai/agent-profiles", {
    bot: bot.id, name: bot.name, is_active: true, role_description: "Исходная роль", system_prompt: "Исходная инструкция",
    rules_json: { items: ["Исходное правило"], retained_setting: "keep" }, allowed_tools_json: { tools: ["create_client", "handoff_to_manager"], retained_setting: "keep" },
    escalation_rules_json: { items: ["Исходная передача"], retained_setting: "keep" },
  });
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  await expect(page.getByRole("textbox", { name: "Особенности бизнеса", exact: true })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Название", exact: true }).fill("Сохранённый агент");
  await choose(page, "Запасной язык", "English");
  await choose(page, "Тон", "Формальный");
  await openSection(page, "Инструкции");
  const instruction = page.getByRole("textbox", { name: "Инструкция агента", exact: true });
  await expect(instruction).toHaveValue("Исходная инструкция");
  await instruction.fill("Новая инструкция");
  await page.getByRole("button", { name: "Тестовый чат", exact: true }).click();
  const preview = page.getByTestId("agent-preview-panel");
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("button", { name: "Проверить ответ", exact: true })).toBeDisabled();
  await preview.getByRole("button", { name: "Закрыть", exact: true }).click();
  await openSection(page, "Дополнительно");
  await page.getByRole("switch", { name: "Память диалогов", exact: true }).click();
  await page.getByRole("slider").press("End");
  await openSection(page, "Действия");
  await page.getByText("Ответы", { exact: true }).click();
  await page.getByRole("switch", { name: "Обработка обращений", exact: true }).click();
  const configurationUrl = `**/api/bots/${bot.id}/configuration/`;
  await page.route(configurationUrl, route => route.fulfill({ status: 503, json: { detail: "Synthetic configuration failure" } }));
  await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  await expect(page.getByTestId("agent-save-error")).toBeVisible();
  await openSection(page, "Инструкции");
  await expect(instruction).toHaveValue("Новая инструкция");
  await page.unroute(configurationUrl);
  const saved = page.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith(`/bots/${bot.id}/configuration/`));
  await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  expect((await saved).ok()).toBeTruthy();
  await expect(page.getByRole("button", { name: "Сохранить изменения", exact: true })).toBeDisabled();
  await expect(page.getByTestId("agent-save-error")).toHaveCount(0);
  const persisted = await session.read(`bots/${bot.id}`);
  expect(persisted).toMatchObject({ name: "Сохранённый агент", status: "draft", default_language: "en", settings_json: {
    memory_enabled: false, temperature: 1, business_notes: "Исходные особенности", booking_contact_fields: ["full_name", "date_of_birth"],
    auto_crm_pipeline: { mode: "customer_actions", enabled: true },
  } });
  const profiles = (await session.read("ai/agent-profiles")).results;
  expect(profiles.find((profile: { bot: number }) => profile.bot === bot.id)).toMatchObject({
    role_description: "Исходная роль", system_prompt: "Новая инструкция", tone: "formal",
    rules_json: { items: ["Исходное правило"], retained_setting: "keep" },
    allowed_tools_json: { tools: ["create_client", "handoff_to_manager"], retained_setting: "keep" }, escalation_rules_json: { items: ["Исходная передача"], retained_setting: "keep" },
  });
  await page.screenshot({ path: info.outputPath("instructions-save-recovery.png"), fullPage: true });

  const finalInstruction = "Инструкция сохранена при переходе";
  await instruction.fill(finalInstruction);
  await page.locator('a[href="/app/conversations"]:visible').first().click();
  const navigationDialog = page.getByRole("dialog", { name: "Несохранённые изменения" });
  const saveAndContinue = navigationDialog.getByRole("button", { name: "Сохранить и продолжить", exact: true });
  await page.route(configurationUrl, route => route.fulfill({ status: 503, json: { detail: "Synthetic configuration failure" } }));
  await saveAndContinue.click();
  await expect(navigationDialog.getByTestId("agent-save-error")).toBeVisible();
  await page.screenshot({ path: info.outputPath("instructions-navigation-save-error.png") });
  await page.unroute(configurationUrl);
  await saveAndContinue.click();
  await expect(page).toHaveURL(/\/app\/conversations(?:\?|$)/);
  expect((await session.read("ai/agent-profiles")).results.find((profile: { bot: number }) => profile.bot === bot.id)?.system_prompt).toBe(finalInstruction);
});

test("new profile state, aliases and agent switching retain deliberate draft guards", async ({ page }) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Новый профиль", status: "draft" });
  const other = await createAgent(page, session, { name: "Другой агент", status: "draft" });
  await session.create("ai/agent-profiles", { bot: other.id, name: other.name, is_active: true, system_prompt: "Сохранённая инструкция" });
  await page.goto(`/app/ai-agents/${bot.id}`);
  await expect(page).toHaveURL(new RegExp(`/${bot.id}/profile$`));
  await expect(page.getByTestId("agent-save-bar")).toContainText("Профиль ещё не сохранён");
  await expect(page.getByTestId("agent-save-bar")).not.toContainText("Есть несохранённые изменения");
  await page.getByRole("textbox", { name: "Название", exact: true }).fill("Черновик названия");
  await openSection(page, "Инструкции");
  await openSection(page, "Профиль");
  await expect(page.getByRole("textbox", { name: "Название", exact: true })).toHaveValue("Черновик названия");
  await page.getByTestId("agent-picker-trigger").click();
  await page.getByRole("option").filter({ hasText: "Другой агент" }).click();
  const guard = page.getByRole("dialog", { name: "Несохранённые изменения" });
  await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Название", exact: true })).toHaveValue("Черновик названия");
  await page.getByTestId("agent-picker-trigger").click();
  await page.getByRole("option").filter({ hasText: "Другой агент" }).click();
  await guard.getByRole("button", { name: "Отменить изменения", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${other.id}/overview$`));
  for (const [alias, target] of [["prompting", "instructions"], ["models", "advanced"], ["settings", "profile"], ["functions", "actions"], ["messages", "test"]]) {
    await page.goto(`/app/ai-agents/${other.id}/${alias}`);
    await expect(page).toHaveURL(new RegExp(`/${other.id}/${target}$`));
    await expect(page.getByTestId("ai-agent-editor")).toBeVisible();
  }
});

test("knowledge has full reading and independent saving while configuration is dirty", async ({ page }) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Материалы агента", status: "draft" });
  const content = "Полное содержание.\n".repeat(24) + "Последняя строка материала.";
  const item = await session.create<BusinessKnowledgeItem>("ai/knowledge-items", { bot: bot.id, title: "Длинный материал", content, category: "policy", is_active: true, customer_visible: false });
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  await page.getByRole("textbox", { name: "Название", exact: true }).fill("Несохранённое название");
  await openSection(page, "Знания");
  await page.getByRole("button", { name: "Длинный материал", exact: true }).click();
  const reading = page.getByRole("dialog", { name: "Длинный материал", exact: true });
  await expect(reading.getByText(content, { exact: true })).toBeVisible();
  await expect(reading.getByRole("textbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(reading).toBeHidden();
  await expect(page.getByRole("button", { name: "Длинный материал", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Редактировать", exact: true }).click();
  const editing = page.getByRole("dialog");
  await editing.getByRole("textbox", { name: /^Содержание/ }).fill("Обновлённый материал");
  await editing.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(editing).toBeHidden();
  expect((await session.read(`ai/knowledge-items/${item.id}`)).content).toBe("Обновлённый материал");
  expect((await session.read(`bots/${bot.id}`)).name).toBe("Материалы агента");
  await openSection(page, "Профиль");
  await expect(page.getByRole("textbox", { name: "Название", exact: true })).toHaveValue("Несохранённое название");
  await page.getByTestId("agent-save-bar").getByRole("button", { name: "Отмена", exact: true }).click();
});

test("keyboard focus keeps the instruction above fixed navigation and the dirty save bar", async ({ page }) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Keyboard focus", status: "draft" });
  await page.goto(`/app/ai-agents/${bot.id}/instructions`);
  const instruction = page.getByRole("textbox", { name: "Инструкция агента", exact: true });
  await instruction.focus();
  await instruction.fill("Unsaved notes");
  await expect(page.getByRole("button", { name: "Развернуть редактор", exact: true })).toHaveCount(0);
  await expect(instruction).toBeFocused();
  const field = (await instruction.boundingBox())!;
  const footer = (await page.getByTestId("agent-save-bar").boundingBox())!;
  const header = (await page.getByRole("banner").boundingBox())!;
  expect(field.y).toBeGreaterThanOrEqual(header.y + header.height);
  expect(field.y + 30).toBeLessThan(footer.y);
});

test("test chat overlays the editor below the global header and retains retry/history", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Тестовый чат", status: "draft" });
  await session.create("ai/agent-profiles", { bot: bot.id, name: bot.name, is_active: true, system_prompt: "Use saved business facts" });
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  const editor = page.getByTestId("ai-agent-editor");
  await expect(editor.getByRole("button", { name: "Открыть сообщения", exact: true })).toHaveCount(0);
  const trigger = editor.getByRole("button", { name: "Тестовый чат", exact: true });
  await trigger.scrollIntoViewIfNeeded();
  const name = editor.getByRole("textbox", { name: "Название", exact: true });
  const before = await name.boundingBox();
  const beforeScroll = await page.evaluate(() => window.scrollY);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByTestId("agent-preview-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "Закрыть", exact: true })).toBeFocused();
  const header = (await page.locator("[data-app-header]").boundingBox())!;
  const box = (await panel.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.y).toBeCloseTo(header.y + header.height, 0);
  expect(box.y + box.height).toBeCloseTo(viewport.height, 0);
  expect(box.x + box.width).toBeCloseTo(viewport.width, 0);
  expect(box.width).toBeCloseTo(viewport.width < 640 ? viewport.width : Math.max(360, viewport.width / 3), 0);
  expect(await name.boundingBox()).toEqual(before);
  expect(await page.evaluate(() => window.scrollY)).toBe(beforeScroll);
  expect(await page.evaluate(() => Boolean(document.elementFromPoint(innerWidth - 40, 20)?.closest("[data-app-header]")))).toBe(true);
  const message = panel.getByRole("textbox");
  const url = `**/api/bots/${bot.id}/preview/`;
  await message.fill("Проверочный вопрос");
  await page.route(url, route => route.fulfill({ status: 503, json: { detail: "Synthetic preview failure" } }));
  await panel.getByRole("button", { name: "Проверить ответ", exact: true }).click();
  await expect(panel.getByRole("alert").first()).toBeVisible();
  await expect(message).toHaveValue("Проверочный вопрос");
  await page.unroute(url);
  await page.route(url, route => route.fulfill({ json: { reply: "Проверочный ответ", summary: "Тестовый результат", handoff_required: false, automatic_reply_enabled: false, provider_state: "mock", sources: [] } }));
  await panel.getByRole("button", { name: "Проверить ответ", exact: true }).click();
  await expect(panel.getByRole("log")).toContainText("Проверочный ответ");
  await expect(message).toHaveValue("");
  await message.fill("Следующий вопрос");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(message).toHaveValue("Следующий вопрос");
  await expect(panel.getByRole("log")).toContainText("Проверочный ответ");
  await page.screenshot({ path: info.outputPath("test-chat-overlay.png") });
  await panel.getByRole("button", { name: "Новый тест", exact: true }).click();
  await expect(panel.getByRole("log")).toHaveText("");
  await panel.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByTestId("header-account-link").focus();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId("header-account-link")).toBeFocused();
});

test("branch scope saves selected locations and restores all future branches", async ({ page }, info) => {
  const session = await crmSession(page);
  const run = `${info.project.name} ${Date.now()}`;
  const firstName = `Scope first ${run}`, secondName = `Scope second ${run}`;
  const first = await session.create<{ id: number }>("branches", { name: firstName, address: "First address" });
  const second = await session.create<{ id: number }>("branches", { name: secondName, address: "Second address" });
  const bot = await createAgent(page, session, { name: "Branch scope", status: "draft", settings_json: { branch_ids: [first.id, second.id] } });
  await session.create("ai/agent-profiles", { bot: bot.id, name: bot.name, is_active: true, system_prompt: "Keep saved scope" });
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  const firstChoice = page.getByRole("checkbox", { name: `${firstName} · First address`, exact: true });
  const secondChoice = page.getByRole("checkbox", { name: `${secondName} · Second address`, exact: true });
  await expect(firstChoice).toBeChecked();
  await expect(secondChoice).toBeChecked();
  await secondChoice.uncheck();
  await choose(page, "Филиалы для клиентского AI-агента", "Выбранные филиалы");
  await expect(secondChoice).not.toBeChecked();
  await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  await expect.poll(async () => (await session.read(`bots/${bot.id}`)).settings_json.branch_ids).toEqual([first.id]);
  await page.reload();
  await expect(firstChoice).toBeChecked();
  await expect(secondChoice).not.toBeChecked();
  await choose(page, "Филиалы для клиентского AI-агента", "Все текущие и будущие филиалы");
  await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  await expect.poll(async () => (await session.read(`bots/${bot.id}`)).settings_json.branch_ids).toBeNull();
  await page.reload();
  await expect(firstChoice).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: /Филиалы для клиентского AI-агента Все текущие/ })).toBeVisible();
});

test("agent picker paints above the advanced editor fields", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Меню агента", status: "draft" });
  await page.goto(`/app/ai-agents/${bot.id}/advanced`);
  await page.getByTestId("agent-picker-trigger").click();
  const panel = page.getByTestId("agent-picker-panel");
  await expect(panel).toBeVisible();
  const exposed = await panel.evaluate(element => {
    const box = element.getBoundingClientRect();
    return [0.2, 0.5, 0.8].every(y => [0.2, 0.6, 0.9].every(x =>
      element.contains(document.elementFromPoint(box.x + box.width * x, box.y + box.height * y))));
  });
  expect(exposed).toBe(true);
  await page.screenshot({ path: info.outputPath("agent-picker-layer.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("agent-picker-trigger")).toBeFocused();
});

test("customer actions adopt legacy settings explicitly and retain separate consent after reload", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Действия", status: "draft", settings_json: {
    memory_enabled: false, auto_crm_pipeline: { mode: "lead_task", enabled: true, auto_send_reply: false,
      creation_policy: "staff_confirmation", create_appointment: true, min_lead_confidence: .9, require_review_on_fallback: false },
  } });
  await session.create("ai/agent-profiles", { bot: bot.id, name: bot.name, is_active: true, role_description: "Администратор",
    allowed_tools_json: { tools: ["create_client", "create_lead", "create_task", "create_appointment", "create_deal", "handoff_to_manager"] } });
  await page.goto(`/app/ai-agents/${bot.id}/actions`);
  const editor = page.getByTestId("ai-agent-editor");
  await expect(page.getByRole("button", { name: "Сохранить изменения", exact: true })).toBeDisabled();
  await expect(editor.getByRole("slider")).toHaveCount(0);
  await expect(editor.getByRole("switch", { name: /заявк|сделк|неуверенные|Передать менеджеру/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Обновить действия", exact: true }).click();
  await expect(page.getByRole("button", { name: "Обновить действия", exact: true })).toHaveCount(0);
  await editor.getByText("Задачи", { exact: true }).click();
  await choose(page, "Создание задачи", "Автоматически");
  await choose(page, "Запись в календарь", "После подтверждения сотрудником");
  const save = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith(`/bots/${bot.id}/configuration/`));
  await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  expect((await save).ok()).toBeTruthy();
  const persisted = await session.read(`bots/${bot.id}`);
  expect(persisted.settings_json).toMatchObject({ memory_enabled: false, auto_crm_pipeline: {
    mode: "customer_actions", enabled: true, auto_send_reply: false, task_creation_policy: "automatic", appointment_creation_policy: "staff_confirmation",
  } });
  expect(persisted.settings_json.auto_crm_pipeline).not.toHaveProperty("min_lead_confidence");
  expect(persisted.settings_json.auto_crm_pipeline).not.toHaveProperty("require_review_on_fallback");
  const profiles = await session.list<{ bot: number; allowed_tools_json: { tools: string[] } }>("ai/agent-profiles");
  expect(profiles.find(p => p.bot === bot.id)?.allowed_tools_json.tools).toEqual(["create_client", "handoff_to_manager", "create_task", "create_appointment"]);
  await page.reload();
  await editor.getByText("Задачи", { exact: true }).click();
  await expect(page.getByRole("combobox", { name: /^Создание задачи / })).toContainText("Автоматически");
  await expect(page.getByRole("combobox", { name: /^Запись в календарь / })).toContainText("После подтверждения сотрудником");
  await editor.getByText("Передача сотруднику", { exact: true }).click();
  await page.getByText("Лимиты обработки", { exact: true }).click();
  await expect(page.getByRole("spinbutton")).toHaveCount(5);
  await page.screenshot({ path: info.outputPath("actions-saved.png"), fullPage: true });
});
