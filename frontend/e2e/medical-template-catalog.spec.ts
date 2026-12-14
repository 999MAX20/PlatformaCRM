import { test, expect, type Page, type Locator } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";
import { setTemplateLanguage } from "./support/template-language";
import { withCrmConfirmation } from "./crm-confirm";

requireIsolatedEnvironment();
test.use({ actionTimeout: 15_000 });
test.setTimeout(165_000);
const catalog = "/app/settings?templates=library#medical-templates";
const head = "medical-template-head@example.test";
const doctor = "medical-role-doctor@example.test";
const base = "/api/medical/document-templates/";
const button = (part: Locator, name: string) => part.getByRole("button", { name, exact: true });
const row = (workspace: Locator, title: string) => workspace.getByRole("listitem").filter({ has: workspace.page().getByText(title, { exact: true }) });
async function login(page: Page, language = "ru", email = head) {
  await page.addInitScript(value => localStorage.setItem("ai_smb_language", value), language);
  await page.goto("/login");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  const auth = page.waitForResponse(response => response.url().endsWith("/api/auth/token/") && response.request().method() === "POST");
  await page.locator('form button[type="submit"]').click();
  const token = (await (await auth).json()).access as string;
  await expect(page).toHaveURL(/\/app\//);
  await setTemplateLanguage(page, token, language);
  await page.goto(catalog);
  const workspace = page.getByTestId("medical-template-workspace");
  await expect(workspace).toBeVisible();
  return { workspace, dialog: page.getByRole("dialog"), token };
}

async function checkView(page: Page, selector: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const { violations } = await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
}

test("clinic catalog: choose language, save one draft, filter, copy, archive with reason, restore", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  const { workspace, dialog } = await login(page);
  const find = workspace.getByRole("searchbox", { name: ru["medical.catalog.search"] });
  await expect(workspace.getByRole("listitem")).toHaveCount(21);
  await page.screenshot({ path: info.outputPath("library.png") });
  await checkView(page, '[data-testid="medical-template-workspace"]');
  await find.fill("Несуществующий документ");
  await expect(workspace.getByText(ru["medical.templates.noMatches"])).toBeVisible();
  await button(workspace, ru["medical.templates.resetSearch"]).click();
  await workspace.getByRole("combobox", { name: ru["medical.templates.category"] }).click();
  await workspace.getByRole("option", { name: ru["medical.catalog.group.questionnaire"], exact: true }).click();
  await expect(workspace.getByRole("listitem")).toHaveCount(2);
  await workspace.getByRole("combobox", { name: ru["medical.templates.language"] }).click();
  await workspace.getByRole("option", { name: ru["language.kk"], exact: true }).click();
  await find.fill("ребёнка");
  const entry = row(workspace, kk["medical.catalog.name.history_child"]);
  await button(entry, ru["medical.catalog.preview"]).click();
  await expect(dialog).toContainText(kk["medical.catalog.section.authority"]);
  await expect(dialog).toContainText("{{patient.full_name}}");
  await dialog.screenshot({ path: info.outputPath("child-preview.png") });
  await checkView(page, '[role="dialog"]');
  await button(dialog, ru["medical.catalog.createCommon"]).click();
  const title = "Баланың сауалнамасы · Алғашқы қабылдау";
  await dialog.getByLabel(ru["medical.templates.title"], { exact: true }).fill(title);
  await expect(dialog.getByRole("combobox", { name: ru["medical.templates.language"] })).toBeDisabled();
  const body = dialog.getByLabel(ru["medical.templates.text"], { exact: true });
  await expect(body).toHaveValue(/\{\{patient.date_of_birth\}\}/);
  const original = await body.inputValue();
  await body.fill("  ");
  await expect(button(dialog, ru["common.save"])).toBeDisabled();
  await body.fill(original);
  const service = "Synthetic classification service 25";
  await button(dialog, ru["medical.templates.selectServices"]).click();
  await button(dialog, service).click();
  const submitted = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(base + "common/"));
  await button(dialog, ru["common.save"]).click();
  const result = await submitted;
  expect(result.status()).toBe(201);
  expect(result.request().postDataJSON().library_source).toEqual({ code: "history_child", language: "kk", revision: 1 });
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/templates=common#medical-templates/);
  await page.reload();
  const saved = row(workspace, title);
  await expect(saved).toContainText(ru["medical.templates.state.draft"]);
  await expect(saved).toContainText(service);
  await button(workspace, ru["medical.catalog.chooseService"]).click();
  await button(workspace, service).click();
  const search = workspace.getByRole("form", { name: ru["medical.templates.search"] });
  await search.getByRole("combobox", { name: ru["medical.catalog.status"] }).click();
  await search.getByRole("option", { name: ru["medical.templates.state.approved"], exact: true }).click();
  await button(search, ru["medical.templates.search"]).click();
  await expect(workspace.getByText(ru["medical.templates.noMatches"])).toBeVisible();
  await search.getByRole("combobox", { name: ru["medical.catalog.status"] }).click();
  await search.getByRole("option", { name: ru["medical.templates.state.draft"], exact: true }).click();
  await button(search, ru["medical.templates.search"]).click();
  await saved.getByRole("button").click();
  await expect(dialog).toContainText(ru["medical.catalog.source"]);
  await expect(dialog).toContainText(kk["medical.catalog.section.representative"]);
  await button(dialog, ru["medical.catalog.copy"]).click();
  await expect(body).toHaveValue(original);
  const copy = ru["medical.catalog.copyTitle"].replace("{title}", title);
  await button(dialog, ru["common.save"]).click();
  await expect(row(workspace, copy)).toContainText(ru["medical.templates.state.draft"]);
  await expect(search.getByLabel(ru["medical.templates.searchText"])).toHaveValue("");
  await saved.getByRole("button").click();
  await button(dialog, ru["medical.catalog.archiveAction"]).click();
  const reason = dialog.getByLabel(ru["medical.templates.availabilityReason"]);
  await expect(button(dialog, ru["medical.catalog.archiveAction"])).toBeDisabled();
  await reason.fill("Обновление анкеты");
  await button(dialog, ru["medical.catalog.archiveAction"]).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(workspace, copy)).toBeVisible();
  await expect(saved).toHaveCount(0);
  await button(workspace, ru["medical.catalog.archive"]).click();
  await saved.getByRole("button").click();
  await expect(button(dialog, ru["medical.templates.submit"])).toHaveCount(0);
  await button(dialog, ru["medical.catalog.restore"]).click();
  await expect(dialog).toContainText("Обновление анкеты");
  await reason.fill("Согласован новый порядок проверки");
  await button(dialog, ru["medical.catalog.restore"]).click();
  await expect(dialog).toHaveCount(0);
  await expect(saved).toHaveCount(0);
  await button(workspace, ru["medical.templates.common"]).click();
  await expect(saved).toContainText(ru["medical.templates.state.draft"]);
  await expect(row(workspace, copy)).toBeVisible();
  await page.screenshot({ path: info.outputPath("clinic.png") });
  await checkView(page, '[data-testid="medical-template-workspace"]');
});

async function prepareClinicVersions(author: Page, title: string) {
  const { token } = await login(author);
  const post = async (path: string, data: object) => {
    const result = await author.request.post(process.env.E2E_API_BASE_URL + base + path,
      { headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": crypto.randomUUID() }, data: { business_id: 1, ...data } });
    expect(result.ok()).toBe(true);
    return result.json();
  };
  const created = await post("common/", { title, text: "Контакты для вопросов" });
  await post(`common/versions/${created.version_id}/submit/`, {});
  await post(`versions/${created.version_id}/decision/`, { decision: "approved" });
  const draft = `Изменения • ${title}`;
  await post(`common/${created.id}/draft/`, { expected_revision: 1, title: draft, text: "Следующая редакция" });
  await author.goto("/app/settings?templates=common#medical-templates");
  const newer = row(author.getByTestId("medical-template-workspace"), draft);
  await expect(newer).toContainText(ru["medical.catalog.available"].replace("{revision}", "1"));
  await expect(newer).toContainText(ru["medical.templates.version"].replace("{revision}", "2"));
  await author.close();
  return draft;
}

test("clinic director gets the current management catalog and can start from a consent without publishing it", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", req => {
    if (req.url().includes(base) && req.method() !== "GET") writes.push(req.method());
  });
  const { workspace, dialog, token } = await login(page, "ru", "medical-role-owner@example.test");
  // Dashboard prefetches can be cancelled when navigating to the catalog.
  const permissions = await page.request.get(process.env.E2E_API_BASE_URL + base + "workspace-access/", {
    params: { business_id: 1, catalog: true }, headers: { Authorization: `Bearer ${token}` },
  });
  expect(permissions.ok()).toBeTruthy();
  expect(await permissions.json()).toMatchObject({
    kind: "head", actions: { view: true, create: true, update: true, approve: true },
  });
  await expect(workspace.getByRole("listitem")).toHaveCount(21);
  for (const label of [ru["medical.templates.personal"], ru["medical.catalog.archive"], ru["medical.templates.queue"],
    ru["medical.templates.availability"], ru["medical.rules.title"]]) await expect(button(workspace, label)).toBeVisible();
  await workspace.locator('[data-focus-return-id="library-caries_consent"]').click();
  await expect(dialog.getByTestId("template-sheet")).toContainText("{{clinical.care_plan}}");
  await button(dialog, ru["medical.catalog.createCommon"]).click();
  await expect(dialog.getByLabel(ru["medical.templates.title"], { exact: true }))
    .toHaveValue(ru["medical.templateStarters.consent"] + " — " + ru["medical.templateStarters.caries"]);
  await expect(button(dialog, ru["common.save"])).toBeEnabled();
  expect(writes).toEqual([]);
});

test("legacy owner UI with read-only access response shows only current approved clinic versions", async ({ page, browser }) => {
  // The current director is a head (tested against the real server above). Only the
  // old UI capability response is simulated. Catalog and version reads still hit Django.
  await page.route("**/api/medical/document-templates/workspace-access/**", async route => {
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    await route.fulfill({ response, json: { ...await response.json(), kind: "owner", member_id: null,
      actions: { view: true, create: false, update: false, approve: false } } });
  });
  const title = "Памятка перед консультацией";
  const draft = await prepareClinicVersions(await browser.newPage(), title);
  const requests: string[] = [];
  const failures: string[] = [];
  page.on("request", request => {
    if (request.url().includes(base)) requests.push(request.method() + " " + new URL(request.url()).pathname.slice(base.length));
  });
  page.on("response", response => {
    if (response.url().includes(base) && response.status() >= 400) failures.push(new URL(response.url()).pathname);
  });
  const { workspace, dialog } = await login(page, "ru", "medical-role-owner@example.test");
  await expect(workspace.getByRole("listitem")).toHaveCount(21);
  await expect(workspace).toContainText(ru["medical.catalog.readHelp"]);
  for (const label of [ru["medical.templates.personal"], ru["medical.catalog.archive"], ru["medical.templates.queue"],
    ru["medical.templates.availability"], ru["medical.rules.title"]]) await expect(button(workspace, label)).toHaveCount(0);
  await button(row(workspace, ru["medical.catalog.name.aftercare"]), ru["medical.catalog.preview"]).click();
  await expect(dialog).toContainText("{{patient.full_name}}");
  await expect(button(dialog, ru["medical.catalog.createPersonal"])).toHaveCount(0);
  await expect(button(dialog, ru["medical.catalog.createCommon"])).toHaveCount(0);
  await page.keyboard.press("Escape");
  await button(workspace, ru["medical.templates.common"]).click();
  await expect(row(workspace, title)).toContainText(ru["medical.templates.version"].replace("{revision}", "1"));
  await expect(workspace).not.toContainText(draft);
  await expect(button(workspace, ru["medical.templates.commonCreate"])).toHaveCount(0);
  await workspace.getByLabel(ru["medical.templates.searchText"], { exact: true }).fill(title);
  await button(workspace, ru["medical.templates.search"]).click();
  await row(workspace, title).getByRole("button").click();
  await expect(dialog).toContainText("Контакты для вопросов");
  await expect(dialog).not.toContainText("Следующая редакция");
  for (const label of [ru["medical.templates.edit"], ru["medical.templates.newVersion"], ru["medical.catalog.copy"],
    ru["medical.catalog.archiveAction"], ru["medical.templates.submit"]]) await expect(button(dialog, label)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await checkView(page, '[data-testid="medical-template-workspace"]');
  for (const url of ["/app/settings#medical-templates", "/app/settings?templates=archive#medical-templates"]) {
    await page.goto(url);
    await expect(page).toHaveURL(/templates=library#medical-templates$/);
    await expect(workspace.getByRole("listitem")).toHaveCount(21);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/settings?templates=library&templateRef=058#medical-templates");
  await expect(dialog).toContainText(ru["medical.catalog.recordRoute"]);
  await expect(dialog.getByRole("link")).toHaveAttribute("href", "https://adilet.zan.kz/rus/docs/V2000021579");
  await checkView(page, '[role="dialog"]');
  expect(failures).toEqual([]);
  expect(requests.filter(request => !/^GET (workspace-access|library|approved(?:\/versions\/\d+)?)\/$/.test(request))).toEqual([]);
});

test("doctor sees the approved clinic version only and creates a personal draft without management rights", async ({ page, browser }) => {
  const title = "Памятка на первом приёме";
  const draft = await prepareClinicVersions(await browser.newPage(), title);
  const responses: number[] = [];
  page.on("response", response => { if (response.url().includes(base)) responses.push(response.status()); });
  const { workspace, dialog } = await login(page, "ru", doctor);
  await expect(button(workspace, ru["medical.catalog.archive"])).toHaveCount(0);
  await button(workspace, ru["medical.templates.common"]).click();
  await row(workspace, title).getByRole("button").click();
  await expect(dialog).toContainText("Контакты для вопросов");
  await expect(workspace).not.toContainText(draft);
  for (const name of [ru["medical.templates.edit"], ru["medical.catalog.copy"], ru["medical.catalog.archiveAction"], ru["medical.templates.submit"]]) {
    await expect(button(dialog, name)).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
  await button(workspace, ru["medical.catalog.library"]).click();
  await button(row(workspace, ru["medical.catalog.name.aftercare"]), ru["medical.catalog.preview"]).click();
  await expect(button(dialog, ru["medical.catalog.createCommon"])).toHaveCount(0);
  await button(dialog, ru["medical.catalog.createPersonal"]).click();
  const body = dialog.getByLabel(ru["medical.templates.text"], { exact: true });
  await expect(body).toHaveValue(/\{\{clinical.recommendations\}\}/);
  await withCrmConfirmation(page, "dismiss", () => page.keyboard.press("Escape"));
  await expect(body).toHaveValue(/\{\{clinical.recommendations\}\}/);
  await button(dialog, ru["common.save"]).click();
  const personal = row(workspace, ru["medical.catalog.name.aftercare"]);
  await expect(personal).toContainText(ru["medical.templates.state.draft"]);
  await expect(personal).toContainText(ru["medical.catalog.mine"]);
  await workspace.getByRole("combobox", { name: ru["medical.catalog.branch"] }).click();
  await workspace.getByRole("option", { name: "First", exact: true }).click();
  await button(workspace, ru["medical.templates.search"]).click();
  await expect(workspace.getByText(ru["medical.catalog.branchHelp"])).toBeVisible();
  await expect(personal).toHaveCount(0);
  await button(workspace, ru["medical.templates.resetSearch"]).click();
  await expect(personal).toHaveCount(1);
  await page.reload();
  await personal.getByRole("button").click();
  await expect(dialog).toContainText("{{clinical.recommendations}}");
  await expect(dialog).toContainText(ru["medical.catalog.source"]);
  expect(responses.every(status => status < 400)).toBe(true);
});

for (const [language, t, width] of [["ru", ru, 1440], ["kk", kk, 390], ["en", en, 390]] as const) {
  test(`localized catalog ${language} ${width} previews every entry, protects references, recovers from failure`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    let offline = true;
    await page.route("**/api/medical/document-templates/library/**", route =>
      offline ? route.fulfill({ status: 503, json: {} }) : route.continue());
    const { workspace, dialog } = await login(page, language);
    await expect(button(workspace, t["common.retry"])).toBeVisible();
    offline = false;
    await button(workspace, t["common.retry"]).click();
    const rows = workspace.getByRole("listitem");
    await expect(rows).toHaveCount(21);
    await page.screenshot({ path: info.outputPath("catalog-" + language + ".png") });
    await checkView(page, '[data-testid="medical-template-workspace"]');
    const find = workspace.getByRole("searchbox", { name: t["medical.catalog.search"] });
    await find.fill(language === "kk" ? ru["medical.catalog.name.history_adult"] : kk["medical.catalog.name.history_adult"]);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText([t["medical.catalog.name.history_adult"]]);
    await find.fill("057");
    await expect(rows).toHaveCount(0);
    await expect(workspace.getByText(t["medical.templates.noMatches"])).toBeVisible();
    await find.fill("dental_form_058");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText([t["medical.catalog.name.dental_form_058"]]);
    await find.fill("");
    if (width === 390) {
      const filters = workspace.getByRole("button", { name: new RegExp("^" + t["medical.catalog.filters"]) });
      await expect(filters).toHaveAttribute("aria-expanded", "false");
      await expect(workspace.getByRole("combobox", { name: t["medical.catalog.stage"] })).toBeHidden();
      await filters.click();
      await expect(filters).toHaveAttribute("aria-expanded", "true");
    }
    await workspace.getByRole("combobox", { name: t["medical.catalog.stage"] }).click();
    await workspace.getByRole("option", { name: t["medical.catalog.stage.invasive"], exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText([t["medical.catalog.name.invasive_consent"]]);
    await button(workspace, t["medical.templates.resetSearch"]).click();
    await expect(rows).toHaveCount(21);
    const scopes = new Set<string>();
    for (const item of await rows.all()) {
      const trigger = item.getByRole("button");
      await trigger.click();
      await expect(dialog).toBeVisible();
      await expect(dialog).not.toContainText("medical.");
      const id = await trigger.getAttribute("data-focus-return-id");
      if (["library-invasive_consent", "library-dental_form_058"].includes(id!)) {
        await expect(dialog.getByRole("link", { name: t["medical.catalog.referenceLink"] })).toHaveAttribute("href", /^https:\/\/adilet\.zan\.kz\//);
        await expect(button(dialog, t["medical.catalog.createCommon"])).toHaveCount(0);
        await expect(button(dialog, t["medical.catalog.createPersonal"])).toHaveCount(0);
        if (id === "library-dental_form_058") {
          await expect(page).toHaveURL(/templateRef=058#medical-templates$/);
          await expect(dialog).toContainText(t["medical.catalog.recordRoute"]);
          await expect(dialog).toContainText("175/2020");
          await dialog.screenshot({ path: info.outputPath("058-" + language + ".png") });
        }
      } else {
        await expect(button(dialog, t["medical.catalog.createCommon"])).toBeVisible();
        await expect(dialog).toContainText("{{patient.full_name}}");
        if (id?.endsWith("_consent")) {
          const sheet = dialog.getByTestId("template-sheet");
          const exam = id === "library-general_consent";
          await expect(sheet).toHaveAttribute("lang", language);
          await expect(sheet).toContainText("{{appointment.service}}");
          await expect(sheet.locator("h4")).toHaveCount(exam ? 10 : 11);
          scopes.add(await sheet.locator("h4").nth(exam ? 0 : 1).innerText());
          await expect(sheet).toContainText({ ru: "Право на выбор", kk: "Таңдау құқығы", en: "Making a choice" }[language]);
          await button(dialog, t["medical.editor.adult"]).click();
          await expect(sheet).toContainText(t["medical.editor.sample.patient"]);
          await expect(sheet).not.toContainText("{{");
          await expect(sheet).not.toContainText("medical.");
          if (exam) await expect(sheet).not.toContainText("[FDI:");
          if (id === "library-caries_consent") {
            await expect(sheet).toContainText("[FDI: 16]");
            await button(dialog, t["medical.editor.child"]).click();
            await expect(sheet).toContainText("[FDI: 54]");
            await checkView(page, '[role="dialog"]');
          }
        }
      }
      await expect.poll(() => dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    expect(scopes.size).toBe(11);
    await page.goto("/app/settings?templates=library&templateRef=057#medical-templates");
    await expect(rows).toHaveCount(21);
    await expect(dialog).toHaveCount(0);
    await expect(workspace.locator('a[href*="form-057"]')).toHaveCount(0);
    await page.goto("/app/settings?templates=library&templateRef=058#medical-templates");
    await expect(dialog).toContainText(t["medical.catalog.name.dental_form_058"]);
    await expect(dialog.getByRole("link")).toHaveAttribute("href", /V2000021579$/);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/templates=library#medical-templates$/);
    if (width === 390) {
      await button(workspace, t["medical.templates.personal"]).click();
      await button(workspace, t["medical.catalog.filters"]).click();
      const status = workspace.getByRole("combobox", { name: t["medical.catalog.status"] });
      await status.click();
      await workspace.getByRole("option", { name: t["medical.templates.state.draft"], exact: true }).click();
      await button(workspace, t["medical.templates.search"]).click();
      await expect(status).toContainText(t["medical.templates.state.draft"]);
      await button(workspace, t["medical.templates.resetSearch"]).click();
      await expect(status).toContainText(t["medical.templates.allStatuses"]);
    }
  });
}
