import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

test("terminal buckets hide the inapplicable active-status filter", async ({ page }, info) => {
  const session = await crmSession(page);
  const title = `QA029 ${info.project.name}`;
  const cancelled = await session.create<{ id: number }>("tasks", { title: `${title} cancelled`, assignee: session.userId, priority: "high" });
  await session.action(`tasks/${cancelled.id}/cancel`, { reason: "Synthetic QA cancellation" });
  await session.create("tasks", { title: `${title} open`, assignee: session.userId, priority: "high" });
  await page.goto(`/app/tasks?bucket=cancelled&priority=high&status=open&search=${encodeURIComponent(title)}`);
  const rows = page.getByTestId("task-row");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(`${title} cancelled`);
  await page.getByRole("button", { name: ru["taskWorkspace.filters"], exact: true }).click();
  const status = page.getByRole("combobox", { name: ru["taskWorkspace.allStatuses"], exact: true });
  await expect(status).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("qa029-cancelled-filter.png"), fullPage: true });
  await page.getByRole("button", { name: new RegExp(`^${ru["taskWorkspace.active"]}`) }).click();
  await expect(status).toContainText(ru["taskWorkspace.status.open"]);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(`${title} open`);
  await status.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: ru["taskWorkspace.status.waiting"], exact: true }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByText(ru["taskWorkspace.noResults"], { exact: true })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^${ru["taskWorkspace.done"]}`) }).click();
  await expect(status).toHaveCount(0);
});
