import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable QA fixtures required"));

test("inaccessible task shows unavailable feedback and preserves the session", async ({ page, browser }, info) => {
  const owner = await crmSession(page);
  const task = await owner.create<{ id: number }>("tasks", { title: "QA020 private owner task", assignee: owner.userId });
  const context = await browser.newContext({ ...info.project.use, baseURL: process.env.E2E_BASE_URL });
  try {
    const specialist = await context.newPage();
    await crmSession(specialist, "business_specialist@example.com");
    const responsePromise = specialist.waitForResponse(response => response.url().includes(`/api/tasks/${task.id}/`));
    await specialist.goto(`/app/tasks/${task.id}`);
    const response = await responsePromise;
    expect(response.status()).toBe(404);
    expect(await response.json()).toMatchObject({ code: "not_found", category: "not_found", errors: {} });
    const inspector = specialist.getByTestId("task-inspector");
    await expect(inspector.getByText(ru["fallback.title.notFound"], { exact: true })).toBeVisible();
    await expect(inspector.getByText(ru["actions.errorValidation"], { exact: true })).toHaveCount(0);
    await expect(inspector.getByText("QA020 private owner task", { exact: true })).toHaveCount(0);
    await expect(specialist.getByTestId("header-account-link")).toBeVisible();
    await inspector.getByRole("button", { name: ru["taskWorkspace.refresh"], exact: true }).click();
    await expect(inspector.getByText(ru["fallback.title.notFound"], { exact: true })).toBeVisible();
    await specialist.screenshot({ path: info.outputPath("qa020-unavailable.png"), fullPage: true });
    await page.goto(`/app/tasks/${task.id}`);
    await expect(page.getByTestId("task-inspector").getByRole("heading", { name: "QA020 private owner task", exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});
