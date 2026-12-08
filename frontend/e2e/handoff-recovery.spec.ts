import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { en } from "../src/lib/i18n/en";

test.beforeEach(() => {
  test.skip(process.env.E2E_HANDOFF_RECOVERY !== "1", "Use scripts/verify_handoff_recovery.py for disposable fixtures");
  test.setTimeout(120_000);
});

function fixture(code: string) {
  expect(process.env.ZANI_QUALITY_GATE).toBe("1");
  expect(process.env.DATABASE_URL).toContain("zani-quality-gate-");
  const result = spawnSync(process.env.E2E_PYTHON!, ["manage.py", "shell", "-c", `
import os, json
assert os.environ.get('ZANI_QUALITY_GATE') == '1'
assert 'zani-quality-gate-' in os.environ['DATABASE_URL']
${code}
`], { cwd: path.resolve(process.cwd(), ".."), env: process.env, encoding: "utf8", timeout: 30_000 });
  expect(result.status, result.stderr || String(result.error || "")).toBe(0);
  return JSON.parse(result.stdout.trim().split("\n").at(-1)!);
}

async function ordinaryDialog(page: Page) {
  const session = await crmSession(page);
  const { id } = fixture(`
from apps.businesses.models import Business
from apps.ai_core.models import AgentProfile, BusinessKnowledgeItem
from apps.bots.models import Bot, BotChannel, BotConversation, BotMessage
from apps.bots.inbox_service import register_bot_message
business = Business.objects.get(pk=${Number(session.business)})
BotConversation.objects.filter(business=business, bot__name='Manual resume fixture').update(ai_resume_at=None, handoff_resume_started_at=None, ai_resume_actor=None)
bot = Bot.objects.create(business=business, name='Manual resume fixture', status='active', settings_json={'auto_crm_pipeline': {'mode': 'triage', 'enabled': True, 'auto_send_reply': True}})
AgentProfile.objects.create(business=business, bot=bot, name='Manual resume fixture')
BusinessKnowledgeItem.objects.create(business=business, bot=bot, title='Hours', content='Open daily', customer_visible=True)
BotChannel.objects.create(bot=bot, channel='website', status='active')
conversation = BotConversation.objects.create(business=business, bot=bot, channel='website', external_user_id='manual-resume-fixture')
message = BotMessage.objects.create(conversation=conversation, direction='inbound', sender_type='client', text='Can a staff member help?')
register_bot_message(message)
print(json.dumps({'id': conversation.pk}))
`) as { id: number };
  await page.goto(`/app/conversations?conversation=${id}`);
  const menu = page.getByRole("button", { name: ru["conversations.dialogActions"], exact: true });
  await menu.click();
  await page.getByRole("menuitem", { name: ru["conversations.handoffToManager"], exact: true }).click();
  await expect(page.getByText(ru["customerSafety.manualResume"], { exact: true })).toBeVisible();
  await page.getByTestId("inbox-action-composer").fill("Staff answered the question");
  await page.getByTestId("inbox-action-send").click();
  await expect(page.getByTestId("inbox-action-composer")).toHaveValue("");
  const messages = await session.read(`inbox/conversations/${id}/messages`);
  const reply = messages.results.find((message: { sender_type: string }) => message.sender_type === "manager");
  // Retry the failed website delivery via the isolated provider.
  expect(reply.status).toBe("failed");
  expect((await session.read(`inbox/conversations/${id}`)).ai_resume_at).toBeNull();
  fixture(`
from unittest.mock import patch
from apps.bots.models import BotMessage
from apps.bots.outbound_delivery import retry_outbound_message
message = BotMessage.objects.get(pk=${Number(reply.id)})
with patch('apps.bots.outbound_delivery.send_message', return_value={'ok': True}):
    retry_outbound_message(message, actor=message.conversation.business.owner)
print(json.dumps({'ok': True}))
`);
  expect((await session.read(`inbox/conversations/${id}`)).ai_resume_at).toBeNull();
  return { ...session, id };
}

test("staff delivery and the legacy timer leave the chat paused until manual resume", async ({ page }, info) => {
  const session = await ordinaryDialog(page);
  const before = await session.read(`inbox/conversations/${session.id}/messages`);
  expect(fixture(`
from apps.bots.tasks import resume_answered_handoffs_task
print(json.dumps(resume_answered_handoffs_task.run()))
`)).toEqual({ resumed: 0 });
  for (const [language, copy] of [["ru", ru], ["kk", kk], ["en", en]] as const) {
    await page.evaluate(value => localStorage.setItem("ai_smb_language", value), language);
    await page.reload();
    await expect(page.getByText(copy["customerSafety.manualResume"], { exact: true })).toBeVisible();
    const menu = page.getByRole("button", { name: copy["conversations.dialogActions"], exact: true });
    await menu.focus();
    await menu.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(menu).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await page.screenshot({ path: info.outputPath(`manual-resume-${language}.png`), fullPage: true });
  }
  const menu = page.getByRole("button", { name: en["conversations.dialogActions"], exact: true });
  async function resume() {
    const button = page.getByRole("button", { name: en["conversations.enableBot"], exact: true });
    if (await button.isVisible()) await button.click();
    else {
      await menu.click();
      await page.getByRole("menuitem", { name: en["conversations.enableBot"], exact: true }).click();
    }
  }
  const path = `**/api/inbox/conversations/${session.id}/ai-state/`;
  await page.route(path, route => route.request().method() === "POST"
    ? route.fulfill({ status: 503, headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin,
        "Access-Control-Allow-Credentials": "true" }, json: { detail: "Synthetic unavailable" } })
    : route.continue());
  await resume();
  await expect(page.getByText(en["actions.errorTemporary"], { exact: true }).first()).toBeVisible();
  expect((await session.read(`inbox/conversations/${session.id}`)).handoff_required).toBe(true);
  await page.unroute(path);
  await resume();
  await expect(page.getByText(en["customerSafety.manualResume"], { exact: true })).toHaveCount(0);
  await expect.poll(async () => (await session.read(`inbox/conversations/${session.id}`)).bot_enabled).toBe(true);
  expect((await session.read(`inbox/conversations/${session.id}/messages`)).count).toBe(before.count);
});
