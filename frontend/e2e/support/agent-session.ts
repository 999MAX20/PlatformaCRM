import { expect, test, type Page } from "@playwright/test";
import { crmSession as signIn } from "./crm-workspace";

export async function setAgentLanguage(page: Page, session: Awaited<ReturnType<typeof signIn>>, language: string) {
  const api = new URL(process.env.E2E_API_BASE_URL || "http://127.0.0.1:8000");
  if (process.env.ZANI_QUALITY_GATE !== "1" || !["localhost", "127.0.0.1", "[::1]"].includes(api.hostname)) {
    throw new Error("Changing language requires the isolated CRM test account");
  }
  const response = await page.request.patch(new URL("/api/auth/me/", api).href, {
    headers: session.headers, data: { preferences: { language } },
  });
  expect(response.ok(), "Save the signed-in test user's language").toBeTruthy();
}

export async function crmSession(page: Page, email?: string) {
  const session = await signIn(page, email);
  await setAgentLanguage(page, session, "ru");
  const create = session.create;
  session.create = async <T>(resource: string, data: Record<string, unknown>) => {
    const row = await create<T>(resource, data);
    if (resource === "bots") {
      const ids = fixtures.get(page) ?? [];
      ids.push({ id: (row as { id: number }).id, headers: session.headers });
      fixtures.set(page, ids);
    }
    return row;
  };
  return session;
}

const fixtures = new WeakMap<Page, Array<{ id: number; headers: { Authorization: string } }>>();

// Register only in specs without their own agent teardown. Never delete pre-existing agents.
export function cleanupCreatedAgents() {
  test.afterEach(async ({ page }) => {
    for (const { id, headers } of fixtures.get(page) ?? []) {
      const url = `${process.env.E2E_API_BASE_URL}/api/bots/${id}/`;
      const current = await page.request.get(url, { headers });
      if (current.status() === 404) continue;
      expect(current.status()).toBe(200);
      const removed = await page.request.delete(url, { headers });
      expect(removed.status(), await removed.text()).toBe(204);
    }
    fixtures.delete(page);
  });
}
