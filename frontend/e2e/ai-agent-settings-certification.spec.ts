import { expect, test, type Locator, type Page } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { openAgentSection } from "./support/agent-navigation";
import type { AgentProfile, Bot } from "../src/types";

test.beforeEach(() => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable fixture database required");
  test.setTimeout(240_000);
});

const cleanup: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const remove of cleanup.splice(0)) await remove();
});

async function createAgent(page: Page, session: Awaited<ReturnType<typeof crmSession>>, data: Record<string, unknown>) {
  const bot = await session.create<Bot>("bots", data);
  cleanup.push(async () => {
    const response = await page.request.delete(`${process.env.E2E_API_BASE_URL}/api/bots/${bot.id}/`, { headers: session.headers });
    expect(response.ok(), await response.text()).toBeTruthy();
  });
  return bot;
}

async function choose(page: Page, editor: Locator, label: string, option: string) {
  await editor.getByRole("combobox", { name: new RegExp(`^${label} `) }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("new customer agent saves a neutral starter profile", async ({ page }) => {
  const session = await crmSession(page, "business_administrator@example.com");
  const existing = await createAgent(page, session, { name: "Template QA existing", scenario: "inbox" });
  await page.goto(`/app/ai-agents/${existing.id}/profile`);
  await page.getByRole("button", { name: "Создать агента", exact: true }).click();
  const create = page.getByRole("dialog", { name: "Новый агент" });
  await create.getByRole("textbox", { name: "Название агента" }).fill("Template QA");
  const creation = page.waitForResponse(response => response.url().endsWith("/api/bots/") && response.request().method() === "POST");
  await create.getByRole("button", { name: "Создать агента" }).click();
  const created = await creation;
  expect(created.status(), await created.text()).toBe(201);
  const bot: Bot = await created.json();
  cleanup.push(async () => {
    const response = await page.request.delete(`${process.env.E2E_API_BASE_URL}/api/bots/${bot.id}/`, { headers: session.headers });
    expect(response.ok(), await response.text()).toBeTruthy();
  });
  await expect(page).toHaveURL(new RegExp(`/ai-agents/${bot.id}/profile$`));
  const profile = (await session.list<AgentProfile>("ai/agent-profiles")).find(item => item.bot === bot.id);
  expect(bot.status).toBe("draft");
  expect(profile).toMatchObject({ role_description: expect.stringContaining("Помощник по услугам"), system_prompt: expect.stringContaining("Уточни запрос клиента") });
});

test("shared template catalog opens independently and copies prepared text", async ({ page, context }, info) => {
  const session = await crmSession(page, "business_administrator@example.com");
  const agentRequests: string[] = [];
  const collectAgentRequests = (request: { url: () => string }) => {
    if (/\/api\/(bots|ai\/agent-profiles)\//.test(request.url())) agentRequests.push(request.url());
  };
  page.on("request", collectAgentRequests);
  await page.goto("/app/ai-agents/999999/templates");
  await expect(page).toHaveURL(/\/app\/ai-agents\/templates$/);
  const catalog = page.getByTestId("agent-template-catalog");
  await expect(catalog.getByRole("heading", { name: "Шаблоны для ИИ-агентов", exact: true })).toBeVisible();
  const whatsapp = catalog.getByRole("article").filter({ has: page.getByRole("heading", { name: "Входящие обращения в WhatsApp" }) });
  await expect(whatsapp).toContainText("Голосовое.");
  await expect(whatsapp).toContainText("Файлы.");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await whatsapp.getByRole("button", { name: "Скопировать · Входящие обращения в WhatsApp" }).click();
  await expect(whatsapp.getByRole("status")).toHaveText("Текст скопирован.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Ты отвечаешь клиентам [название бизнеса] в WhatsApp.");
  await catalog.getByRole("link", { name: "База знаний", exact: true }).click();
  await expect(page).toHaveURL(/#knowledge$/);
  const booking = catalog.getByRole("article").filter({ has: page.getByRole("heading", { name: "Правила записи", exact: true }) });
  await expect(booking).toContainText("[срок и условия]");
  expect(agentRequests).toEqual([]);
  page.off("request", collectAgentRequests);
  await page.goto("/app/ai-agents/templates");
  await expect(catalog.getByRole("heading", { name: "Шаблоны для ИИ-агентов", exact: true })).toBeVisible();
  await expect(page.getByText("Есть непрочитанные сообщения", { exact: true })).toBeHidden({ timeout: 12_000 });
  await page.screenshot({ path: info.outputPath("agent-template-catalog.png") });
  for (const [language, title] of [["kk", "ЖИ агенттеріне арналған үлгілер"], ["en", "Templates for AI agents"], ["ru", "Шаблоны для ИИ-агентов"]]) {
    await page.evaluate(value => localStorage.setItem("ai_smb_language", value), language);
    await page.goto("/app/ai-agents/templates");
    await expect(catalog.getByRole("heading", { name: title, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
  }
  const bot = await createAgent(page, session, { name: "Template route QA", scenario: "inbox" });
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  const editor = page.getByTestId("ai-agent-editor");
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("button", { name: "Шаблоны", exact: true, includeHidden: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Шаблоны", exact: true }).click();
  await expect(catalog).toBeVisible();
});

for (const scenario of ["inbox", "crm"] as const) {
  test(`${scenario}: every profile field persists, invalid name preserves saved settings, cancel restores draft`, async ({ page }, info) => {
    const session = await crmSession(page, scenario === "inbox" ? "business_administrator@example.com" : undefined);
    const bot = await createAgent(page, session, { name: `Audit ${scenario}`, scenario });
    await page.goto(`/app/ai-agents/${bot.id}/profile`);
    const editor = page.getByTestId("ai-agent-editor");
    await editor.getByRole("textbox", { name: "Название", exact: true }).fill(`Saved ${scenario}`);
    await choose(page, editor, scenario === "inbox" ? "Запасной язык" : "Язык", "English");
    await choose(page, editor, "Тон", "Формальный");
    await openAgentSection(page, "Инструкции");
    const instructionLabel = scenario === "inbox" ? "Особенности бизнеса" : "Главная инструкция";
    if (scenario === "inbox") {
      await editor.getByText("Дополнительные особенности бизнеса", { exact: true }).click();
      await editor.getByRole("textbox", { name: instructionLabel, exact: true }).fill("AUDIT_NOTES: offer a callback");
    } else for (const [label, value] of [["Роль агента", "AUDIT_ROLE: business receptionist"], ["Главная инструкция", "AUDIT_INSTRUCTION: explain only supplied business facts"], ["Правила ответов", "AUDIT_RULE_ONE\nAUDIT_RULE_TWO"]]) {
      await editor.getByRole("textbox", { name: label, exact: true }).fill(value);
    }
    await openAgentSection(page, "Дополнительно");
    const initial = await session.read(`bots/${bot.id}`);
    const model = initial.readiness.provider.model_options[0].value;
    await choose(page, editor, "Режим ответов", "Максимальное качество");
    const freedom = editor.getByRole("slider");
    await freedom.focus();
    await freedom.press("Home");
    await freedom.press("ArrowRight");
    await freedom.press("ArrowRight");
    const memory = editor.getByRole("switch", { name: "Память диалогов", exact: true });
    if (await memory.isChecked()) await memory.click();
    const save = editor.getByRole("button", { name: "Сохранить изменения", exact: true });
    await save.click();
    await expect(save).toBeDisabled();
    let saved = await session.read(`bots/${bot.id}`);
    let profile = (await session.list<AgentProfile>("ai/agent-profiles")).find(item => item.bot === bot.id)!;
    expect(saved).toMatchObject({ name: `Saved ${scenario}`, default_language: "en", settings_json: { model, temperature: 0.2, memory_enabled: false } });
    expect(profile).toMatchObject({ language: "en", tone: "formal" });
    if (scenario === "inbox") expect(saved.settings_json.business_notes).toBe("AUDIT_NOTES: offer a callback");
    else expect(profile).toMatchObject({ role_description: "AUDIT_ROLE: business receptionist", system_prompt: "AUDIT_INSTRUCTION: explain only supplied business facts", rules_json: { items: ["AUDIT_RULE_ONE", "AUDIT_RULE_TWO"] } });
    await page.reload();
    await expect(editor.getByRole("slider")).toHaveValue("0.2");
    await expect(memory).not.toBeChecked();
    await openAgentSection(page, "Инструкции");
    if (scenario === "inbox") await editor.getByText("Дополнительные особенности бизнеса", { exact: true }).click();
    if (scenario === "crm") {
      await expect(editor.getByRole("textbox", { name: "Роль агента", exact: true })).toHaveValue(profile.role_description);
      await expect(editor.getByRole("textbox", { name: "Правила ответов", exact: true })).toHaveValue("AUDIT_RULE_ONE\nAUDIT_RULE_TWO");
    }
    const instruction = editor.getByRole("textbox", { name: instructionLabel, exact: true });
    await expect(instruction).toHaveValue(scenario === "inbox" ? "AUDIT_NOTES: offer a callback" : profile.system_prompt);
    await instruction.fill("UNSAVED_INSTRUCTION");
    await openAgentSection(page, "Профиль");
    await editor.getByRole("textbox", { name: "Название", exact: true }).fill("   ");
    await expect(save).toBeDisabled();
    saved = await session.read(`bots/${bot.id}`);
    profile = (await session.list<AgentProfile>("ai/agent-profiles")).find(item => item.bot === bot.id)!;
    expect(saved.name).toBe(`Saved ${scenario}`);
    expect(profile.system_prompt).not.toContain("UNSAVED");
    await editor.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(editor.getByRole("textbox", { name: "Название", exact: true })).toHaveValue(`Saved ${scenario}`);
    await page.screenshot({ path: info.outputPath(`${scenario}-profile.png`), fullPage: true });
    await openAgentSection(page, "Инструкции");
    if (scenario === "inbox") await editor.getByText("Дополнительные особенности бизнеса", { exact: true }).click();
    await expect(instruction).toHaveValue(scenario === "inbox" ? "AUDIT_NOTES: offer a callback" : profile.system_prompt);
    if (scenario === "crm") {
      await openAgentSection(page, "Знания");
      const sourceNames = ["Клиенты", "Заявки", "Сделки", "Задачи", "Календарь", "База знаний"];
      for (const name of sourceNames) await editor.getByRole("checkbox", { name, exact: true }).uncheck();
      await save.click();
      await expect(save).toBeDisabled();
      expect((await session.list<AgentProfile>("ai/agent-profiles")).find(item => item.bot === bot.id)?.rules_json.sources).toEqual([]);
      for (const name of sourceNames) await editor.getByRole("checkbox", { name, exact: true }).check();
      await save.click();
      await expect(save).toBeDisabled();
      await openAgentSection(page, "Действия");
      for (const capability of await editor.getByRole("checkbox").all()) await capability.check();
      const analytics = editor.getByRole("switch", { name: "Разрешить аналитику", exact: true });
      await analytics.click();
      await save.click();
      await expect(save).toBeDisabled();
      profile = (await session.list<AgentProfile>("ai/agent-profiles")).find(item => item.bot === bot.id)!;
      expect(profile.rules_json.sources).toEqual(expect.arrayContaining(["clients", "leads", "deals", "tasks", "appointments", "knowledge"]));
      expect(profile.allowed_tools_json.tools).toEqual(expect.arrayContaining(["crm_read", "crm_create", "crm_update", "crm_archive", "crm_restore", "crm_transition"]));
      await page.reload();
      for (const capability of await editor.getByRole("checkbox").all()) await expect(capability).toBeChecked();
      await expect(analytics).toHaveAttribute("aria-checked", "false");
      expect(profile.rules_json.analyst_enabled).toBe(false);
      await session.action(`bots/${bot.id}/activate`);
      const api = process.env.E2E_API_BASE_URL || "http://127.0.0.1:8000";
      const denied = await page.request.get(`${api}/api/ai/analyst/history/`, { headers: session.headers, params: { business: session.business, agent: bot.id, start: "2026-10-01", end: "2026-10-06" } });
      expect(denied.status()).toBe(403);
      await analytics.click();
      await save.click();
      await expect(save).toBeDisabled();
      await openAgentSection(page, "Аналитика");
    }
  });
}

test("management sources can be disabled and re-enabled for a customer agent", async ({ page }) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "QA Management sources", scenario: "inbox" });
  await page.goto(`/app/ai-agents/${bot.id}/knowledge`);
  const source = page.getByRole("switch", { name: "Использовать данные из «Управления»" });
  await expect(page.getByText("Услуги и цены", { exact: true })).toBeVisible();
  await expect(page.getByText("Часы работы", { exact: true })).toBeVisible();
  for (const enabled of [false, true]) {
    await expect(source).toHaveAttribute("aria-checked", String(!enabled));
    await source.click();
    const save = page.getByRole("button", { name: "Сохранить изменения", exact: true });
    const saved = page.waitForResponse(response => response.request().method() !== "GET" &&
      /\/api\/bots\//.test(response.url()) && response.ok());
    await save.click();
    await saved;
    expect((await session.read(`bots/${bot.id}`)).settings_json.use_management_data).toBe(enabled);
    await page.reload();
    await expect(source).toHaveAttribute("aria-checked", String(enabled));
    if (enabled) await expect(page.getByText("Услуги и цены", { exact: true })).toBeVisible();
    else await expect(page.getByText(/Для справочных ответов данные из «Управления» отключены/)).toBeVisible();
  }
});

test("customer action capabilities, booking fields and limits persist after reload", async ({ page }, info) => {
  const session = await crmSession(page, "business_administrator@example.com");
  const bot = await createAgent(page, session, { name: "Audit action controls" });
  await session.create("ai/agent-profiles", { bot: bot.id, name: bot.name, allowed_tools_json: { tools: ["handoff_to_manager"] } });
  await page.goto(`/app/ai-agents/${bot.id}/actions`);
  const editor = page.getByTestId("ai-agent-editor");
  await editor.getByText("Ответы", { exact: true }).click();
  for (const name of ["Обработка обращений", "Автоматически отправлять ответ", "Клиенты"]) {
    const control = editor.getByRole("switch", { name, exact: true });
    if (!await control.isChecked()) await control.click();
  }
  await editor.getByText("Задачи", { exact: true }).click();
  await choose(page, editor, "Создание задачи", "После подтверждения сотрудником");
  await choose(page, editor, "Запись в календарь", "Автоматически после выбора времени");
  await editor.getByRole("switch", { name: "Автоотмена записи", exact: true }).click();
  await editor.getByRole("switch", { name: "Данные нового клиента", exact: true }).click();
  await editor.getByText("Дополнительные данные", { exact: true }).click();
  for (const name of ["Контактный номер", "Дата рождения", "Пол"]) {
    await expect(editor.getByRole("checkbox", { name, exact: true })).not.toBeChecked();
  }
  await editor.getByText("Передача сотруднику", { exact: true }).click();
  await editor.locator("summary").filter({ hasText: /Лимиты/ }).click();
  const replyLength = editor.getByRole("spinbutton", { name: "Максимальная длина автоответа", exact: true });
  await replyLength.fill("320");
  await editor.getByRole("textbox", { name: "Когда передавать администратору", exact: true }).fill("AUDIT_ESCALATION: complaint\nAUDIT_ESCALATION: uncertainty");
  await editor.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Сохранить изменения", exact: true })).toBeDisabled();
  const saved = await session.read(`bots/${bot.id}`);
  expect(saved.settings_json.auto_crm_pipeline).toMatchObject({ enabled: true, mode: "customer_actions", task_creation_policy: "staff_confirmation", appointment_creation_policy: "automatic", create_appointment: true, auto_send_reply: true, max_auto_reply_chars: 320 });
  expect(saved.settings_json.booking_contact_fields).toEqual(["full_name"]);
  expect(saved.settings_json.auto_cancel).toBe(true);
  const profile = (await session.list<AgentProfile>("ai/agent-profiles")).find(item => item.bot === bot.id)!;
  expect(profile.allowed_tools_json.tools).toEqual(expect.arrayContaining(["create_client", "create_appointment", "create_task", "handoff_to_manager"]));
  expect(profile.escalation_rules_json.items).toEqual(["AUDIT_ESCALATION: complaint", "AUDIT_ESCALATION: uncertainty"]);
  await page.reload();
  await editor.getByText("Передача сотруднику", { exact: true }).click();
  await expect(editor.getByRole("textbox", { name: "Когда передавать администратору", exact: true })).toHaveValue("AUDIT_ESCALATION: complaint\nAUDIT_ESCALATION: uncertainty");
  await editor.locator("summary").filter({ hasText: /Лимиты/ }).click();
  await expect(replyLength).toHaveValue("320");
  await expect(editor.getByRole("switch", { name: "Автоотмена записи", exact: true })).toBeChecked();
  await expect(editor.getByRole("switch", { name: "Данные нового клиента", exact: true })).toBeChecked();
  await editor.getByText("Ответы", { exact: true }).click();
  await editor.getByRole("switch", { name: "Обработка обращений", exact: true }).click();
  await editor.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Сохранить изменения", exact: true })).toBeDisabled();
  expect((await session.read(`bots/${bot.id}`)).settings_json.auto_crm_pipeline.enabled).toBe(false);
  await expect(editor.getByRole("switch", { name: "Автоматически отправлять ответ", exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath("customer-action-controls.png"), fullPage: true });
});

test("channel forms save synthetic settings, mask keys and expose portable website code", async ({ page }, info) => {
  const session = await crmSession(page);
  const bot = await createAgent(page, session, { name: "Audit channel forms" });
  await page.goto(`/app/ai-agents/${bot.id}/channels`);
  const editor = page.getByTestId("ai-agent-editor");
  const card = (title: string) => editor.locator("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await card("Сайт").getByRole("button", { name: "Подключить", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const closeSetup = dialog.locator("header").getByRole("button", { name: "Закрыть", exact: true });
  const snippet = await dialog.locator("pre").innerText();
  const scriptUrl = /src="([^"]+)"/.exec(snippet)?.[1];
  expect(scriptUrl).toBe(`${new URL(page.url()).origin}/widget/platformacrm-widget.js`);
  expect(new URL(scriptUrl!, "https://merchant.example.invalid").origin).toBe(new URL(page.url()).origin);
  await closeSetup.click();
  await card("Сайт").getByRole("switch").click();
  await expect.poll(async () => (await session.list<{ bot: number; channel: string; status: string }>("bot-channels")).find(item => item.bot === bot.id && item.channel === "website")?.status).toBe("active");
  await card("Сайт").getByRole("switch").click();
  await expect.poll(async () => (await session.list<{ bot: number; channel: string; status: string }>("bot-channels")).find(item => item.bot === bot.id && item.channel === "website")?.status).toBe("paused");
  await card("Сайт").getByRole("switch").click();
  await expect.poll(async () => (await session.list<{ bot: number; channel: string; status: string }>("bot-channels")).find(item => item.bot === bot.id && item.channel === "website")?.status).toBe("active");
  await card("Telegram").getByRole("button", { name: "Подключить", exact: true }).click();
  await dialog.getByLabel("Ключ бота", { exact: true }).fill("short");
  const connectTelegram = dialog.getByRole("button", { name: "Подключить", exact: true });
  await expect(connectTelegram).toBeDisabled();
  await dialog.getByLabel("Ключ бота", { exact: true }).fill("00000000:synthetic-audit-token");
  await connectTelegram.click();
  await expect(dialog.getByText("Ключ сохранён приватно. Вставьте новый только для замены.", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Ключ бота", { exact: true })).toHaveValue("");
  await expect(dialog.getByRole("link", { name: "Открыть сообщения", exact: true })).toHaveCount(0);
  await closeSetup.click();
  await card("WhatsApp Business Account").getByRole("button", { name: "Подключить", exact: true }).click();
  await dialog.getByRole("combobox", { name: /^Способ подключения / }).click();
  await page.getByRole("option", { name: "Сохранить WhatsApp Business App", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Номер в приложении WhatsApp Business", exact: true })).toBeVisible();
  await expect(dialog.getByText("Подключен", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("whatsapp-settings.png"), fullPage: true });
  await closeSetup.click();

  await card("Instagram").getByRole("button", { name: "Подключить", exact: true }).click();
  await dialog.getByRole("button", { name: "Ручная настройка", exact: true }).click();
  const values = [["ID аккаунта Instagram", "178400000000"], ["ID страницы Facebook", "998877"], ["Instagram аккаунт", "synthetic_audit"]];
  for (const [label, value] of values) await dialog.getByLabel(label, { exact: true }).fill(value);
  const key = dialog.getByLabel("Ключ доступа", { exact: true });
  await expect(key).toHaveAttribute("type", "password");
  await key.fill("synthetic-only-audit-token");
  const saved = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/instagram-config/"));
  await dialog.getByRole("button", { name: /Сохранить/ }).click();
  expect((await saved).status()).toBe(200);
  await expect(key).toHaveValue("");
  await expect(dialog.getByText("Требуется настройка", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Подключен", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Открыть сообщения", exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("instagram-settings.png"), fullPage: true });
  await closeSetup.click();
  const stored = await session.list<{ bot: number; config_json: Record<string, unknown> }>("bot-channels");
  expect(JSON.stringify(stored.filter(item => item.bot === bot.id))).not.toContain("synthetic-only-audit-token");
});
