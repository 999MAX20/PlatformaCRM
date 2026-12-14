import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";

const file = process.env.BOOKING_FOOTER_FIXTURE;
const fixture = file ? JSON.parse(readFileSync(file, "utf8")) as {
  email: string;
  reader: string;
  date: string;
  appointment: number;
  legacy: number;
} : null;
test.beforeEach(() => {
  test.skip(!fixture || process.env.ZANI_QUALITY_GATE !== "1", "Requires an isolated dental booking fixture");
});

test("saves in place or exits from the bottom row and protects unsaved edits", async ({ page }, info) => {
  const { email, date, appointment, legacy } = fixture!;
  const savedNote = `Заметка после сохранения: ${info.project.name}`;
  const exitNote = `Заметка после выхода: ${info.project.name}`;
  await crmSession(page, email);
  await page.goto(`/app/dashboard?date=${date}`);
  const card = page.locator(`[data-appointment-id="${appointment}"]`);
  await card.click();
  const modal = page.getByTestId("calendar-appointment-dialog");
  const footer = modal.getByTestId("booking-saved-footer");
  const cancel = footer.getByRole("button", { name: "Отмена", exact: true });
  const save = footer.getByRole("button", { name: "Сохранить", exact: true });
  const saveExit = footer.getByRole("button", { name: "Сохранить и выйти", exact: true });
  const notes = modal.getByRole("textbox", { name: "Заметка к записи" });
  const created = footer.getByTestId("booking-created-summary");
  await expect(created).toContainText("7 дек. 2026");
  await expect(created).toContainText("12:51:44");
  await expect(created).toContainText("Демо Автор записи");
  await expect(save).toBeDisabled();
  const compact = (await page.viewportSize())!.width < 880;
  const more = footer.getByRole("button", { name: "Другие действия", exact: true });
  if (compact) {
    await footer.getByRole("button", { name: "О записи", exact: true }).click();
    await expect(created.getByText("Демо Автор записи", { exact: true }).filter({ visible: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await more.click();
  }
  await expect(saveExit).toBeDisabled();
  if (compact) await page.keyboard.press("Escape");
  if (!compact) {
    const [left, middle, right] = (await Promise.all([cancel.boundingBox(), created.boundingBox(), saveExit.boundingBox()]))!;
    expect(left!.x + left!.width).toBeLessThan(middle!.x);
    expect(middle!.x + middle!.width).toBeLessThan(right!.x);
    expect(Math.abs(left!.y - right!.y)).toBeLessThan(1);
  }
  const footerFits = await footer.evaluate(element => element.scrollWidth <= element.clientWidth);
  expect(footerFits).toBe(true);
  await notes.fill(savedNote);
  await footer.screenshot({ path: info.outputPath("booking-footer.png") });
  const okSave = page.waitForResponse(response => response.request().method() === "PATCH" &&
    response.url().endsWith(`/api/appointments/${appointment}/`) && response.ok());
  await save.click();
  await okSave;
  await expect(modal).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(notes).toHaveValue(savedNote);

  await notes.fill("Эта правка отменена");
  await cancel.click();
  const discard = page.getByRole("dialog", { name: "Закрыть без сохранения?" });
  await discard.getByRole("button", { name: "Не сохранять" }).click();
  await expect(modal).toBeHidden();
  await card.click();
  await expect(notes).toHaveValue(savedNote);
  await notes.fill(exitNote);
  await page.route(`**/api/appointments/${appointment}/`, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    await route.fulfill({ status: 503, json: { detail: "Temporary test failure" } });
  });
  if (compact) await more.click();
  await saveExit.click();
  await expect(modal.getByRole("button", { name: "Повторить", exact: true })).toBeVisible();
  await expect(notes).toHaveValue(exitNote);
  await page.unroute(`**/api/appointments/${appointment}/`);
  if (compact) await more.click();
  await saveExit.click();
  await expect(modal).toBeHidden();
  await card.click();
  await expect(notes).toHaveValue(exitNote);
  await cancel.click();
  await page.locator(`[data-appointment-id="${legacy}"]`).click();
  await expect(created).toContainText("Автор не указан");
});

test("keeps the creation summary and close action for a reader", async ({ page }) => {
  const { reader, date, appointment } = fixture!;
  await crmSession(page, reader);
  await page.goto(`/app/dashboard?date=${date}`);
  await page.locator(`[data-appointment-id="${appointment}"]`).click();
  const footer = page.getByTestId("booking-saved-footer");
  await expect(footer.getByTestId("booking-created-summary")).toContainText("Демо Автор записи");
  await expect(footer.getByRole("button", { name: "Сохранить", exact: true })).toHaveCount(0);
  await expect(footer.getByRole("button", { name: "Сохранить и выйти", exact: true })).toHaveCount(0);
  await footer.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(footer).toHaveCount(0);
});
