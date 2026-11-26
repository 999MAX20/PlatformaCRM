import test from "node:test";
import assert from "node:assert/strict";
import { outsideOpeningHours, scheduleComparisonDates } from "../../src/features/voice/scheduleWarnings.ts";
const interval = (start, end) => ({ start, end });

test("both outer boundaries and internal closing gaps are precise", () => {
  assert.deepEqual(outsideOpeningHours([interval("08:00", "20:00")], [interval("09:00", "12:00"), interval("13:00", "19:00")]),
    [interval("08:00", "09:00"), interval("12:00", "13:00"), interval("19:00", "20:00")]);
});
test("contained and adjacent opening intervals never invent conflicts", () => {
  const opening = [interval("12:00", "19:00"), interval("09:00", "12:00")];
  assert.deepEqual(outsideOpeningHours([interval("09:00", "19:00")], opening), []);
  assert.deepEqual(outsideOpeningHours([interval("10:00", "11:00")], opening), []);
  assert.equal(opening[0].start, "12:00");
});
test("closed day, disjoint shifts and invalid input stay distinct", () => {
  const shift = [interval("09:00", "12:00"), interval("18:00", "20:00")];
  assert.deepEqual(outsideOpeningHours(shift, []), shift);
  assert.deepEqual(outsideOpeningHours(shift, [interval("10:00", "19:00")]), [interval("09:00", "10:00"), interval("19:00", "20:00")]);
  assert.deepEqual(outsideOpeningHours([interval("18:00", "09:00")], []), []);
});
test("weekly comparison uses selected weekdays on or after effective date", () => {
  assert.deepEqual(scheduleComparisonDates("2030-01-09", [0, 2, 4, 2]), ["2030-01-14", "2030-01-09", "2030-01-11"]);
  assert.deepEqual(scheduleComparisonDates("2030-02-31", [0]), []);
  assert.deepEqual(scheduleComparisonDates("", [0]), []);
});
