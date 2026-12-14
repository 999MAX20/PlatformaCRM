import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { crmSession } from "./support/crm-workspace";
import { ru } from "../src/lib/i18n/ru";
import { kk } from "../src/lib/i18n/kk";
import { patientTemplate } from "../src/features/medical/patientTerminology";

const fixturePath = process.env.FORMY_PILOT_FIXTURE;
const cases = ["calendar", "today", "patients", "createPatient", "patient", "medical", "patientVisits", "createVisit",
  "closestVisit", "editAndMove", "ambiguous", "empty", "missingContext", "denied", "provider"] as const;

type Fixture = {
  owner: string; doctor: string; denied: string; main: number; kk: number; empty: number; appointment: number;
  today: number; other: number; past: number; transcripts: Record<string, string>;
};

async function openFormy(page: Page) {
  const header = page.locator("header").getByRole("button", { name: "Formy", exact: true });
  const pet = page.locator(".formy-dock").getByRole("button", { name: "Formy", exact: true });
  if (!(await pet.isVisible())) await header.click();
  return page.getByRole("dialog", { name: "Formy", exact: true });
}

for (const [lang, copy] of [["ru", ru], ["kk", kk]] as const) {
  for (const scenario of cases) {
    test(lang + " " + scenario, async ({ page }, info) => {
      test.skip(process.env.ZANI_QUALITY_GATE !== "1" || !fixturePath, "Requires isolated Formy fixtures and synthetic STT receipts");
      const fixture = JSON.parse(readFileSync(fixturePath!, "utf8")) as Fixture;
      const narrow = lang === "kk" && ["createPatient", "createVisit", "patientVisits"].includes(scenario);
      await page.setViewportSize(lang === "ru" ? { width: 1440, height: 900 } : { width: narrow ? 412 : 864, height: 920 });

      const actor = scenario === "medical" ? fixture.doctor : scenario === "denied" ? fixture.denied : fixture.owner;
      const session = await crmSession(page, actor);
      // The saved account language wins over localStorage on page refresh.
      const profile = `${process.env.E2E_API_BASE_URL || "http://127.0.0.1:8000"}/api/auth/me/`;
      const preferences = await page.request.get(profile, { headers: session.headers });
      expect(preferences.ok()).toBeTruthy();
      if ((await preferences.json()).preferences?.language !== lang) {
        const language = await page.request.patch(profile, { headers: session.headers, data: { preferences: { language: lang } } });
        expect(language.ok()).toBeTruthy();
        expect((await language.json()).preferences.language).toBe(lang);
      }
      const patient = "/app/patients/" + fixture.main;
      const appointment = "/app/appointments/" + fixture.appointment;
      const path = scenario === "editAndMove" ? appointment : scenario === "empty" ? "/app/patients/" + fixture.empty
        : ["medical", "patientVisits", "createVisit", "closestVisit", "denied"].includes(scenario) ? patient : "/app/dashboard";
      const mutations: string[] = [];
      page.on("request", request => {
        const url = new URL(request.url());
        if (request.method() === "POST" && ["/api/medical/patients/list-projection/", "/api/medical/documents/registry-list/"].includes(url.pathname)) return;
        if (["POST", "PATCH", "PUT", "DELETE"].includes(request.method()) && /\/api\/(?:clients|appointments|medical)\//.test(url.pathname))
          mutations.push(request.url());
      });
      if (scenario === "provider") await page.route("**/api/ai/speech/?*", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), ready: false, realtime_ready: false } });
      });
      await page.goto(path);
      if (path.startsWith("/app/patients/")) await expect(page.getByTestId("client-reference-page")).toBeVisible();
      const panel = await openFormy(page);
      const textbox = panel.getByRole("textbox", { name: copy["voice.transcript"], exact: true });
      async function sendTranscript(key: string) {
        const speech = fixture.transcripts[lang + "-" + key];
        expect(speech).toBeTruthy();
        if (!(await textbox.isVisible())) {
          await page.locator(".formy-dock").getByRole("button", { name: "Formy", exact: true }).press("Enter");
          await expect(textbox).toBeVisible();
        }
        if (scenario === "patientVisits" || scenario === "empty") {
          const contextLabel = copy["voice.context"].split("{entity}")[0].trim();
          await panel.getByRole("button", { pressed: false, name: new RegExp(contextLabel, "i") }).click();
        }
        if (scenario === "provider") {
          await expect(panel.getByText(copy["voice.unavailable"], { exact: true })).toBeHidden();
          await expect(panel.getByRole("link", { name: copy["voice.history"], exact: true })).toHaveCount(0);
          expect(new URL(page.url()).pathname).toBe(path);
        }
        await textbox.fill(speech);
        await textbox.press("Enter");
      }
      const speechKeys: Partial<Record<(typeof cases)[number], string>> = {
        editAndMove: "editVisit", empty: "patientVisits", missingContext: "patientVisits", denied: "medical", provider: "calendar",
      };
      const source = speechKeys[scenario] || scenario;
      await sendTranscript(source);
      const location = (expected: string) => expect.poll(() => new URL(page.url()).pathname).toBe(expected);
      const result = (key: string, pattern: RegExp) => expect(panel.locator(key)).toContainText(pattern);
      let manualSave: string | undefined;
      switch (scenario) {
        case "calendar":
        case "provider":
          await location("/app/calendar");
          break;
        case "today":
          await expect(panel.locator('a[href="/app/appointments/' + fixture.today + '"]')).toBeVisible();
          await expect(panel.locator('a[href="/app/appointments/' + fixture.appointment + '"]')).toHaveCount(0);
          break;
        case "patients":
          await location("/app/patients");
          break;
        case "createPatient":
          await location("/app/patients");
          await expect(page.getByTestId("client-action-form").locator('input[name="full_name"]')).toHaveValue("");
          await page.screenshot({ path: info.outputPath(lang + "-createPatient.png") });
          if (lang === "ru") {
            await page.getByTestId("client-action-form").locator('input[name="full_name"]').fill("Formy Synthetic Manual Client");
            expect(mutations).toEqual([]);
            manualSave = "/api/clients/";
            const saved = page.waitForResponse(response => response.url().endsWith(manualSave!) && response.request().method() === "POST");
            await page.getByTestId("client-action-submit").click();
            const response = await saved;
            expect(response.status(), await response.text()).toBe(201);
            await expect(page.getByRole("heading", { name: "Formy Synthetic Manual Client", exact: true })).toBeVisible();
          }
          break;
        case "patient":
          await location("/app/patients/" + (lang === "ru" ? fixture.main : fixture.kk));
          await expect(page.getByRole("heading", { name: lang === "ru" ? "Анна Иванова" : "Айжан Омарова", exact: true })).toBeVisible();
          break;
        case "medical":
          await location(patient + "/medical-record");
          await expect(page.getByTestId("client-reference-page")).toBeVisible();
          break;
        case "patientVisits":
          await expect(panel.locator('a[href="' + appointment + '"]')).toBeVisible();
          await expect(panel.locator('a[href="/app/appointments/' + fixture.past + '"]')).toBeVisible();
          await expect(panel.locator('a[href="/app/appointments/' + fixture.other + '"]')).toHaveCount(0);
          await location(patient);
          await textbox.fill(lang === "ru" ? "Открой приёмы этого пациента" : "Осы пациенттің қабылдауларын ашыңыз");
          await textbox.press("Enter");
          await location(patient + "/visits");
          break;
        case "createVisit":
          await location("/app/appointments");
          await expect.poll(() => new URL(page.url()).searchParams.get("client")).toBe(String(fixture.main));
          await expect(page.getByTestId("appointment-form")).toBeVisible();
          await expect(page.getByRole("dialog").filter({ has: page.getByTestId("appointment-form") })).toContainText("Анна Иванова");
          await page.screenshot({ path: info.outputPath(lang + "-createVisit.png") });
          if (lang === "ru") {
            const form = page.getByTestId("appointment-form");
            await form.locator('select[name="resource"]').locator("..").getByRole("combobox").click();
            await page.getByRole("option", { name: "Specialist", exact: true }).click();
            await form.locator("[data-calendar-trigger]").click();
            const selected = page.getByRole("gridcell", { selected: true });
            const date = new Date((await selected.getAttribute("data-date")) + "T00:00:00Z");
            date.setUTCDate(date.getUTCDate() + 2);
            const key = date.toISOString().slice(0, 10);
            await selected.press("ArrowRight");
            await page.locator('button[data-date][tabindex="0"]').press("ArrowRight");
            await page.locator(`button[data-date="${key}"]`).click();
            const slot = form.locator('select[name="slot"]');
            await expect.poll(() => slot.locator("option").count()).toBeGreaterThan(1);
            await slot.locator("..").getByRole("combobox").click();
            await page.getByRole("option").filter({ hasText: /^\d{1,2}:\d{2}/ }).first().click();
            await expect(slot).not.toHaveValue("");
            const reason = form.getByRole("combobox", { name: new RegExp(copy["medical.booking.reason"], "i") });
            await reason.click();
            await page.getByRole("option", { name: copy["medical.booking.draft.reasonConsultation"], exact: true }).click();
            expect(mutations).toEqual([]);
            manualSave = "/api/appointments/create-record/";
            const saved = page.waitForResponse(response => response.url().endsWith(manualSave!) && response.request().method() === "POST");
            await page.getByTestId("appointment-submit").click();
            const response = await saved;
            expect(response.status(), await response.text()).toBe(201);
            const visit = await response.json();
            expect(visit.client).toBe(fixture.main);
            const savedDialog = page.getByRole("dialog", { name: /Запись · Анна Иванова/ });
            await expect(savedDialog).toBeVisible();
            await expect(savedDialog.getByTestId("appointment-form")).toHaveCount(0);
            const persisted = await session.read(`appointments/${visit.id}`, { business: session.business });
            expect(persisted.client).toBe(fixture.main);
            expect(persisted.start_at).toBe(visit.start_at);
          }
          break;
        case "closestVisit":
          await location(appointment);
          break;
        case "editAndMove": {
          const notes = page.getByRole("dialog", { name: copy["appointment.notes"], exact: true });
          await expect(notes).toBeVisible();
          await expect(notes.getByRole("textbox", { name: copy["appointment.notes"], exact: true })).toBeEditable();
          await page.keyboard.press("Escape");
          await expect(notes).toBeHidden();
          await sendTranscript("moveVisit");
          const title = patientTemplate("appointments.rescheduleTitle", copy["appointments.rescheduleTitle"], lang);
          await expect(page.getByRole("dialog", { name: title, exact: true })).toBeVisible();
          break;
        }
        case "ambiguous":
          await expect(panel.getByText(lang === "ru" ? "Выберите пациента" : "Пациентті таңдаңыз", { exact: true })).toBeVisible();
          await expect(panel.getByRole("button", { name: lang === "ru" ? "Анна Иванова" : "Ботагөз Сынақ", exact: true })).toBeVisible();
          await location(path);
          break;
        case "empty":
          await result('[role="status"]', lang === "ru" ? /нет доступных приёмов/ : /қабылдаулары жоқ/);
          break;
        case "missingContext":
          await result('[role="status"]', lang === "ru" ? /откройте карточку пациента/ : /картасын ашыңыз/);
          break;
        case "denied":
          await expect(panel.getByText(copy["fallback.permission.title"], { exact: true })).toBeVisible();
          await expect(panel).toContainText(copy["actions.errorForbidden"]);
          await location(patient);
          break;
      }

      expect(mutations.map(url => new URL(url).pathname)).toEqual(manualSave ? [manualSave] : []);
      const dock = page.locator(".formy-dock");
      await expect(dock).toHaveCount(1);
      const blockingDialog = page.locator('[role="dialog"][aria-modal="true"]:visible').last();
      if (await blockingDialog.isVisible()) {
        if (await panel.isVisible()) {
          const surface = await blockingDialog.boundingBox();
          const chat = await panel.boundingBox();
          expect(surface && chat && surface.x + surface.width <= chat.x).toBe(true);
        } else {
          await expect(dock.locator(".formy-pet")).toBeHidden();
        }
        await expect(blockingDialog.getByRole("button").first()).toBeVisible();
      } else {
        // The side panel is fixed. Its positioning wrapper has no box in drawer mode.
        if (await dock.getAttribute("data-placement") === "drawer") await expect(panel).toBeVisible();
        else await expect(dock.locator(".formy-pet")).toBeVisible();
      }
      if (["createPatient", "createVisit", "editAndMove", "patientVisits", "provider"].includes(scenario)) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (scenario !== "createPatient" && scenario !== "createVisit") await page.screenshot({ path: info.outputPath(lang + "-" + scenario + ".png") });
      }
      expect(session.business).toBeGreaterThan(0);
    });
  }
}
