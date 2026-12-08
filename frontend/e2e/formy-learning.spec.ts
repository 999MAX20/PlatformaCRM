import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";

const path = process.env.FORMY_PILOT_FIXTURE;
const learning = (page: Page) => page.getByRole("region", { name: "Обучение", exact: true });
const launch = (page: Page) => page.locator("[data-app-header]").getByRole("button", { name: "Formy", exact: true });

async function signIn(page: Page, email: string) {
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  return crmSession(page, email);
}

async function ask(page: Page, phrase: string) {
  const pet = page.locator(".formy-dock").getByRole("button", { name: "Formy", exact: true });
  if (!(await pet.isVisible())) await page.locator("header").getByRole("button", { name: "Formy", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Formy", exact: true });
  const input = panel.getByRole("textbox", { name: "Текст запроса" });
  if (!(await input.isVisible())) {
    await pet.click();
    await page.locator(".formy-dock-toolbar").getByRole("button", { name: "Текст запроса", exact: true }).click();
  }
  await input.fill(phrase);
  await panel.getByRole("button", { name: "Отправить", exact: true }).click();
  return panel;
}

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1" || !path, "Requires an isolated Formy CRM database"));
const fixture = () => JSON.parse(readFileSync(path!, "utf8")) as { owner: string; doctor: string; task: number; overdue: number };

for (const [role, width] of [["owner", 1440], ["doctor", 390]] as const) {
  test(`learning is disabled for the ${role}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const progressRequests: string[] = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/onboarding/formy-progress/") {
        progressRequests.push(request.method());
      }
    });
    await signIn(page, fixture()[role]);
    await page.goto("/app/dashboard");
    const button = page.locator("[data-app-header]").getByRole("button", { name: "Обучение", exact: true });
    await expect(button).toBeVisible();
    await expect(button).toBeDisabled();
    const bounds = (await button.boundingBox())!;
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(learning(page)).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Добро пожаловать в PlatformaCRM" })).toHaveCount(0);
    await expect(page.getByTestId("dental-learning-schedule")).toHaveCount(0);
    await expect(launch(page)).toBeEnabled();
    await page.screenshot({ path: info.outputPath("disabled-learning.png") });

    if (role === "owner") {
      await page.goto("/app/appointments?create=1&learn=1");
      const dialog = page.getByRole("dialog", { name: "Создать приём", exact: true });
      await expect(dialog.getByTestId("appointment-form")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Обучение", exact: true })).toHaveCount(0);
      await expect(dialog.locator("[data-formy-booking-host]")).toHaveCount(0);
      await expect(learning(page)).toHaveCount(0);
    }
    expect(progressRequests).toEqual([]);
  });
}

test("task lists, reminder editor and explicit completion", async ({ page }) => {
  const data = fixture();
  const session = await signIn(page, data.owner);
  await page.goto("/app/dashboard");
  const panel = await ask(page, "Покажи мои задачи на сегодня");
  await expect(panel.getByRole("link", { name: "Formy today" })).toBeVisible();
  await ask(page, "Покажи просроченные задачи");
  await expect(panel.getByRole("link", { name: "Formy overdue" })).toBeVisible();
  await ask(page, "Создай напоминание");
  const editor = page.getByTestId("task-editor");
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("Напоминание", { exact: true })).toBeVisible();
  await expect(editor.getByLabel("Напоминание", { exact: true })).toHaveValue("");
  await page.goto("/app/tasks/" + data.task);
  await ask(page, "Измени срок этой задачи");
  await expect(editor).toBeVisible();
  await expect(editor.getByText("Срок", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await ask(page, "Заверши эту задачу");
  const confirm = page.getByRole("dialog", { name: "Завершить", exact: true });
  await expect(confirm).toContainText("Formy today");
  expect((await session.read("tasks/" + data.task)).status).toBe("open");
  await confirm.getByRole("button", { name: "Завершить", exact: true }).click();
  await expect.poll(async () => (await session.read("tasks/" + data.task)).status).toBe("done");
  await page.goto("/app/tasks/" + data.overdue);
  await ask(page, "Отмени эту задачу");
  const cancel = page.getByRole("dialog", { name: "Отменить задачу", exact: true });
  await expect(cancel).toBeVisible();
  expect((await session.read("tasks/" + data.overdue)).status).toBe("open");
  await cancel.getByRole("textbox", { name: "Причина отмены" }).fill("Synthetic cancellation");
  await cancel.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect.poll(async () => (await session.read("tasks/" + data.overdue)).status).toBe("cancelled");
});

test("Formy answers how to create a booking and opens help", async ({ page }) => {
  await signIn(page, fixture().owner);
  await page.goto("/app/dashboard");
  const panel = await ask(page, "Как создать приём?");
  await expect(panel).toContainText("Выберите филиал, услугу, врача и свободное время");
  await panel.getByRole("button", { name: "Показать на экране" }).click();
  await expect(page.getByTestId("appointment-form")).toBeVisible();
  await expect(learning(page)).toHaveCount(0);
});
