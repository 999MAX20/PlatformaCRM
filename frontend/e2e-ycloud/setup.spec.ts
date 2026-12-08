import { test, expect } from "@playwright/test";
import { integrations as ru } from "../src/lib/i18n/ru/integrations";
import { integrations as kk } from "../src/lib/i18n/kk/integrations";
import { integrations as en } from "../src/lib/i18n/en/integrations";
import type { YCloudStatus } from "../src/api/ycloud";

for (const [language, dictionary] of Object.entries({ ru, kk, en })) {
  test(`${language}: keyboard setup, retry, pending and reload`, async ({ page }, info) => {
    const t = (key: string) => dictionary[`integrations.ycloud.${key}`];
    let state = { available: true, status: "not_connected", channel_status: "draft", phone_number: "", expires_at: null as string | null, error_code: "", failed_events: 0, onboarding_type: "WHATSAPP_BUSINESS_PLATFORM", expected_phone_number: "" };
    let failStart = true;
    const posts: unknown[] = [];
    await page.route("http://127.0.0.1:6027/api/**", async route => {
      expect(new URL(route.request().url()).origin).toBe("http://127.0.0.1:6027");
      if (route.request().method() === "GET") return route.fulfill({ json: state });
      const body = route.request().postDataJSON(); posts.push(body);
      if (failStart) { failStart = false; return route.fulfill({ status: 503, json: { detail: "Unavailable" } }); }
      if (body.action === "cancel") { state = { ...state, status: "cancelled" }; return route.fulfill({ json: {} }); }
      const expiresAt = new Date(Date.now() + 3600000).toISOString();
      state = { ...state, status: "pending", expires_at: expiresAt, onboarding_type: body.onboarding_type, expected_phone_number: body.expected_phone_number };
      return route.fulfill({ json: { onboarding_url: "https://connect.ycloud.com/open/whatsapp/onboard#token=synthetic", expires_at: expiresAt } });
    });
    await page.goto(`/e2e-ycloud/fixture.html?lang=${language}`);
    const mode = page.getByRole("combobox");
    const historyTip = page.getByText(t("appStartHelp"), { exact: true });
    await expect(mode).toBeVisible();
    await expect(historyTip).toBeHidden();
    await mode.focus(); await page.keyboard.press("Enter");
    await page.getByRole("option", { name: t("appMode"), exact: true }).click();
    await expect(historyTip).toBeVisible();
    const number = page.getByRole("textbox", { name: new RegExp(`^${t("appNumber")}`) });
    await number.fill("123");
    const start = page.getByRole("button", { name: t("createLink"), exact: true });
    await expect(start).toBeDisabled();
    await expect(page.getByText(t("invalidNumber"), { exact: true })).toBeVisible();
    await number.fill("+77010000000");
    const syncContacts = page.getByRole("checkbox", { name: dictionary["integrations.whatsapp.syncContacts"], exact: true });
    await expect(syncContacts).not.toBeChecked();
    await page.keyboard.press("Tab");
    await expect(syncContacts).toBeFocused();
    await page.keyboard.press("Space");
    await expect(syncContacts).toBeChecked();
    await page.keyboard.press("Tab"); await expect(start).toBeFocused();
    await page.screenshot({ path: info.outputPath(`${language}-form.png`), fullPage: true });
    await page.keyboard.press("Enter");
    await expect(page.getByText(t("startFailed"), { exact: true })).toBeVisible();
    await start.click();
    await expect(page.getByRole("link", { name: t("openSignup") })).toBeVisible();
    await expect(historyTip).toBeVisible();
    expect(posts).toEqual(Array(2).fill({ action: "start", onboarding_type: "WHATSAPP_BUSINESS_APP",
      expected_phone_number: "+77010000000", contacts_confirmed: true }));
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("synthetic");
    await page.reload();
    await expect(page.getByText(t("pendingHelp"), { exact: true })).toBeVisible();
    await expect(historyTip).toBeVisible();
    await expect(page.getByText("+77010000000", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: t("openSignup") })).toHaveCount(0);
    await expect(page.getByRole("button", { name: t("checkStatus") })).toBeEnabled();
    await expect(mode).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("read-only and unavailable disable setup", async ({ page }) => {
  let available = true;
  await page.route("http://127.0.0.1:6027/api/**", route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { available, status: "not_connected", channel_status: "draft", onboarding_type: "WHATSAPP_BUSINESS_APP", expected_phone_number: "+77010000000" } });
  });
  await page.goto("/e2e-ycloud/fixture.html?lang=en&readonly=1");
  await expect(page.getByRole("combobox")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create connection link", exact: true })).toBeDisabled();
  available = false;
  await page.goto("/e2e-ycloud/fixture.html?lang=en");
  await expect(page.getByRole("combobox")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create connection link", exact: true })).toBeDisabled();
});

test("loading, default API mode and cancellation", async ({ page }) => {
  let releaseStatus!: () => void;
  const statusReady = new Promise<void>(resolve => { releaseStatus = resolve; });
  let releaseStart!: () => void;
  const startReady = new Promise<void>(resolve => { releaseStart = resolve; });
  let status = "not_connected";
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  const posts: unknown[] = [];
  await page.route("http://127.0.0.1:6027/api/**", async route => {
    if (route.request().method() === "GET") {
      await statusReady;
      return route.fulfill({ json: { available: true, status, channel_status: "draft", expires_at: expiresAt, onboarding_type: "WHATSAPP_BUSINESS_PLATFORM", expected_phone_number: "" } });
    }
    const body = route.request().postDataJSON(); posts.push(body);
    if (body.action === "cancel") { status = "cancelled"; return route.fulfill({ json: {} }); }
    await startReady;
    status = "pending";
    return route.fulfill({ json: { onboarding_url: "https://connect.ycloud.com/open/whatsapp/onboard#token=synthetic", expires_at: expiresAt } });
  });
  await page.goto("/e2e-ycloud/fixture.html?lang=en");
  await expect(page.getByRole("heading", { name: "WhatsApp", exact: true })).toBeVisible();
  await expect(page.getByTestId("ycloud-setup")).toHaveCount(0);
  releaseStatus();
  const start = page.getByRole("button", { name: "Create connection link", exact: true });
  await start.click();
  await expect(page.getByRole("button", { name: "Loading...", exact: true })).toBeDisabled();
  await expect(page.getByRole("combobox")).toBeDisabled();
  releaseStart();
  await expect(page.getByRole("link", { name: "Continue in Meta" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel attempt", exact: true }).click();
  await expect(start).toBeEnabled();
  await expect(page.getByRole("link", { name: "Continue connection" })).toHaveCount(0);
  expect(posts).toEqual([{ action: "start", onboarding_type: "WHATSAPP_BUSINESS_PLATFORM", expected_phone_number: "" }, { action: "cancel" }]);
});

test("channel row and card follow expiry, binding failure, success and pause", async ({ page }, info) => {
  const expiry = new Date(Date.now() + 3600000).toISOString();
  const state: YCloudStatus = {
    available: true, status: "expired", channel_status: "draft", expires_at: null,
    expected_phone_number: "+77010000000", phone_number: "", onboarding_type: "WHATSAPP_BUSINESS_APP",
    error_code: "", failed_events: 0, failed_binding_events: 0,
  };
  const writes: string[] = [];
  await page.route("http://127.0.0.1:6027/api/**", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: state });
    const body = route.request().postDataJSON();
    writes.push(body.action ?? body.status);
    if (body.action === "start") {
      expect(body.expected_phone_number).toBe("+77010000000");
      Object.assign(state, { status: "pending", expires_at: expiry, error_code: "number_not_ready", failed_binding_events: 1 });
      return route.fulfill({ json: { onboarding_url: "https://connect.ycloud.com/open/whatsapp/onboard#token=synthetic", expires_at: expiry } });
    }
    if (body.action === "retry_binding") {
      Object.assign(state, { error_code: "", failed_binding_events: 0 });
      return route.fulfill({ json: { ok: true } });
    }
    expect(body.status).toBe("paused");
    state.channel_status = "paused";
    return route.fulfill({ json: { id: 42, status: "paused" } });
  });
  await page.goto("/e2e-ycloud/fixture.html?lang=en&editor=1");
  const row = page.getByRole("article").filter({ has: page.getByRole("heading", { name: /^WhatsApp(?: Business Account)?$/ }) });
  await expect(row.getByText(en["integrations.ycloud.expired"], { exact: true })).toBeVisible();
  const configure = row.getByRole("button", { name: /configure|settings/i });
  await configure.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(en["integrations.ycloud.expired"], { exact: true })).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveValue("+77010000000");
  await dialog.getByRole("button", { name: en["integrations.ycloud.renewLink"] }).click();
  await expect(dialog.getByText(en["integrations.ycloud.numberPending"])).toBeVisible();
  await page.screenshot({ path: info.outputPath("binding-needs-check.png"), fullPage: true });
  await dialog.getByRole("button", { name: en["integrations.ycloud.retryBinding"] }).click();
  await expect(dialog.getByText(en["integrations.ycloud.pending"], { exact: true })).toBeVisible();
  Object.assign(state, { status: "connected", channel_status: "active", phone_number: "+77010000000",
    history: { messages: 0, pending_events: 0, failed_events: 0 } });
  await expect(dialog.getByRole("link", { name: en["integrations.setup.openMessages"] })).toBeVisible({ timeout: 8000 });
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await expect(dialog.getByText(en["integrations.ycloud.appStartHelp"], { exact: true })).toBeHidden();
  await expect(dialog.getByRole("button", { name: en["integrations.ycloud.cancelSetup"] })).toHaveCount(0);
  await expect(row.getByText("Connected", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("connected-card.png"), fullPage: true });
  await dialog.getByRole("switch").click();
  await expect(dialog.getByText("Paused", { exact: true })).toBeVisible();
  await expect(row.getByText("Paused", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(configure).toBeFocused();
  expect(writes).toEqual(["start", "retry_binding", "paused"]);
});
