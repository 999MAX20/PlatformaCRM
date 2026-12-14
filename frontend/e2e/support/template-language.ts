import { expect, type Page } from "@playwright/test";
import { requireIsolatedEnvironment } from "../isolated-environment.mjs";

// SessionLanguage reads the account after login, including on a full settings reload.
export async function setTemplateLanguage(page: Page, token: string, language: string) {
  requireIsolatedEnvironment();
  const response = await page.request.patch(`${process.env.E2E_API_BASE_URL}/api/auth/me/`, {
    headers: { Authorization: `Bearer ${token}` }, data: { preferences: { language } },
  });
  expect(response.ok()).toBe(true);
  expect((await response.json()).preferences.language).toBe(language);
}
