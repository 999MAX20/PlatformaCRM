import assert from "node:assert/strict";
import test from "node:test";
import { readdir } from "node:fs/promises";
import { dentalAppointmentCopy } from "../../src/features/medical/dentalAppointmentCopy.ts";
import { patientRoute, patientTemplate } from "../../src/features/medical/patientTerminology.ts";
import { recordReturnPath } from "../../src/features/calendar/recordFilters.ts";
import { staffLabelKey } from "../../src/lib/staffPosition.ts";
import { clients as ru } from "../../src/lib/i18n/ru/clients.ts";
import { clients as kk } from "../../src/lib/i18n/kk/clients.ts";
import { clients as en } from "../../src/lib/i18n/en/clients.ts";
import { calendar as calendarRu } from "../../src/lib/i18n/ru/calendar.ts";
import { calendar as calendarKk } from "../../src/lib/i18n/kk/calendar.ts";
import { calendar as calendarEn } from "../../src/lib/i18n/en/calendar.ts";

test("dental routes preserve IDs, query, hash; core routes remain neutral", () => {
  for (const suffix of ["", "/164", "?page=2&search=test", "/164?tab=files#entry"]) {
    assert.equal(patientRoute(`/app/clients${suffix}`, true), `/app/patients${suffix}`);
    assert.equal(patientRoute(`/app/patients${suffix}`, false), `/app/clients${suffix}`);
    assert.equal(patientRoute(`/app/clients${suffix}`, false), `/app/clients${suffix}`);
    assert.equal(patientRoute(`/app/patients${suffix}`, true), `/app/patients${suffix}`);
  }
});

test("routing does not rewrite external URLs, nested strings or similarly named routes", () => {
  for (const path of ["https://example.test/app/clients", "//example.test/app/clients", "/app/clients-export", "/api/clients/", "/app/appointments?return=/app/clients"]) {
    assert.equal(patientRoute(path, true), path);
  }
});

test("appointment return accepts patient pages but rejects external/unsafe paths", () => {
  assert.equal(recordReturnPath("/app/patients/164?tab=visits"), "/app/patients/164?tab=visits");
  for (const value of ["//evil.test", "/app/patients-other", "/app/patients/1\n", "/app/patients/1/../../settings"]) {
    assert.equal(recordReturnPath(value), "/app/appointments");
  }
});

test("patient labels retain grammatical endings and placeholders in RU/KK/EN", () => {
  assert.equal(patientTemplate("clients.pageBack", "Назад к клиентам"), "Назад к пациентам");
  assert.equal(patientTemplate("clients.title", "Клиенттер"), "Пациенттер");
  assert.equal(patientTemplate("clients.title", "Clients"), "Patients");
  assert.equal(patientTemplate("clients.notice", "Клиент {client_name}: {count} клиентов"), "Пациент {client_name}: {count} пациентов");
  assert.equal(patientTemplate("clients.baseTitle", "Клиентская база"), "База пациентов");
});

test("technical and public terminology stays unchanged", () => {
  assert.equal(patientTemplate("integrations.oauthClient", "Client ID"), "Client ID");
  assert.equal(patientTemplate("signup.client", "Клиент"), "Клиент");
  assert.equal(patientTemplate("platform.client", "Client"), "Client");
});

test("dental staff titles use the clinic position and keep other meanings separate", () => {
  assert.equal(patientTemplate("settings.role.owner", "Владелец", "ru"), "Директор");
  assert.equal(patientTemplate("medical.roles.kind.reception", "Reception", "en"), "Administrator");
  assert.equal(patientTemplate("medical.reception.send", "Передать на ресепшн", "ru"), "Передать администратору");
  assert.equal(patientTemplate("management.specialists", "Мамандар", "kk"), "Дәрігерлер");
  assert.equal(patientTemplate("calendar.dayByStaff", "По специалистам", "ru"), "По врачам");
  assert.equal(patientTemplate("appointment.resource", "{специалист}: Специалист", "ru"), "{специалист}: Врач");
  assert.equal(patientTemplate("conversations.owner", "Владелец", "ru"), "Владелец");
  assert.equal(patientTemplate("medical.booking.phoneRole", "Нөмір иесі", "kk"), "Нөмір иесі");
  assert.equal(staffLabelKey({ role: "owner", staff_position: "doctor" }, true), "settings.role.owner");
  assert.equal(staffLabelKey({ role: "employee", suggested_staff_position: "doctor" }, true), "settings.table.position.doctor");
  assert.equal(staffLabelKey({ role: "employee", staff_position: "assistant", suggested_staff_position: "doctor" }, true), "settings.table.position.assistant");
  assert.equal(staffLabelKey({ role: "employee" }, true), "settings.table.unclassified");
  assert.equal(staffLabelKey({ role: "employee", staff_position: "accountant" }, true), "settings.table.position.accountant");
  assert.equal(staffLabelKey({ role: "employee", staff_position: "doctor" }, false), "settings.redesign.employee");
});

test("dental denials point to the director and Employees while preserving the action and resource", () => {
  for (const [language, employeeLabel] of [["ru", "Сотрудники"], ["kk", "Қызметкерлер"], ["en", "Employees"]]) {
    const detailed = patientTemplate("permissions.forbidden", "{resource} {action}", language);
    const general = patientTemplate("routeError.forbidden", "Denied", language);
    assert.deepEqual(detailed.match(/\{[^}]+\}/g)?.sort(), ["{action}", "{resource}"]);
    for (const value of [general, detailed]) {
      assert.match(value, /директор|director/i);
      assert.ok(value.includes(employeeLabel));
    }
  }
});

test("dental appointment labels distinguish visits from medical records and booking", () => {
  assert.equal(patientTemplate("nav.appointments", "Записи", "ru"), "Приёмы");
  assert.equal(patientTemplate("appointments.create", "Создать запись", "ru"), "Создать приём");
  assert.equal(patientTemplate("nav.appointments", "Жазбалар", "kk"), "Қабылдаулар");
  assert.equal(patientTemplate("nav.appointments", "Appointments", "en"), "Appointments");
  assert.equal(patientTemplate("medical.clinical.note", "Запись приёма", "ru"), "Запись приёма");
  assert.equal(patientTemplate("clients.pageBook", "Записать на приём", "ru"), "Записать на приём");
  assert.equal(patientTemplate("voice.discardRecording", "Отменить запись", "ru"), "Отменить запись");
});

test("each dental override uses an existing locale key and preserves placeholders", async () => {
  for (const [language, overrides] of Object.entries(dentalAppointmentCopy)) {
    const directory = new URL(`../../src/lib/i18n/${language}/`, import.meta.url);
    const dictionaries = await Promise.all((await readdir(directory)).filter(file => file.endsWith(".ts"))
      .map(file => import(new URL(file, directory).href)));
    const original = Object.assign({}, ...dictionaries.flatMap(dictionary => Object.values(dictionary)));
    for (const [key, value] of Object.entries(overrides)) {
      assert.equal(typeof original[key], "string", `${language}: ${key}`);
      assert.deepEqual(value.match(/\{[^}]+\}/g)?.sort(), original[key].match(/\{[^}]+\}/g)?.sort(), key);
    }
  }
});

test("all client dictionary templates are adapted without mutating core dictionaries", () => {
  for (const dictionary of [ru, kk, en, calendarRu, calendarKk, calendarEn]) {
    const original = JSON.stringify(dictionary);
    for (const [key, value] of Object.entries(dictionary)) {
      const result = patientTemplate(key, value);
      assert.doesNotMatch(result, /клиент|\bclients?\b|\bcustomers?\b/iu, key);
      assert.deepEqual(result.match(/\{[^}]+\}/g), value.match(/\{[^}]+\}/g), key);
    }
    assert.equal(JSON.stringify(dictionary), original);
  }
});
