import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../../src/components/ui/calendarText.ts", import.meta.url), "utf8");
const exports = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports });
const { maskCalendarText, parseCalendarText, calendarText, calendarCaret } = exports;

test("numeric typing, pasted date and datetime have the same mask", () => {
  assert.equal(maskCalendarText("12122002"), "12.12.2002");
  assert.equal(maskCalendarText("12.12.2002"), "12.12.2002");
  assert.equal(maskCalendarText("121220021212", true), "12.12.2002 12:12");
  assert.equal(maskCalendarText("12.12.2002, 12:12", true), "12.12.2002 12:12");
  assert.equal(maskCalendarText("121"), "12.1");
  assert.equal(maskCalendarText("121220021212extra99", true), "12.12.2002 12:12");
});
test("calendar validity rejects impossible and partial dates without normalizing them", () => {
  for (const value of ["31.04.2026", "29.02.2025", "00.12.2026", "12.13.2026", "12.12.0000", "12.12.20"]) assert.equal(parseCalendarText(value), null);
  assert.equal(parseCalendarText("29.02.2024"), "2024-02-29");
  assert.equal(parseCalendarText(""), "");
});
test("datetime keeps local ISO semantics and validates the clock", () => {
  assert.equal(parseCalendarText("12.12.2002 12:12", true), "2002-12-12T12:12");
  assert.equal(parseCalendarText("12.12.2002 24:00", true), null);
  assert.equal(parseCalendarText("12.12.2002 12:60", true), null);
  assert.equal(parseCalendarText("12.12.2002", true), null);
  assert.equal(calendarText("2002-12-12T12:12"), "12.12.2002 12:12");
  assert.equal(calendarText("2002-12-12"), "12.12.2002");
});
test("caret follows digit positions rather than jumping to the end", () => {
  assert.equal(calendarCaret("12.12.2002", 3), 4);
  assert.equal(calendarCaret("12.12.2002 12:12", 11), 15);
  assert.equal(calendarCaret("", 0), 0);
});
