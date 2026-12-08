import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { ru } from "../src/lib/i18n/ru";
import { crmSession } from "./support/crm-workspace";

interface ReviewQueueEntry {
  version_id: number;
  patient_id: number;
  branch_id: number;
}

test("direct review link recovers the exact document and requires a medical head", async ({ page, browser }) => {
  test.skip(process.env.ZANI_QUALITY_GATE !== "1", "Disposable fixture database required");
  test.setTimeout(120_000);
  const fixture = (command: string, ...args: string[]) => execFileSync(process.env.E2E_PYTHON!,
    ["e2e/clinical-runtime.py", command, ...args], { encoding: "utf8", windowsHide: true });
  const appointment = JSON.parse(fixture("files-new-appointment").trim().split(/\r?\n/).at(-1)!);
  const appointmentId = String(appointment.appointment_id);
  fixture("historical-orders-context", appointmentId);
  const { title, version_id: version } = JSON.parse(fixture("head-review-prepare", appointmentId).trim().split(/\r?\n/).at(-1)!);

  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.setViewportSize({ width: 390, height: 844 });
  const head = await crmSession(page, "medical-participation-head@example.test");
  const queue: { results: ReviewQueueEntry[] } = await head.read("medical/documents/head-queue", { business_id: head.business });
  const item = queue.results.find(row => row.version_id === version);
  expect(item, "The exact synthetic version must be in the medical head's queue").toBeDefined();
  const pathname = `/api/medical/documents/versions/${version}/`;
  const source = `/app/medical/document-review?version=${version}&patient=${item!.patient_id}&branch=${item!.branch_id}`;
  const isVersion = (url: URL) => url.pathname === pathname;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(isVersion, async route => {
    await pending;
    await route.fulfill({ status: 503, json: { detail: "Synthetic unavailable" } });
  }, { times: 1 });
  await page.goto(source);
  const review = page.getByTestId("head-document-review-page");
  const confirmName = ru["medical.documents.headConfirm"];
  try {
    await expect(page.getByRole("status", { name: ru["common.loadingData"], exact: true })).toBeVisible();
    await expect(review).toHaveCount(0);
  } finally {
    release();
  }
  const retry = page.getByTestId("inline-fallback").getByRole("button", { name: ru["common.retry"], exact: true });
  await expect(review).toHaveCount(0);
  const restored = page.waitForResponse(response => isVersion(new URL(response.url())));
  await retry.focus();
  await retry.press("Enter");
  const exact = await restored;
  expect(exact.status()).toBe(200);
  expect((await exact.json()).version_id).toBe(version);
  await expect(review.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(review.getByText("Synthetic review contents", { exact: true })).toBeVisible();
  await expect(review.getByRole("button", { name: confirmName, exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const clinician = await browser.newContext();
  try {
    const view = await clinician.newPage();
    await view.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
    await crmSession(view, "medical-role-doctor@example.test");
    const denied = view.waitForResponse(response => isVersion(new URL(response.url())));
    await view.goto(source);
    expect((await denied).status()).toBe(403);
    await expect(view.getByTestId("forbidden-state")).toBeVisible();
    await expect(view.getByText("Synthetic review contents", { exact: true })).toHaveCount(0);
    await expect(view.getByRole("button", { name: confirmName, exact: true })).toHaveCount(0);
  } finally {
    await clinician.close();
  }
});
