import { expect, type Page } from "@playwright/test";

export async function withCrmConfirmation(page: Page, decision: "accept" | "dismiss", trigger: () => Promise<unknown>) {
  await trigger();
  const dialog = page.getByTestId("action-confirm");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId(decision === "accept" ? "action-confirm-accept" : "action-confirm-cancel").click();
  await expect(dialog).toHaveCount(0);
}
