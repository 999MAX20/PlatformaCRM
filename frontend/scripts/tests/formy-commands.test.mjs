import assert from "node:assert/strict";
import test from "node:test";
import { formyCommand } from "../../src/features/voice/navigationCommand.ts";
import { form057Period, requestedForm057Period } from "../../src/features/medical/documents/form057Period.ts";
import { formyRecoveryTopic, formyTurnRecovery } from "../../src/features/voice/formyTurnRecovery.ts";

test("Formy recovery offers one relevant workspace only for visible unresolved requests", () => {
  const failed = { status: "failed", redacted: false, completed_steps: 0, error_code: "voice_action_unavailable" };
  assert.equal(formyRecoveryTopic({ ...failed, message: "Удали приём из календаря" }, "/app/voice/history"), "calendar");
  assert.equal(formyRecoveryTopic({ ...failed, message: "Cancel every appointment" }, "/app/tasks"), "appointments");
  assert.equal(formyRecoveryTopic({ ...failed, message: "Тапсырмаларды жой" }, "/app/voice/history"), "tasks");
  assert.equal(formyRecoveryTopic({ ...failed, message: "Удали все" }, "/app/patients/4/visits"), "clients");
  assert.equal(formyRecoveryTopic({ ...failed, message: "Удали все" }, "/app/voice/history"), undefined);
  assert.equal(formyRecoveryTopic({ ...failed, message: "Удали пациента и задачи" }, "/app/calendar"), undefined);
  for (const state of [{ redacted: true }, { error_code: "access_changed" }, { error_code: "provider_unavailable" }, { completed_steps: 1 }]) {
    assert.equal(formyRecoveryTopic({ ...failed, ...state, message: "Удали пациента" }, "/app/patients"), undefined);
  }
});

test("Formy distinguishes request correction, retry and unavailable data", () => {
  const failed = { status: "failed", redacted: false, completed_steps: 0 };
  for (const error_code of ["voice_action_unavailable", "voice_one_operation", "invalid_action_plan"]) {
    assert.equal(formyTurnRecovery({ ...failed, error_code }).edit, true);
    assert.equal(formyTurnRecovery({ ...failed, error_code }).retry, false);
  }
  assert.deepEqual(formyTurnRecovery({ ...failed, error_code: "provider_unavailable" }), {
    edit: true, retry: true, message: "voice.error.turnInterrupted",
  });
  assert.equal(formyTurnRecovery({ ...failed, error_code: "provider_unavailable", completed_steps: 1 }).message, "agentChat.failedText");
  assert.deepEqual(formyTurnRecovery({ ...failed, error_code: "access_changed" }), {
    edit: false, retry: false, message: "agentChat.accessDenied",
  });
  assert.deepEqual(formyTurnRecovery({ ...failed, error_code: "provider_unavailable", redacted: true }), { edit: false, retry: false });
});

test("routes basic recording transcripts to CRM forms and selects name boundaries", () => {
  const pairs = [
    ["Создай пациента.", "createPatient"],
    ["Жаңа пациент қосыңыз.", "createPatient"],
    ["Создай прием.", "createVisit"],
    ["Қабылдау жасаңыз.", "createVisit"],
    ["Измени этот приём.", "editVisit"],
    ["Осы қабылдауды ауыстырыңыз.", "moveVisit"],
    ["Покажи приемы этого пациента.", "patientVisits"],
    ["Осы пациенттің медициналық картасын ашыңыз.", "medical"],
  ];
  for (const [phrase, kind] of pairs) assert.equal(formyCommand(phrase)?.kind, kind, phrase);
  assert.deepEqual(formyCommand("Айжан Омарова деген пациенттің картасын ашыңыз."), { kind: "patient", name: "Айжан Омарова" });
  assert.deepEqual(formyCommand("Открой карточку пациента Анна Иванова."), { kind: "patient", name: "Анна Иванова" });
});

test("composed, negated and data-bearing requests are not interpreted as CRM shortcuts", () => {
  for (const phrase of [
    "Не создавай пациента.",
    "Создай пациента и приём.",
    "Создай пациента Анна Иванова.",
    "Перенеси этот приём на завтра.",
    "Открой календарь и создай приём.",
    "Открой карточку пациента Иван Иванов и создай приём.",
    "Осы қабылдауды ауыстырмаңыз.",
  ]) assert.equal(formyCommand(phrase), undefined, phrase);
});

test("pre-visit shortcut recognises a scoped request in all supported locales", () => {
  for (const command of ["Покажи предвизитную сводку.", "Қабылдау алдындағы қорытындыны көрсетіңіз.", "Show the pre-visit summary."])
    assert.deepEqual(formyCommand(command, true), { kind: "previsit" });
  assert.equal(formyCommand("Покажи предвизитную сводку пациента Анна Иванова", true), undefined);
});

test("visit document gaps and the head review queue remain distinct dental commands", () => {
  for (const command of [
    "Какие документы по приёмам ещё не оформлены или не подписаны?",
    "Қабылдаулар бойынша қандай құжаттар ресімделмеген немесе қол қойылмаған?",
    "Which visit documents are unfinished or unsigned?",
  ]) {
    assert.deepEqual(formyCommand(command, true), { kind: "headDocumentGaps" });
    assert.equal(formyCommand(command, false), undefined);
  }
  assert.deepEqual(formyCommand("Какие документы ждут моей проверки?", true), { kind: "headDocumentQueue" });
});

test("role briefs, source review and workspaces resolve to explicit commands", () => {
  for (const [text, kind, dental] of [
    ["Что мешает завершить этот приём?", "completion", true],
    ["Покажи статус повторной записи", "followUpStatus", true],
    ["Қай үлгілер тексеруді күтеді?", "templateQueue", true],
    ["Show the medical document rules", "documentRules", true],
    ["Покажи сводку руководителя", "operationsBrief", false],
    ["Покажи финансовую сводку", "financeBrief", false],
    ["Покажи открытые сделки", "dealsList", false],
    ["Переназначь эту задачу", "reassignTask", false],
    ["Покажи обращения в поддержку", "supportStatus", false],
    ["Что с моими поручениями команде?", "issuedTasks", false],
    ["Show my purchase requests", "purchaseRequests", true],
  ]) {
    assert.deepEqual(formyCommand(text, dental), { kind });
    if (dental) assert.equal(formyCommand(text, false), undefined);
  }
});

test("task shortcuts distinguish read, create, edit and confirmed actions in each language", () => {
  const examples = {
    createTask: ["Создай задачу.", "Тапсырма қосыңыз.", "Create a task."],
    createReminder: ["Создай напоминание.", "Еске салғыш жасаңыз.", "Create a reminder."],
    todayTasks: ["Покажи мои задачи на сегодня.", "Бүгінгі тапсырмаларымды көрсетіңіз.", "Show my tasks for today."],
    overdueTasks: ["Покажи просроченные задачи.", "Мерзімі өткен тапсырмаларымды көрсетіңіз.", "Show my overdue tasks."],
    editTask: ["Измени срок этой задачи.", "Осы тапсырманы өзгертіңіз.", "Edit this task."],
    completeTask: ["Заверши эту задачу.", "Осы тапсырманы аяқтаңыз.", "Complete this task."],
    cancelTask: ["Отмени эту задачу.", "Осы тапсырманы болдырмаңыз.", "Cancel this task."],
  };
  for (const [kind, phrases] of Object.entries(examples)) {
    for (const phrase of phrases) assert.equal(formyCommand(phrase)?.kind, kind, phrase);
  }
  for (const phrase of ["Не завершай эту задачу.", "Отмени эту задачу и создай новую.", "Как создать задачу?"]) {
    assert.equal(formyCommand(phrase), undefined, phrase);
  }
});

test("dental knowledge and form actions remain localized and profile scoped", () => {
  const groups = {
    encounterHelp: ["Как заполнить одонтограмму?", "Қабылдауды аяқтау қалай?", "How do I complete the visit?"],
    assistantWorkflow: ["Как ассистенту подготовить документ?", "Ассистент қабылдауларын ашыңыз.", "Open assistant appointments"],
    form057: ["Где посмотреть 057/у за месяц?", "057/у нысанын ашыңыз.", "Open form 057"],
    form058Help: ["Как сохранить 058/у?", "058/у нысанын қалай сақтаймын?", "Where can I find form 058?"],
    form058: ["Проверь готовность 058/у", "Чего не хватает для 058/у?", "058/у нысанын ашыңыз.", "Check form 058 readiness"],
    saved058: ["Открой сохранённую 058/у", "Сақталған 058/у нысанын ашыңыз.", "Open the saved form 058"],
  };
  for (const [kind, samples] of Object.entries(groups)) {
    for (const text of samples) {
      assert.equal(formyCommand(text, true)?.kind, kind, text);
      assert.equal(formyCommand(text), undefined, text);
    }
  }
  for (const text of ["Не открывай 058/у", "Открой 058/у и подпиши её", "Подпиши 058/у", "Issue form 057"]) {
    assert.equal(formyCommand(text, true), undefined, text);
  }
});

test("Form 057 keeps an unambiguous report period across three command languages", () => {
  const expected = { date_from: "2026-11-01", date_to: "2026-11-30" };
  for (const phrase of ["Рассчитай 057/у с 01.11.2026 по 30.11.2026",
    "Calculate form 057 from 2026-11-01 to 2026-11-30",
    "057/у нысанын 01.11.2026 бастап 30.11.2026 дейін есептеңіз",
    "Где посмотреть 057/у за прошлый месяц?"]) {
    const command = formyCommand(phrase, true);
    assert.equal(command?.kind, "form057", phrase);
    assert.deepEqual(requestedForm057Period(command.periodText, "2026-12-03"), expected, phrase);
    assert.equal(formyCommand(phrase), undefined);
  }
  assert.deepEqual(requestedForm057Period("за прошлый месяц", "2028-03-01"), { date_from: "2028-02-01", date_to: "2028-02-29" });
  assert.deepEqual(requestedForm057Period("for last month", "2027-01-01"), { date_from: "2026-12-01", date_to: "2026-12-31" });
  for (const text of ["за месяц", "с 30.11.2026 по 01.11.2026", "с 29.02.2026 по 01.03.2026",
    "с 01.11.2026 по 02.12.2026", "с 01.11.2026 по 30.11.2026 и выпусти ведомость"]) {
    assert.equal(requestedForm057Period(text, "2026-12-03"), undefined, text);
  }
  assert.deepEqual(form057Period("2026-12-01", "2026-12-31"), { date_from: "2026-12-01", date_to: "2026-12-31" });
  assert.equal(form057Period("2026-12-01", "2027-01-01"), undefined);
});
