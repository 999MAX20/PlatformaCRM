import assert from "node:assert/strict";
import test from "node:test";
import { isMinorOnVisit, reminderBeforeVisit } from "../../src/components/forms/bookingDateRules.ts";

test("booking uses the local visit day, including rescheduling across the eighteenth birthday", () => {
  assert.equal(isMinorOnVisit("2012-06-12", "2030-06-11"), true);
  assert.equal(isMinorOnVisit("2012-06-12", "2030-06-12"), false);
  assert.equal(isMinorOnVisit("2012-06-12", "2030-06-13"), false);
  assert.equal(isMinorOnVisit("2012-02-29", "2030-02-28"), true);
  assert.equal(isMinorOnVisit("2012-02-29", "2030-03-01"), false);
  assert.equal(isMinorOnVisit("", "2030-06-12"), false);
  assert.equal(isMinorOnVisit("2012-06-12"), false);
});

test("relative reminder follows the start across dates, independent of browser time zone", () => {
  assert.equal(reminderBeforeVisit("2030-01-01T01:45:00+05:00", 2), "2029-12-31T18:45:00.000Z");
  assert.equal(reminderBeforeVisit("2030-01-01T02:45:00+05:00", 2), "2029-12-31T19:45:00.000Z");
  assert.equal(reminderBeforeVisit("2030-01-01T02:45:00+05:00", 24), "2029-12-30T21:45:00.000Z");
  assert.equal(reminderBeforeVisit("", 2), "");
  assert.equal(reminderBeforeVisit("2030-01-01T12:45:00Z", 0), "");
});
