import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

import type { TemplateLayout } from "../src/api/medicalTemplates";
import { project } from "../src/features/medical/templates/templateLayout";
import { ru as t } from "../src/lib/i18n/ru";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();

const fixture = (command: string, ...args: string[]) => execFileSync(process.env.E2E_PYTHON!,
  ["e2e/clinical-runtime.py", command, ...args], { env: process.env, windowsHide: true, encoding: "utf8" });

async function session(page: Page, email: string) {
  await page.addInitScript(() => localStorage.setItem("ai_smb_language", "ru"));
  await page.goto(process.env.E2E_BASE_URL + "/login");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
  const auth = page.waitForResponse(r => r.url().endsWith("/api/auth/token/") && r.request().method() === "POST");
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/app\//);
  const headers = { Authorization: "Bearer " + (await (await auth).json()).access };
  const get = async (path: string) => {
    const response = await page.request.get(process.env.E2E_API_BASE_URL + "/api/" + path, { headers });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(process.env.E2E_API_BASE_URL + "/api/medical/" + path, {
      headers: { ...headers, "Idempotency-Key": randomUUID() }, data: { business_id: 1, ...data },
    });
    expect(response.ok(), path + " · " + response.status()).toBeTruthy();
    return response.json();
  };
  return { get, post };
}

async function startVisit(page: Page, route: string, appointmentId: number) {
  await page.goto(route);
  await expect(page.getByTestId("clinical-workspace")).toBeVisible({ timeout: 40000 });
  const open = { name: t["dental.page.openCard"], exact: true };
  await page.getByRole("button", open).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(t["medical.clinical.number"], { exact: true }).fill("МК-" + appointmentId);
  await dialog.getByRole("button", open).click();
  const opening = page.waitForResponse(r => r.url().endsWith("/medical/encounters/") && r.request().method() === "POST");
  await page.getByTestId("visit-start").click();
  const started = await opening;
  expect(started.ok()).toBeTruthy();
  const { patient_id } = started.request().postDataJSON();
  return { patient_id, encounter: await started.json() };
}

test("Treatment plan keeps both tables and styled text from appointment preview to PDF and DOCX", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const visit = JSON.parse(fixture("files-new-appointment").trim().split(/\r?\n/).at(-1)!);
  const title = "План лечения " + randomUUID().slice(0, 8);
  const layout: TemplateLayout = { schema: 1, blocks: [
    { kind: "text", text: "Этапы лечения", style: { bold: true, italic: true, underline: true, align: "center" } },
    { kind: "table", headers: ["Участник", "ФИО"], rows: [["Пациент", "{{patient.full_name}}"], ["Врач", "{{doctor.full_name}}"]] },
    { kind: "plan" },
  ] };
  const head = await browser.newContext();
  try {
    const { post } = await session(await head.newPage(), "medical-template-head@example.test");
    const template = await post("document-templates/common/", { title, text: project(layout), layout,
      metadata: { language: "ru", category: "План", specialty: "", service_ids: [] },
      library_source: { code: "care_plan", revision: 1, language: "ru" } });
    await post(`document-templates/common/versions/${template.version_id}/submit/`, {});
    await post(`document-templates/versions/${template.version_id}/decision/`, { decision: "approved", reason: "" });
    await post("document-kinds/", { template_ids: [template.id], reason: "Учебная версия",
      content: { name: title, docx_allowed: true, services: [], default: { required_at: "before_completion",
        required_fields: ["patient.full_name"], reviewers: ["primary_clinician"], signers: [], issuable: false } } });
  } finally {
    await head.close();
  }

  const { get, post } = await session(page, "medical-role-doctor@example.test");
  const appointment = await get(`appointments/${visit.appointment_id}/`);
  const route = `/app/calendar?appointment=${visit.appointment_id}&date=${appointment.start_at.slice(0, 10)}&view=day`;
  const { patient_id, encounter } = await startVisit(page, route, visit.appointment_id);
  await post(`encounters/${encounter.id}/draft/`, { patient_id, expected_revision: encounter.revision, content: {
    plan_steps: [{ id: randomUUID(), teeth: [16, 17], description: "Первый этап" }, { id: randomUUID(), description: "Контроль" }],
  } });
  await page.goto(route);
  await page.locator("#appointment-page-tab-documents").click();
  const create = page.getByRole("button", { name: t["medical.documents.create"], exact: true });
  await create.click();
  await page.getByRole("button", { name: new RegExp(title) }).click();
  const sheet = page.getByTestId("document-layout");
  await expect(sheet.getByRole("table")).toHaveCount(2);
  await expect(sheet).not.toContainText("{{");
  await expect(sheet.getByRole("table").last().getByRole("cell")).toHaveText(["1", "16, 17", "Первый этап", "2", "—", "Контроль"]);
  const caption = sheet.getByText("Этапы лечения", { exact: true });
  await expect(caption).toHaveCSS("text-align", "center");
  await expect(caption).toHaveCSS("font-style", "italic");
  await expect(caption).toHaveCSS("font-weight", "700");
  await expect(caption.locator("..")).toHaveCSS("text-decoration-line", "underline");
  await sheet.screenshot({ path: info.outputPath("preview.png") });
  const saving = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/medical/documents/"));
  await create.click();
  const saved = await saving;
  expect(saved.ok()).toBeTruthy();
  const { version_id } = await saved.json();
  const params = { patient_id, appointment_id: visit.appointment_id, language: "ru" };
  for (const format of ["pdf", "docx"]) {
    const result = await post(`documents/versions/${version_id}/${format}-prepare/`, params);
    expect(result.version_id).toBe(version_id);
  }
  fixture("document-artifacts-scan", String(visit.appointment_id));
  await page.locator("#document-open-" + version_id).click();
  const viewer = page.getByTestId("medical-document-pdf");
  await expect(viewer.locator("canvas").first()).toBeVisible({ timeout: 30000 });
  for (const [ext, label] of [["pdf", t["medical.documents.downloadPdf"]], ["docx", t["medical.documents.downloadDocx"]]]) {
    const ready = page.waitForEvent("download");
    await viewer.getByRole("button", { name: label, exact: true }).click();
    const path = info.outputPath("plan." + ext);
    await (await ready).saveAs(path);
    expect((await readFile(path)).length).toBeGreaterThan(4000);
  }
  execFileSync(process.env.E2E_PYTHON!, ["-c", `
import sys
from docx import Document
from pypdf import PdfReader
doc = Document(sys.argv[1])
assert len(doc.tables) == 2 and "Synthetic file patient" in doc.tables[0].cell(1,1).text
assert [c.text for c in doc.tables[1].rows[1].cells] == ["1","16, 17","Первый этап"]
assert [c.text for c in doc.tables[1].rows[2].cells] == ["2","—","Контроль"]
caption = next(p for p in doc.paragraphs if p.text == "Этапы лечения")
assert caption.runs[0].bold and caption.runs[0].italic and caption.runs[0].underline
text = " ".join(page.extract_text() for page in PdfReader(sys.argv[2]).pages)
assert all(part in text for part in ["Черновик","Участник","Зубы","16, 17","Первый этап","Контроль"])
assert "Участник | ФИО" not in text and "[FDI:" not in text
`, info.outputPath("plan.docx"), info.outputPath("plan.pdf")], { windowsHide: true });
});

test("Consent uses the selected visit, preserves clinician details and never writes a patient decision", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const visit = JSON.parse(fixture("files-new-appointment").trim().split(/\r?\n/).at(-1)!);
  const title = "Информированное согласие на лечение кариеса";
  const head = await browser.newContext();
  try {
    const { get, post } = await session(await head.newPage(), "medical-template-head@example.test");
    const catalog = await get("medical/document-templates/library/?business_id=1&language=ru");
    const row = catalog.results.find((entry: { code: string }) => entry.code === "caries_consent");
    expect(row.revision).toBe(2);
    const template = await post("document-templates/common/", { title, layout: row.layout, text: project(row.layout),
      metadata: { language: "ru", category: "ИДС", specialty: "", service_ids: [] },
      library_source: { code: row.code, revision: row.revision, language: catalog.language } });
    await post(`document-templates/common/versions/${template.version_id}/submit/`, {});
    await post(`document-templates/versions/${template.version_id}/decision/`, { decision: "approved", reason: "" });
  } finally {
    await head.close();
  }

  const { get, post } = await session(page, "medical-role-doctor@example.test");
  const appointment = await get(`appointments/${visit.appointment_id}/`);
  const route = `/app/calendar?appointment=${visit.appointment_id}&date=${appointment.start_at.slice(0, 10)}&view=day`;
  const { patient_id, encounter } = await startVisit(page, route, visit.appointment_id);
  await post(`encounters/${encounter.id}/draft/`, { patient_id, expected_revision: encounter.revision, content: {
    diagnosis: "Кариес дентина", plan_steps: [{ id: randomUUID(), teeth: [26], description: "Пломбирование" }],
  } });
  await page.goto(route);
  await page.locator("#appointment-page-tab-documents").click();
  const create = page.getByRole("button", { name: t["medical.documents.create"], exact: true });
  await create.click();
  const loading = page.waitForResponse(r => r.url().includes("/medical/documents/preview/"));
  await page.getByRole("button", { name: new RegExp(title) }).click();
  const preview = await (await loading).json();
  expect(preview.missing_fields).toContain("patient.date_of_birth");
  const sheet = page.getByTestId("document-layout");
  await expect(sheet).toContainText("Кариес дентина");
  await expect(sheet).toContainText("[FDI: 26] Пломбирование");
  await expect(sheet).not.toContainText("{{");
  await expect(sheet).not.toContainText(t["medical.editor.sample.patient"]);
  const inputs = page.getByTestId("consent-visit-fields").getByRole("textbox");
  await expect(inputs).toHaveCount(2);
  const scope = "26, жевательная поверхность\nПрямая реставрация";
  const questions = "Обсудили чувствительность\nОсмотр после лечения";
  await inputs.nth(0).fill(scope);
  await inputs.nth(1).fill(questions);
  await expect(sheet).toContainText("26, жевательная поверхность");
  await expect(sheet).toContainText("Обсудили чувствительность");
  await expect(sheet).toContainText("Пациент или представитель ____________________");
  const saving = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/medical/documents/"));
  await create.click();
  const saved = await saving;
  expect(saved.ok()).toBeTruthy();
  const payload = saved.request().postDataJSON();
  expect(payload.encounter_id).toBe(encounter.id);
  expect(payload.expected_source_digest).toBe(preview.source_digest);
  expect(payload.document_text).toBe(preview.document_text.replace("_".repeat(32), scope)
    .replace("_".repeat(32), questions));
  const { version_id } = await saved.json();
  await expect(page.locator("#document-open-" + version_id)).toBeVisible();
});
