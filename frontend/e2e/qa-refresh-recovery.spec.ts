import { expect, test, type Page } from "@playwright/test";
import { refreshCookieName } from "./support/auth-cookies";
import { crmSession } from "./support/crm-workspace";

test.beforeEach(() => test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable auth fixtures required"));

async function refresh(page: Page) {
  return page.evaluate(async () => {
    const path = "/src/api/token.ts";
    return Boolean(await (await import(path)).refreshToken());
  });
}

async function loseRotatedResponse(page: Page) {
  await refresh(page);
  const original = (await page.context().cookies()).find(cookie => cookie.name === refreshCookieName)!;
  let operation = "";
  await page.route("**/api/auth/token/refresh/", async route => {
    operation = route.request().postDataJSON().operation_id;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    // Fault injection: server committed, but neither cookie nor body reached the page.
    await page.context().addCookies([original]);
    await route.abort("failed");
  }, { times: 1 });
  expect(await refresh(page).catch(() => false)).toBe(false);
  expect(operation).toMatch(/^[\da-f-]{36}$/i);
  const marker = await page.evaluate(() => Object.entries(localStorage)
    .find(([key]) => key.startsWith("platforma:refresh-operation:"))?.[1]);
  expect(Object.keys(JSON.parse(marker!)).sort()).toEqual(["activity", "operation_id"]);
  expect(JSON.parse(marker!).operation_id).toBe(operation);
  return operation;
}

test("lost refresh response restores the same operation after reload", async ({ page }, info) => {
  await crmSession(page);
  const operation = await loseRotatedResponse(page);
  const response = page.waitForResponse(response => response.url().endsWith("/api/auth/token/refresh/")
    && response.request().postDataJSON()?.operation_id === operation);
  await page.reload();
  expect((await response).status()).toBe(200);
  await expect(page.getByTestId("header-account-link")).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("platforma:refresh-operation:")))).toBe(false);
  await page.screenshot({ path: info.outputPath("qa011-recovered.png"), animations: "disabled" });
});

test("logout revokes a lost-response operation even while refresh is unavailable", async ({ page }) => {
  await crmSession(page);
  await page.goto("/app/account");
  await expect(page.getByTestId("merchant-logout")).toBeVisible();
  const operation = await loseRotatedResponse(page);
  let refreshes = 0;
  await page.route("**/api/auth/token/refresh/", route => {
    refreshes++;
    return route.fulfill({ status: 503, json: { detail: "Synthetic refresh outage" } });
  });
  const response = page.waitForResponse(response => response.url().endsWith("/api/auth/logout/"));
  await page.getByTestId("merchant-logout").click();
  const logout = await response;
  expect(logout.status()).toBe(200);
  expect(logout.request().postDataJSON().operation_id).toBe(operation);
  await expect(page).toHaveURL(/\/login/);
  expect(refreshes).toBe(0);
});

test("another tab recovers the pending operation and both tabs remain signed in", async ({ page, context }) => {
  await crmSession(page);
  const operation = await loseRotatedResponse(page);
  const sibling = await context.newPage();
  const response = sibling.waitForResponse(response => response.url().endsWith("/api/auth/token/refresh/")
    && response.request().postDataJSON()?.operation_id === operation);
  await sibling.goto("/app/deals");
  expect((await response).status()).toBe(200);
  await expect(sibling.getByTestId("header-account-link")).toBeVisible();
  await refresh(page);
  await expect(page.getByTestId("header-account-link")).toBeVisible();
});

test("explicit account change after a lost response keeps the new identity", async ({ page }) => {
  const owner = await crmSession(page);
  await loseRotatedResponse(page);
  const identity = await page.evaluate(async password => {
    const path = "/src/api/token.ts";
    const authPath = "/src/api/auth.ts";
    const tokens = await import(path);
    await tokens.loginWithCredentials({ email: "business_manager@example.com", password });
    await tokens.refreshToken();
    return (await (await import(authPath)).getCurrentUser()).id;
  }, process.env.E2E_PASSWORD || "ZaniTest123!");
  expect(identity).not.toBe(owner.userId);
  await page.reload();
  await expect(page.getByTestId("header-account-link")).toBeVisible();
});
