import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../../src/features/calendar/calendarUtils.ts", import.meta.url), "utf8");
const constants = await readFile(new URL("../../src/features/calendar/calendarConstants.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
const calendarConstants = {};
vm.runInNewContext(ts.transpileModule(constants, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: calendarConstants });
vm.runInNewContext(outputText, { exports, require: () => calendarConstants });
const { shiftDateValue, formatPickerDate, getQueryView, getCalendarRange, getMonthDates, toDateInputValue } = exports;

test("calendar dates advance across year, month and leap-day boundaries", () => {
  assert.equal(shiftDateValue("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDateValue("2026-01-01", -1), "2025-12-31");
  assert.equal(shiftDateValue("2026-01-31", 1), "2026-02-01");
  assert.equal(shiftDateValue("2028-03-01", -1), "2028-02-29");
  assert.equal(shiftDateValue("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDateValue("2028-02-29", 1), "2028-03-01");
});

test("shared date picker label reflects the selected date in every supported locale", () => {
  for (const locale of ["ru", "kk", "en"]) {
    assert.match(formatPickerDate("2026-12-31", locale), /(?:31.*2026|2026.*31)/);
    assert.match(formatPickerDate("2030-10-08", locale), /(?:08.*2030|2030.*08)/);
  }
});

test("legacy year and list links use the month workspace", () => {
  for (const value of [null, "year", "list", "invalid"]) assert.equal(getQueryView(value), "month");
  assert.equal(getQueryView("day"), "day");
  assert.equal(getQueryView("week"), "week");
  assert.equal(getQueryView("month"), "month");
  assert.deepEqual(JSON.parse(JSON.stringify(getCalendarRange("2026-12-31", "week"))), { start: "2026-12-28", end: "2027-01-04" });
  assert.deepEqual(JSON.parse(JSON.stringify(getCalendarRange("2028-02-29", "month"))), { start: "2028-01-31", end: "2028-03-06" });
});

test("visible month includes real adjacent dates and fetches the same exclusive range", () => {
  for (let month = 1; month <= 12; month++) {
    const date = `2026-${String(month).padStart(2, "0")}-15`;
    const cells = getMonthDates(date);
    assert.equal(cells.length % 7, 0);
    assert.equal(cells[0].getDay(), 1);
    assert.equal(cells.at(-1).getDay(), 0);
    assert.equal(new Set(cells.map(toDateInputValue)).size, cells.length);
    assert.equal(getCalendarRange(date, "month").start, toDateInputValue(cells[0]));
    assert.equal(exports.shiftDateValue(toDateInputValue(cells.at(-1)), 1), getCalendarRange(date, "month").end);
  }
  const november = getMonthDates("2026-11-04");
  assert.equal(toDateInputValue(november[0]), "2026-10-26");
  assert.equal(toDateInputValue(november.at(-1)), "2026-12-06");
});

test("day queries use only the selected day, including leap day and year end", () => {
  for (const [start, end] of [["2020-02-29", "2020-03-01"], ["2028-02-28", "2028-02-29"], ["2030-12-31", "2031-01-01"]]) {
    assert.deepEqual({ ...getCalendarRange(start, "day") }, { start, end });
  }
});
