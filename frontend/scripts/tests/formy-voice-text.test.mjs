import assert from "node:assert/strict";
import test from "node:test";
import { formyVoiceText } from "../../src/features/voice/formyVoiceText.ts";

test("normalizes spoken names even when the transcription lacks punctuation", () => {
  const examples = [
    ["привет форме как дела", "привет, Formy, как дела"],
    ["в форме а сколько стоит удаление зуба у нас в клинике", "Formy, а сколько стоит удаление зуба у нас в клинике"],
    ["в форме скажи сколько стоит удаление зуба", "Formy, скажи сколько стоит удаление зуба"],
    ["форма а сколько стоит первичная консультация", "Formy, а сколько стоит первичная консультация"],
    ["Добрый день в форме покажи записи", "Добрый день, Formy, покажи записи"],
    ["Форма, покажи расписание", "Formy, покажи расписание"],
    ["Форми как у тебя дела", "Formy, как у тебя дела"],
    ["Форми, как дела?", "Formy, как дела?"],
    ["Привет, Formy!", "Привет, Formy!"],
  ];
  for (const [transcript, expected] of examples) {
    assert.equal(formyVoiceText(transcript), expected, transcript);
    assert.equal(formyVoiceText(expected), expected, "normalization must be idempotent");
  }
});

test("preserves real CRM forms and words that only start like the assistant's name", () => {
  for (const transcript of [
    "Покажи данные в форме записи",
    "Добрый день в форме записи ошибка",
    "В форме где указана цена?",
    "В форме согласия где указана цена?",
    "Форма 057/у готова",
    "Форма, 058/у",
    "как дела в форме отчёта?",
    "Формируй отчёт",
    "Привет формы оплаты обновили",
  ]) {
    assert.equal(formyVoiceText(transcript), transcript);
  }
});

test("rejects silence, noise-only captions and transcripts with missing speech", () => {
  for (const transcript of ["", " …?! ", "[outro jingle]", "[MUSIC] (noise)", "[тишина]", "(тыныштық)",
    "Перенеси приём на [неразборчиво]", "Атын [түсініксіз] деп жаз", "[inaudible] at eleven"]) {
    assert.equal(formyVoiceText(transcript), "", transcript);
  }
});

test("keeps clear speech near a sound caption and short clarification answers", () => {
  assert.equal(formyVoiceText("[outro jingle] Форми, покажи задачи [шум] на сегодня"), "Formy, покажи задачи на сегодня");
  for (const transcript of ["Да", "Южный", "11:00", "057/у", "Иә", "Five", "покажи [согласие на приём]"]) {
    assert.equal(formyVoiceText(transcript), transcript);
  }
});
