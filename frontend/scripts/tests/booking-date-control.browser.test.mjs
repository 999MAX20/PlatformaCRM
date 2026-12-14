import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const root = fileURLToPath(new URL("../..", import.meta.url));
const proof = process.env.BOOKING_DATE_PROOF;
const fixture = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { I18nProvider, useI18n } from "./src/lib/i18n";
  import { DateRangePicker } from "./src/components/ui/DateRangePicker";
  import { Input } from "./src/components/ui/Input";
  import { Select } from "./src/components/ui/Select";
  import { bookingRecordGrid, bookingScheduleArea, bookingScheduleRow } from "./src/components/forms/bookingRecordLayout";
  import { ClinicalHistoryFilters } from "./src/features/medical/ClinicalHistoryFilters";
  import "@fontsource-variable/manrope";
  import "@fontsource-variable/noto-sans";
  import "./src/features/calendar/components/booking.css";
  import "./src/features/calendar/components/bookingVisit.css";

  function Fixture() {
    const { t } = useI18n();
    const [date, setDate] = useState("2026-12-13");
    const [filters, setFilters] = useState({ date_from: date, date_to: date });
    if (location.pathname === "/history") return <ClinicalHistoryFilters value={filters} onChange={setFilters}
      options={{ branches: [], authors: [] }} loading={false} onApply={() => {}} onReset={() => {}} />;
    return <div className="platforma-dialog-surface booking-dialog" role="dialog" style={{ margin: "auto" }}>
      <div className="bk-scroll"><div className={bookingRecordGrid}>
        <div className="visit-column visit-patient" />
        <form className={bookingScheduleArea}>
          <div className={bookingScheduleRow}>
            <div className="min-w-0">
              <DateRangePicker label={t("appointment.date")} range={false} allowClear={false}
                value={{ from: date, to: date }} today="2026-12-13" onChange={v => setDate(v.from)} />
            </div>
            <Select label={t("branches.start")} options={[{ value: "10:00", label: "10:00" }]} />
            <Input label={t("branches.end")} value="10:30" readOnly />
          </div>
        </form>
        <div className="visit-column visit-links" />
      </div></div>
    </div>;
  }
  createRoot(document.querySelector("main")).render(<I18nProvider><Fixture /></I18nProvider>);
`;

// Measure the rendered digits. The flex item can be narrower than its text.
async function checkDate(page, trigger, expected, name) {
  await expect(trigger).toHaveText(expected);
  await page.evaluate(() => document.fonts.ready);
  const metrics = await trigger.evaluate(button => {
    const text = document.createRange();
    text.selectNodeContents(button.querySelector("span"));
    const digits = text.getBoundingClientRect();
    const icon = button.querySelector("svg").getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    const scroll = [document.documentElement, button.closest(".bk-scroll"), button.closest(".visit-time"), button];
    return {
      width: bounds.width, gap: icon.left - digits.right, lines: text.getClientRects().length,
      inside: digits.left >= bounds.left && icon.right <= bounds.right && icon.width > 0 &&
        icon.top < digits.bottom && digits.top < icon.bottom,
      overflow: Math.max(...scroll.map(el => el.scrollWidth - el.clientWidth)),
    };
  });
  if (proof) {
    console.log(name, JSON.stringify(metrics));
    await page.locator(".visit-time").screenshot({ path: join(proof, name + ".png") });
  }
  assert.ok(metrics.inside && metrics.lines === 1 && metrics.gap >= 2 && !metrics.overflow, JSON.stringify(metrics));
}

test("AB02-05: booking date and calendar icon", async t => {
  const from = join(root, "src/styles.css");
  const styles = await postcss([tailwind({ base: root })]).process(await readFile(from, "utf8"), { from });
  const bundle = await build({
    stdin: { contents: fixture, loader: "tsx", resolveDir: root }, jsx: "automatic", bundle: true,
    outfile: "fixture.js", write: false, loader: { ".woff2": "dataurl" }, define: { "import.meta.env": '{"MODE":"test"}' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  async function mount(ctx, lang, width, path = "/") {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 950 } });
    ctx.after(() => page.close());
    const url = "https://crm.invalid" + path;
    await page.route("**/*", route => route.request().url() === url
      ? route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="' + lang + '"><main></main></html>' })
      : route.abort());
    await page.goto(url);
    await page.evaluate(language => localStorage.setItem("ai_smb_language", language), lang);
    await page.addStyleTag({ content: styles.css });
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
    return page;
  }
  for (const [lang, label] of [["ru", "Дата"], ["kk", "Күні"]]) {
    // 105 px is the narrower first column captured in both pilot builds.
    for (const [width, narrow] of [[1440, false], [1440, true], [390, false]]) {
      const name = lang + "-" + width + (narrow ? "-compact" : "");
      await t.test(name, async ctx => {
        const page = await mount(ctx, lang, width);
        const trigger = page.locator("[data-calendar-trigger]");
        const panel = page.getByRole("dialog", { name: label, exact: true });
        if (narrow) await page.locator(".visit-time > :first-child").evaluate(el => el.style.maxWidth = "105px");
        await checkDate(page, trigger, "13.12.2026", name);
        await trigger.press("Enter");
        await expect(panel.locator('[data-date="2026-12-13"]')).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect(panel.locator('[data-date="2026-12-14"]')).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await expect(trigger).toBeFocused();
        await expect(trigger).toHaveText("13.12.2026");
        await trigger.click();
        await panel.locator('[data-date="2026-12-28"]').click();
        await expect(trigger).toBeFocused();
        await checkDate(page, trigger, "28.12.2026", name + "-selected");
        await trigger.press("Enter");
        await expect(panel.locator('[data-date="2026-12-28"]')).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect(panel.locator('[data-date="2026-12-29"]')).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(trigger).toBeFocused();
        await expect(trigger).toHaveText("29.12.2026");
      });
    }
  }
  await t.test("clinical history keeps a draft range until Apply", async ctx => {
    const page = await mount(ctx, "ru", 1440, "/history");
    const trigger = page.getByTestId("clinical-history-filters").locator("[data-calendar-trigger]");
    await trigger.click();
    const panel = page.getByRole("dialog");
    for (const day of ["2026-12-18", "2026-12-15"]) await panel.locator('[data-date="' + day + '"]').click();
    await expect(trigger).toHaveText("13.12.2026 – 13.12.2026");
    await panel.getByRole("button", { name: "Применить" }).click();
    await expect(trigger).toHaveText("15.12.2026 – 18.12.2026");
    await expect(trigger).toBeFocused();
  });
});
