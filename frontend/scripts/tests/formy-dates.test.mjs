import assert from "node:assert/strict";
import test from "node:test";
import { formatFormyDate, formatFormyDatesInText } from "../../src/features/voice/formyDates.ts";

const zone = "Asia/Qyzylorda";

test("Formy shows deadlines in the business timezone with minutes before the full date", () => {
  assert.equal(formatFormyDate("2026-12-04T15:00:00+05:00", zone), "15:00 04.12.2026");
  assert.equal(formatFormyDate("2026-12-03T19:00:00Z", zone), "00:00 04.12.2026");
  assert.equal(formatFormyDate("2026-12-04T15:00:00", zone), "15:00 04.12.2026");
  assert.equal(formatFormyDate("2026-12-04", zone), "04.12.2026");
});

test("Formy formats dates in replies without changing links or already formatted times", () => {
  const question = "Подойдёт 2026-12-03T19:00:00Z или 04.12.2026, 08:30? /app/calendar?date=2026-12-04";
  const expected = "Подойдёт 00:00 04.12.2026 или 08:30 04.12.2026? /app/calendar?date=2026-12-04";
  assert.equal(formatFormyDatesInText(question, zone), expected);
  assert.equal(formatFormyDatesInText(expected, zone), expected);
});
