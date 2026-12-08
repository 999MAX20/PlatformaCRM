import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { timeline as ru } from "../../src/lib/i18n/ru/timeline.ts";
import { timeline as kk } from "../../src/lib/i18n/kk/timeline.ts";
import { timeline as en } from "../../src/lib/i18n/en/timeline.ts";

const exports = {};
const source = readFileSync(new URL("../../src/components/crm/drawers/timelineHelpers.ts", import.meta.url), "utf8");
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports, require: () => ({}) });
const { formatTimelineEventText } = exports;

for (const [language, dictionary] of Object.entries({ ru, kk, en })) {
  test(`known client and task history uses ${language} labels instead of server prose`, () => {
    const t = key => dictionary[key] ?? key;
    for (const event_type of ["client_created", "task_created", "task_completed"]) {
      assert.equal(formatTimelineEventText({ event_type, text: "Серверный текст" }, t), dictionary[`timeline.eventType.${event_type}`]);
    }
  });
}

test("existing plan label and unknown free text retain their original behavior", () => {
  const t = key => key === "crmCard.timelineEvent.visit_plan_changed" ? "Plan changed" : key;
  assert.equal(formatTimelineEventText({ event_type: "visit_plan_changed", text: "Old prose" }, t), "Plan changed");
  assert.equal(formatTimelineEventText({ event_type: "custom_note", text: "Customer supplied text" }, t), "Customer supplied text");
});
