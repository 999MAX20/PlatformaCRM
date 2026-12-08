import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";
import { en } from "../src/lib/i18n/en";
import { kk } from "../src/lib/i18n/kk";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

for (const [language, messages] of [["ru", ru], ["en", en], ["kk", kk]] as const) test(`client history uses localized event labels ${language}`, async ({ page }, info) => {
  const session = await crmSession(page);
  const client = await session.create<{ id: number }>("clients", { full_name: `QA003 ${Date.now()}` });
  await page.evaluate(language => localStorage.setItem("ai_smb_language", language), language);
  await page.goto(`/app/clients/${client.id}?tab=timeline`);
  const history = page.getByRole("tabpanel", { name: messages["tasks.history"], exact: true });
  await expect(history).toBeVisible();
  await page.screenshot({ path: info.outputPath("qa003-client-history.png"), animations: "disabled" });
  await expect(history.getByText("client_created", { exact: true })).toHaveCount(0);
  await expect(history).toContainText(messages["timeline.eventType.client_created"]);
  if (language !== "ru") await expect(history).not.toContainText(ru["timeline.eventType.client_created"]);
});

test("task history uses selected language after completion", async ({ page }, info) => {
  const session = await crmSession(page);
  const title = `QA003 task ${Date.now()}`;
  const task = await session.create<{ id: number }>("tasks", { title, assignee: session.userId });
  await session.action(`tasks/${task.id}/complete`);
  await page.evaluate(() => localStorage.setItem("ai_smb_language", "en"));
  await page.goto(`/app/tasks/${task.id}`);
  const inspector = page.getByTestId("task-inspector");
  await expect(inspector.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await inspector.getByRole("tab", { name: en["taskWorkspace.history"], exact: true }).click();
  await expect(inspector.locator("article").first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("qa003-task-history-en.png"), animations: "disabled" });
  await expect(inspector).toContainText(en["timeline.eventType.task_completed"]);
  await expect(inspector).not.toContainText("Р вЂ”Р В°Р Т‘Р В°РЎвЂЎР В° Р В·Р В°Р С”РЎР‚РЎвЂ№РЎвЂљР В°:");
});

test("completed task leaves the client active list on return without reload", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop navigation evidence; no layout change");
  const session = await crmSession(page);
  const client = await session.create<{ id: number; full_name: string }>("clients", { full_name: `QA028 ${Date.now()}` });
  const title = `QA028 task ${Date.now()}`;
  const task = await session.create<{ id: number }>("tasks", { title, client: client.id, assignee: session.userId });
  await page.goto(`/app/clients/${client.id}?tab=tasks`);
  await expect(page.getByRole("tabpanel", { name: ru["nav.tasks"], exact: true })).toContainText(title);
  await page.locator('a[href="/app/tasks"]').first().click();
  await page.getByTestId("task-row").filter({ hasText: title }).click();
  const inspector = page.getByTestId("task-inspector");
  await inspector.getByRole("button", { name: ru["taskWorkspace.complete"], exact: true }).click();
  await expect.poll(async () => (await session.read(`tasks/${task.id}`)).status).toBe("done");
  await inspector.getByRole("link").filter({ hasText: client.full_name }).click();
  await expect(page.getByTestId("client-reference-page")).toBeVisible();
  await page.locator("details.client-more > summary").click();
  await page.getByRole("button", { name: ru["nav.tasks"], exact: true }).click();
  const tasks = page.getByRole("tabpanel", { name: ru["nav.tasks"], exact: true });
  await expect(tasks).not.toContainText(title);
  await expect(tasks).toContainText(ru["clients.noActiveTasks"]);
  await page.screenshot({ path: info.outputPath("qa028-client-return.png"), animations: "disabled" });
});
