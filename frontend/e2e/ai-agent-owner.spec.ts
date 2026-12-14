import { expect, test } from "@playwright/test";
import { cleanupCreatedAgents, crmSession } from "./support/agent-session";
import { grantCrmAccess } from "./support/crm-workspace";

test("only the owner creates and removes agents while a manager edits the existing profile", async ({ page }) => {
  const owner = await crmSession(page);
  const branch = await owner.create<{ id: number }>("branches", { name: "Северный филиал" });
  const bot = await owner.create<{ id: number }>("bots", {
    name: "Администратор клиники", scenario: "inbox", settings_json: { branch_ids: [branch.id] },
  });
  const email = "business_administrator@example.com";
  await grantCrmAccess(owner, email, ["view", "manage"].map(action => ({ resource: "ai_automation", action, scope: "business" })));
  const member = (await owner.list<{ id: number; user: { email: string } }>("team/members")).find(row => row.user.email === email);
  expect(member).toBeDefined();
  await owner.action("branches/member-access", { member: member!.id, branch_ids: [branch.id], all_branches: false });
  await page.goto(`/app/ai-agents/${bot.id}/advanced`);
  await expect(page.getByRole("button", { name: "Удалить агента", exact: true })).toBeVisible();
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.clear());
  const manager = await crmSession(page, email);
  await page.goto(`/app/ai-agents/${bot.id}/profile`);
  const editor = page.getByTestId("ai-agent-editor");
  await expect(editor).toBeVisible();
  await expect(page.locator('[data-focus-return-id="ai-agent-create"]')).toHaveCount(0);
  const name = editor.getByRole("textbox", { name: "Название", exact: true });
  await name.fill("Администратор филиала");
  const saved = page.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith(`/api/bots/${bot.id}/configuration/`));
  await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(name).toHaveValue("Администратор филиала");
  await page.goto(`/app/ai-agents/${bot.id}/advanced`);
  await expect(editor).toBeVisible();
  await expect(page.getByRole("button", { name: "Удалить агента", exact: true, includeHidden: true })).toHaveCount(0);
  const url = `${process.env.E2E_API_BASE_URL}/api/bots/`;
  const headers = manager.headers;
  expect((await page.request.post(url, { headers, data: { business: manager.business, name: "Новый агент" } })).status()).toBe(403);
  expect((await page.request.delete(`${url}${bot.id}/`, { headers })).status()).toBe(403);
  expect(await owner.read(`bots/${bot.id}`)).toMatchObject({
    name: "Администратор филиала", settings_json: { branch_ids: [branch.id] },
  });
});

cleanupCreatedAgents();
