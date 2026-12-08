import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { patientTemplate } from "../../src/features/medical/patientTerminology.ts";

function load(path) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports });
  return exports;
}
const { notificationPresentation, cardEventGroups } = load("../../src/lib/notificationPresentation.ts");
const base = { category: "tasks", kind: "work", text: "PRIVATE SNAPSHOT", message_params: { patient: "PRIVATE NAME" }, action_url: "/app/tasks?task=1" };

test("all 55 typed events have safe titles, descriptions and actions in three locales", () => {
  assert.equal(Object.keys(cardEventGroups).length, 55);
  for (const locale of ["ru", "en", "kk"]) {
    const { notifications: notificationCards } = load(`../../src/lib/i18n/${locale}/notifications.ts`);
    const translate = key => {
      assert.ok(notificationCards[key], `${locale}: ${key}`);
      return notificationCards[key];
    };
    for (const event_code of Object.keys(cardEventGroups)) {
      const result = notificationPresentation({ ...base, event_code }, translate);
      assert.equal(result.typed, true);
      assert.ok(result.title && result.body && result.action);
      assert.ok(!JSON.stringify(result).includes("PRIVATE"));
    }
  }
});

test("legacy and unknown types never replay private snapshots or infer a transition", () => {
  for (const event_code of [undefined, "", "task-private-details", "constructor", "__proto__"]) {
    const content = notificationPresentation({ ...base, event_code }, key => key);
    assert.equal(content.typed, false);
    assert.equal(content.body, "notification.card.fallback.body");
    assert.ok(!JSON.stringify(content).includes("PRIVATE"));
  }
});

test("unavailable action opens notification details and announcement opens its reader", () => {
  const noLink = notificationPresentation({ ...base, event_code: "task-assigned", action_url: "" }, key => key);
  assert.equal(noLink.action, "notification.openArrival");
  const announcement = notificationPresentation({ ...base, kind: "announcement", event_code: "announcement-published", action_url: "" }, key => key);
  assert.equal(announcement.action, "notification.card.announcement-published.action");
});

test("approved dental wording is scoped and does not alter the shared catalogue", () => {
  for (const [locale, client, patient] of [["ru", "Клиент", "Пациент"], ["en", "Client", "Patient"], ["kk", "Клиент", "Пациент"]]) {
    const { notifications: notificationCards } = load(`../../src/lib/i18n/${locale}/notifications.ts`);
    const key = "notification.card.patient-confirmed.title";
    assert.ok(notificationCards[key].includes(client));
    assert.ok(patientTemplate(key, notificationCards[key], locale).includes(patient));
    assert.ok(notificationCards[key].includes(client));
  }
});

test("action labels match the authorized destination for patient replies and clinician reception results", () => {
  assert.equal(notificationPresentation({ ...base, event_code: "patient-reschedule" }, key => key).action, "notification.card.task-created.action");
  assert.equal(notificationPresentation({ ...base, event_code: "reception-booked", action_url: "/app/clients/7" }, key => key).action, "notification.card.patient.action");
});
