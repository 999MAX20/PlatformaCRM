import { expect, test, type Page } from "@playwright/test";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";
import { withCrmConfirmation } from "./crm-confirm";

test("clinical draft replacement and removal require explicit CRM confirmation", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  page.on("dialog", () => { throw new Error("Native confirmation must not open"); });
  await page.goto("/e2e/fixtures/confirm-behavior.html");
  const state = page.getByTestId("draft-json");
  const before = await state.textContent();
  const marker = page.getByRole("checkbox").first();
  await withCrmConfirmation(page, "dismiss", () => marker.click());
  await expect(state).toHaveText(before!);
  await expect(marker).not.toBeChecked();
  const remove = page.getByRole("button", { name: ru["medical.plan.removeStep"].replace("{number}", "1"), exact: true });
  await withCrmConfirmation(page, "dismiss", () => remove.click());
  await expect(state).toHaveText(before!);
  await withCrmConfirmation(page, "accept", () => remove.click());
  await expect(state).not.toContainText("Retained step");
  await withCrmConfirmation(page, "accept", () => marker.click());
  await expect(marker).toBeChecked();
  await expect(state).not.toContainText("Draft plan");
});

test("route confirmation keeps draft on cancellation and Escape under StrictMode", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto("/e2e/fixtures/confirm-behavior.html");
  const link = page.getByRole("link", { name: "Leave editor" });
  await withCrmConfirmation(page, "dismiss", () => link.click());
  await expect(page.getByTestId("draft-json")).toContainText("Retained step");
  await link.click();
  await expect(page.getByTestId("action-confirm")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("action-confirm")).toHaveCount(0);
  await expect(page.getByTestId("draft-json")).toContainText("Retained step");
  await link.click();
  await expect(page.getByTestId("action-confirm")).toBeVisible();
  await page.screenshot({ path: info.outputPath("crm-confirm-route.png"), animations: "disabled" });
  await page.getByTestId("action-confirm-accept").click();
  await expect(page.getByTestId("finished")).toBeVisible();
});

test("unmount cancels a pending confirmation without executing its action", async ({ page }) => {
  await page.goto("/e2e/fixtures/confirm-behavior.html");
  await page.getByTestId("lifetime-confirm").click();
  await expect(page.getByTestId("action-confirm")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("test:unmount-confirm-owner")));
  await expect(page.getByTestId("action-confirm")).toHaveCount(0);
  await expect(page.getByTestId("confirmed-actions")).toHaveText("0");
  await page.getByRole("link", { name: "Leave editor" }).click();
  await expect(page.getByTestId("action-confirm")).toBeVisible();
  await page.getByTestId("action-confirm-cancel").click();
  await expect(page.getByTestId("draft-json")).toContainText("Retained step");
});

async function open(page: Page, language = "ru") {
  await page.addInitScript(lang => localStorage.setItem("ai_smb_language", lang), language);
  await page.route("**/ready/", route => route.fulfill({ json: { status: "ok" } }));
  await page.goto("/e2e/fixtures/alert-recovery.html");
  await expect(page.getByTestId("draft")).toBeVisible();
}

for (const [language, dictionary] of [["ru", ru], ["kk", kk], ["en", en]] as const) {
  test(`purchase discard preserves draft until confirmed ${language}`, async ({ page }, info) => {
    await page.setViewportSize({ width: language === "ru" ? 1440 : 390, height: 900 });
    await page.addInitScript(lang => localStorage.setItem("ai_smb_language", lang), language);
    page.on("dialog", () => { throw new Error("Native confirmation must not open"); });
    await page.route("**/api/procurement/requests/context/**", route => route.fulfill({ json: { branches: [{ id: 1, name: "Test branch" }] } }));
    await page.goto("/e2e/fixtures/purchase-discard.html");
    const entry = page.locator("#purchase-create");
    await entry.click();
    const form = page.getByRole("dialog", { name: dictionary["procurement.create"], exact: true });
    const material = form.getByLabel(dictionary["procurement.material"], { exact: true });
    await material.fill("Draft material");
    const cancel = form.getByRole("button", { name: dictionary["common.cancel"], exact: true });
    await cancel.click();
    const confirm = page.getByTestId("action-confirm");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: dictionary["medical.clinical.continueEditing"], exact: true }).click();
    await expect(material).toHaveValue("Draft material");
    await expect(cancel).toBeFocused();
    await form.getByRole("button", { name: dictionary["common.close"], exact: true }).click();
    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(material).toHaveValue("Draft material");
    await page.keyboard.press("Escape");
    await expect(confirm).toBeVisible();
    await page.screenshot({ path: info.outputPath(`purchase-discard-${language}.png`), animations: "disabled" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await confirm.getByRole("button", { name: dictionary["actions.discardChanges"], exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(entry).toBeFocused();
    await entry.click();
    await expect(material).toHaveValue("");
    await cancel.click();
    await expect(form).toHaveCount(0);
    await entry.click();
    await material.fill("Draft material");
    await cancel.click();
    await confirm.getByRole("button", { name: dictionary["actions.discardChanges"], exact: true }).click();
    await expect(form).toHaveCount(0);
  });
}

test("purchase cannot close during save and conflict recovery retains draft until confirmed", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.route("**/api/procurement/requests/context/**", route => route.fulfill({ json: { branches: [{ id: 1, name: "Test branch" }] } }));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/procurement/requests/", async route => { await wait; await route.fulfill({ status: 409, json: { code: "conflict" } }); });
  await page.goto("/e2e/fixtures/purchase-discard.html");
  await page.locator("#purchase-create").click();
  const form = page.getByRole("dialog", { name: ru["procurement.create"], exact: true });
  const material = form.getByLabel(ru["procurement.material"], { exact: true });
  await material.fill("Pending draft");
  await form.getByLabel(ru["procurement.quantity"], { exact: true }).fill("2");
  try {
    await form.getByRole("button", { name: ru["procurement.submit"], exact: true }).click();
    await expect(material).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(form).toBeVisible();
    await expect(page.getByTestId("action-confirm")).toHaveCount(0);
    await form.getByRole("button", { name: ru["common.close"], exact: true }).click();
    await expect(form).toBeVisible();
  } finally { release(); }
  const reload = form.getByRole("button", { name: ru["medical.clinical.reload"], exact: true });
  await expect(reload).toBeVisible();
  await withCrmConfirmation(page, "dismiss", () => reload.click());
  await expect(material).toHaveValue("Pending draft");
  await withCrmConfirmation(page, "accept", () => reload.click());
  await expect(form).toHaveCount(0);
});

for (const [language, width] of [["ru", 1440], ["kk", 768], ["en", 320]] as const) {
  test(`transient recovery and compact denial ${language} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, language);
    const before = await page.getByTestId("anchor").boundingBox();
    await page.getByTestId("server").click();
    const notice = page.getByTestId("notification-host").getByTestId("inline-fallback");
    await expect(notice).toBeVisible();
    await expect.poll(async () => notice.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth;
    })).toBe(true);
    expect((await page.getByTestId("anchor").boundingBox())!.y).toBe(before!.y);
    expect(await notice.evaluate(node => (node as HTMLElement).offsetWidth)).toBeLessThanOrEqual(380);
    await page.screenshot({ path: info.outputPath(`transient-${language}.png`), animations: "disabled" });
    await notice.getByRole("button").focus();
    await page.keyboard.press("Enter");
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("reads")).toHaveText("1");
    await expect(page.getByTestId("draft")).toHaveValue("Preserved input");
    await page.getByTestId("denied").click();
    const denial = page.getByTestId("permission-fallback");
    await expect(denial).toBeVisible();
    expect(await denial.evaluate(node => node.closest('[data-testid="notification-host"]') === null)).toBe(true);
    expect((await denial.boundingBox())!.width).toBeLessThanOrEqual(380);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`denial-${language}.png`), animations: "disabled" });
  });
}

test("one network notice, recovery reads and no displaced content", async ({ page, context }, info) => {
  await open(page);
  await context.setOffline(true);
  await page.getByTestId("network").click();
  await expect(page.getByTestId("connectivity-banner")).toBeVisible();
  await expect(page.getByTestId("inline-fallback")).toHaveCount(0);
  await page.getByTestId("legacy").click();
  await expect(page.getByTestId("inline-fallback")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("single-network.png") });
  await context.setOffline(false);
  await expect(page.getByTestId("connectivity-banner")).toHaveCount(0);
  await expect(page.getByTestId("reads")).toHaveText("1");
  await expect(page.getByTestId("inline-fallback")).toHaveCount(0);
});

test("expired session notice is in the host and login input remains usable", async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem("ai_smb_language", "ru");
    sessionStorage.setItem("zani:session-expired", "1");
    sessionStorage.setItem("zani:session-expired-return-to", "/app/appointments/197");
  });
  await page.route(url => url.pathname.startsWith("/api/"), route => route.fulfill({
    status: route.request().url().includes("csrf") ? 200 : 401,
    json: route.request().url().includes("csrf") ? { csrf_token: "synthetic" } : { code: "authentication_required" },
  }));
  await page.route("https://accounts.google.com/**", route => route.abort());
  await page.goto("/login");
  const email = page.locator('input[name="email"]');
  await expect(email).toBeVisible();
  const notice = page.getByTestId("notification-host").getByTestId("session-expired-notice");
  await expect(notice).toBeVisible();
  await email.fill("example@example.test");
  await expect(email).toHaveValue("example@example.test");
  await page.screenshot({ path: info.outputPath("session-expired.png") });
  expect(await page.evaluate(() => sessionStorage.getItem("zani:session-expired-return-to"))).toBe("/app/appointments/197");
});

test("temporary cold auth failure has working retry and does not pretend the session expired", async ({ page }, info) => {
  let failed = true;
  await page.route(url => url.pathname.startsWith("/api/"), route => {
    if (route.request().url().includes("csrf")) return route.fulfill({ json: { csrf_token: "synthetic" } });
    return route.fulfill({ status: failed ? 503 : 401, json: { code: failed ? "temporary_service_failure" : "authentication_required", retryable: failed } });
  });
  await page.route("https://accounts.google.com/**", route => route.abort());
  await page.goto("/login");
  const notice = page.getByTestId("notification-host").getByTestId("session-recovery");
  await expect(notice).toBeVisible();
  await expect(page.getByTestId("session-expired-notice")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("session-startup-recovery.png") });
  failed = false;
  await notice.getByRole("button").click();
  await expect(page.locator('input[name="email"]')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("actual document workspace recovers its manual read after connection returns", async ({ page, context }) => {
  await open(page);
  let fail = true;
  let reads = 0;
  await page.route("**/api/medical/documents/?**", route => {
    reads++;
    return fail ? route.abort("failed") : route.fulfill({ json: { results: [{ document_id: 1, version_id: 1, revision: 1, encounter_id: 1, state: "draft", created_at: "2026-11-26T08:00:00Z", title: "Recovered document" }], next_before_id: null } });
  });
  await context.setOffline(true);
  await page.getByTestId("documents").click();
  await expect.poll(() => reads).toBeGreaterThan(0);
  await expect(page.getByTestId("inline-fallback")).toHaveCount(0);
  fail = false;
  await context.setOffline(false);
  await expect(page.getByTestId("medical-documents")).toContainText("Recovered document");
  await expect(page.getByTestId("inline-fallback")).toHaveCount(0);
});

test("cached lazy import failure can retry through a real document reload", async ({ page }, info) => {
  await open(page);
  await page.getByTestId("crash").click();
  await expect(page.getByTestId("route-error")).toBeVisible();
  await expect(page.getByTestId("shell")).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("module-recovered", "1"));
  await page.screenshot({ path: info.outputPath("route-recovery.png"), animations: "disabled" });
  await page.getByTestId("route-error").getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(page.getByTestId("draft")).toBeVisible();
  await page.getByTestId("crash").click();
  await expect(page.getByTestId("recovered")).toBeVisible();
});

test("root boundary recovers without router or notification providers", async ({ page }, info) => {
  await page.goto("/e2e/fixtures/alert-recovery.html?root");
  await page.getByTestId("root-crash").click();
  const notice = page.getByTestId("app-error-boundary");
  await expect(notice).toBeVisible();
  await expect(notice).not.toContainText("Synthetic root failure");
  await page.screenshot({ path: info.outputPath("root-recovery.png"), animations: "disabled" });
  await notice.getByRole("button").first().click();
  await expect(page.getByTestId("root-crash")).toBeVisible();
});

test("recovery and denial reflow with enlarged text and reduced motion", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  await open(page);
  await page.addStyleTag({ content: '.platforma-status-notice { font-size: 28px !important; line-height: 42px !important; } .platforma-notice-title, .platforma-notice-description { font-size: inherit !important; line-height: inherit !important; }' });
  await page.getByTestId("server").click();
  const details = page.getByTestId("notification-host").getByRole("button", { name: "Подробнее", exact: true });
  await expect(details).toBeVisible();
  await details.click();
  const dialog = page.getByTestId("notification-details");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("inline-fallback").getByRole("button").focus();
  await page.screenshot({ path: info.outputPath("enlarged-recovery.png"), animations: "disabled" });
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("reads")).toHaveText("1");
  await expect(dialog).toHaveCount(0);
  await page.getByTestId("denied").click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("enlarged-denial.png"), fullPage: true, animations: "disabled" });
});

test("route home leaves the failed router using browser navigation", async ({ page }) => {
  await open(page);
  await page.getByTestId("crash").click();
  await page.route("**/app", route => route.fulfill({ contentType: "text/html", body: "<main>Safe home</main>" }));
  await page.getByTestId("route-error").getByRole("button", { name: "На главную", exact: true }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole("main")).toHaveText("Safe home");
});

test("recovery stays usable inside modal and restores focus", async ({ page }) => {
  await open(page);
  await page.getByTestId("server").click();
  await page.getByTestId("dialog").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("inline-fallback")).toBeVisible();
  await dialog.getByTestId("inline-fallback").getByRole("button").click();
  await expect(page.getByTestId("reads")).toHaveText("1");
  await expect(dialog.getByLabel("Dialog draft")).toHaveValue("Dialog input");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("dialog")).toBeFocused();
});
