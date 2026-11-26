import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

test("watching state survives task reopen and reload", async ({ page }, info) => {
  const session = await crmSession(page);
  const task = await session.create<{ id: number }>("tasks", { title: `QA011 ${info.project.name}`, assignee: session.userId });
  await page.goto(`/app/tasks/${task.id}`);
  const actions = page.getByTestId("task-inspector").getByRole("button", { name: ru["taskWorkspace.actions"], exact: true });
  await actions.focus();
  await page.keyboard.press("Enter");
  const added = page.waitForResponse(response => response.url().endsWith(`/api/tasks/${task.id}/add-watcher/`) && response.request().method() === "POST");
  await page.getByRole("menuitem", { name: ru["taskWorkspace.watch"], exact: true }).click();
  expect((await added).status()).toBe(200);
  await expect(actions).toBeEnabled();
  await actions.click();
  const watching = page.getByRole("menuitem", { name: ru["taskWorkspace.watching"], exact: true });
  await expect(watching).toBeDisabled();
  await page.screenshot({ path: info.outputPath("qa011-watching.png"), fullPage: true });
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
  await page.goto("/app/tasks");
  await page.goto(`/app/tasks/${task.id}`);
  await actions.click();
  await expect(watching).toBeDisabled();
  await page.reload();
  await actions.click();
  await expect(watching).toBeDisabled();
  const stored = await session.read(`tasks/${task.id}`);
  expect(stored.watchers).toContain(session.userId);
});
