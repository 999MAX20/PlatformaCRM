import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useI18n } from "../../lib/i18n";
import { cn } from "../../lib/cn";
import { Button } from "./Button";
import { Select } from "./Select";
import { CalendarPopover } from "./CalendarPopover";
import { calendarText } from "./calendarText";
import { calendarYears, type CalendarYearRange } from "./calendarYears";

export type DateRangeValue = { from: string; to: string };
const asDate = (value: string) => new Date(`${value}T12:00:00Z`);
const keyOf = (value: Date) => value.toISOString().slice(0, 10);
export function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = asDate(value);
  return Number.isFinite(date.getTime()) && keyOf(date) === value;
}
function shift(value: string, days: number) {
  const date = asDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return keyOf(date);
}

/** Date-only control. API boundaries are resolved in the business timezone, not the browser's. */
export function DateRangePicker({ label, value, onChange, today, range = true, inline = false, allowClear = true, compact: _compact = true, showHint = false, disabled = false, allowOpenEnded = false, min, max, yearRange, hideLabel = false, longDate = false, hideOutsideDays = false, onVisibleRangeChange, describeDay }: {
  label: string;
  hideLabel?: boolean;
  longDate?: boolean;
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  today: string;
  range?: boolean;
  inline?: boolean | "mini";
  hideOutsideDays?: boolean;
  allowClear?: boolean;
  compact?: boolean;
  showHint?: boolean;
  disabled?: boolean;
  allowOpenEnded?: boolean;
  min?: string;
  max?: string;
  yearRange?: CalendarYearRange;
  onVisibleRangeChange?: (range: DateRangeValue) => void;
  describeDay?: (day: string) => { description: string; className?: string } | undefined;
}) {
  const { t, language } = useI18n();
  const locale = language === "kk" ? "kk-KZ" : language === "en" ? "en-GB" : "ru-RU";
  const selectedDay = isCalendarDate(value.from) ? value.from : isCalendarDate(value.to) ? value.to : today;
  const initialDay = min && selectedDay < min ? min : max && selectedDay > max ? max : selectedDay;
  const mini = inline === "mini";
  const trigger = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(initialDay.slice(0, 7));
  const [focusDay, setFocusDay] = useState(initialDay);
  const [choosingEnd, setChoosingEnd] = useState(false);
  const [viewedSelection, setViewedSelection] = useState(initialDay);
  if (mini && viewedSelection !== initialDay) {
    setViewedSelection(initialDay);
    setMonth(initialDay.slice(0, 7));
    setFocusDay(initialDay);
  }
  const format = (date: string) => !isCalendarDate(date) ? date : new Intl.DateTimeFormat(locale, { day: "numeric", month: language === "kk" ? "numeric" : "short", year: "numeric", timeZone: "UTC" }).format(asDate(date));
  const display = !range && value.from ? (longDate
    ? new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(asDate(value.from))
    : calendarText(value.from)) : value.from && value.to ? `${calendarText(value.from)} – ${calendarText(value.to)}`
    : value.from ? `${t("crmFilters.from")} ${format(value.from)}`
      : value.to ? `${t("crmFilters.to")} ${format(value.to)}` : t("crmFilters.anyDate");
  const first = asDate(`${month}-01`);
  const offset = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, index) => shift(`${month}-01`, index - offset));
  const monthStart = keyOf(first);
  const monthEnd = shift(monthStart, days - 1);
  const visibleFrom = hideOutsideDays ? monthStart : cells[0];
  const visibleTo = shift(hideOutsideDays ? monthEnd : cells[cells.length - 1], 1);
  useEffect(() => onVisibleRangeChange?.({ from: visibleFrom, to: visibleTo }), [onVisibleRangeChange, visibleFrom, visibleTo]);
  const year = first.getUTCFullYear();
  const years = calendarYears(today, year, [value.from, value.to], yearRange, min, max);
  const months = Array.from({ length: 12 }, (_, index) => ({ value: String(index + 1).padStart(2, "0"), label: t(`calendar.month.${index + 1}`) }));
  function close() { setOpen(false); trigger.current?.focus(); }
  function moveMonth(delta: number) {
    const next = new Date(Date.UTC(year, first.getUTCMonth() + delta, 1));
    setMonth(keyOf(next).slice(0, 7));
    setFocusDay(keyOf(next));
  }
  function select(day: string) {
    if (!range) { onChange({ from: day, to: day }); close(); return; }
    if (!choosingEnd) { onChange({ from: day, to: "" }); setChoosingEnd(true); }
    else { onChange(day < value.from ? { from: day, to: value.from } : { from: value.from, to: day }); setChoosingEnd(false); close(); }
  }
  function moveDay(delta: number) {
    const day = shift(initialDay, delta);
    setMonth(day.slice(0, 7));
    setFocusDay(day);
    select(day);
  }
  function focusDate(day: string) {
    day = min && day < min ? min : max && day > max ? max : day;
    setMonth(day.slice(0, 7)); setFocusDay(day);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>(`[data-date="${day}"]`)?.focus());
  }
  // The booking date shares its row with two time fields. Size it by the cell, not the viewport.
  if (!inline) return <div className={cn("min-w-0 space-y-1.5", !range && !longDate && "[.visit-time_&]:@container/booking-date")}>
    <span id={`${id}-label`} className={hideLabel ? "sr-only" : "block text-sm font-medium text-platforma-text"}>{label}</span>
    <Button ref={trigger} disabled={disabled} data-calendar-trigger type="button" variant="secondary" aria-labelledby={`${id}-label ${id}-value`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      className={cn("min-h-11 max-w-full justify-between gap-2 text-left", range ? "w-[272px]" : longDate ? "w-auto"
        : "w-44 @max-[132px]/booking-date:px-1.5! @max-[132px]/booking-date:gap-1! @max-[132px]/booking-date:flex-wrap")}
      onClick={() => setOpen(current => !current)}>
      <span id={`${id}-value`} className="min-w-0 whitespace-normal text-sm @max-[112px]/booking-date:text-[13px]">{display}</span>
      <CalendarDays size={17} className="shrink-0 text-platforma-subtle @max-[132px]/booking-date:size-3.5" />
    </Button>
    {open && !disabled && <DatePickerPanel id={id} anchor={trigger} label={label} value={value} today={today} range={range} allowClear={allowClear} allowOpenEnded={allowOpenEnded} min={min} max={max} yearRange={yearRange} hideOutsideDays={hideOutsideDays}
      onApply={next => { onChange(next); close(); }} onClose={restore => { setOpen(false); if (restore !== false) trigger.current?.focus(); }} />}
  </div>;
  return <div className="min-w-0 space-y-1.5" onKeyDown={event => {
    if (event.key === "Escape" && event.defaultPrevented) { event.stopPropagation(); return; }
    if (event.key === "Escape" && !inline && open && !(event.target instanceof Element && event.target.closest('[role="combobox"][aria-expanded="true"]'))) {
      event.preventDefault(); event.stopPropagation(); close();
    }
  }}>
    {inline || open ? <div id={id} role="group" aria-label={label} className={cn("rounded-card", inline ? "bg-inherit" : "border border-platforma-border bg-surface-card p-3 shadow-card")}>
      <div className={mini ? "mb-1.5 flex items-center justify-between" : "platforma-calendar-navigation mb-2"}>
        <Button type="button" size="icon" variant="ghost" className={cn("w-8 shrink-0", mini ? "h-8 min-h-8" : "h-11")} aria-label={t("crmFilters.previousMonth")} onClick={() => moveMonth(-1)}><ChevronLeft size={17} /></Button>
        {mini ? <span className="text-center text-sm font-semibold text-platforma-ink" aria-live="polite">{t(`calendar.month.${first.getUTCMonth() + 1}`)} {year}</span> : <>
          <div className="platforma-calendar-month min-w-0"><Select className="platforma-calendar-select" aria-label={t("crmFilters.month")} value={month.slice(5)} options={months} onChange={event => { setMonth(`${year}-${event.target.value}`); setFocusDay(`${year}-${event.target.value}-01`); }} /></div>
          <div className="platforma-calendar-year min-w-0"><Select className="platforma-calendar-select" aria-label={t("crmFilters.year")} value={year} options={years.map(item => ({ value: item, label: String(item) }))} onChange={event => { const nextYear = event.target.value.padStart(4, "0"); setMonth(`${nextYear}-${month.slice(5)}`); setFocusDay(`${nextYear}-${month.slice(5)}-01`); }} /></div>
        </>}
        <Button type="button" size="icon" variant="ghost" className={cn("w-8 shrink-0", mini ? "h-8 min-h-8" : "h-11")} aria-label={t("crmFilters.nextMonth")} onClick={() => moveMonth(1)}><ChevronRight size={17} /></Button>
      </div>
      {range && <p role="status" className={showHint ? "mb-2 text-xs text-platforma-subtle" : "sr-only"}>{t(choosingEnd ? "crmFilters.chooseEnd" : "crmFilters.chooseStart")}</p>}
      <div className="grid grid-cols-7 text-center text-xs text-platforma-muted">{["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map(day => <span key={day} className={mini ? "py-1" : "py-2"}>{t(`weekday.${day}Short`)}</span>)}</div>
      <div ref={grid} role="grid" aria-label={label} className={mini ? "space-y-0.5" : "space-y-1"}>
        {Array.from({ length: cells.length / 7 }, (_, row) => <div key={row} role="row" className="grid grid-cols-7">{cells.slice(row * 7, row * 7 + 7).map((day, column) => {
          const outsideMonth = day.slice(0, 7) !== month;
          if (hideOutsideDays && outsideMonth) return <span key={day} aria-hidden="true" />;
          const selected = day === value.from || day === value.to;
          const within = Boolean(value.from && value.to && day >= value.from && day <= value.to);
          const disabled = Boolean((min && day < min) || (max && day > max));
          const details = describeDay?.(day);
          return <button key={day} type="button" role="gridcell" data-date={day} tabIndex={day === focusDay ? 0 : -1} aria-label={format(day)} aria-selected={selected || within} aria-current={day === today ? "date" : undefined}
            aria-colindex={hideOutsideDays ? column + 1 : undefined}
            disabled={disabled} title={details?.description} aria-description={details?.description}
            className={cn("platforma-focus-ring relative min-w-0 rounded-control tabular-nums disabled:cursor-not-allowed disabled:text-disabled-content disabled:bg-disabled-surface",
              mini ? "h-7 text-xs transition-colors" : "h-11 text-sm transition",
              !selected && !details?.className && "hover:bg-surface-hover", outsideMonth && !details?.className && "text-platforma-muted",
              within && !selected && !details?.className && "bg-brand-50", details?.className,
              selected && (details ? "font-bold text-platforma-ink ring-2 ring-inset ring-brand-700" : "bg-brand-600 font-semibold text-white hover:bg-brand-700"),
              day === today && "underline decoration-2 underline-offset-4", !selected && day === today && "font-semibold")}
            onClick={() => {
              if (mini && outsideMonth) focusDate(day);
              else setFocusDay(day);
              select(day);
            }} onKeyDown={event => {
              const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
              if (delta !== undefined) { event.preventDefault(); focusDate(shift(day, delta)); }
              if (event.key === "Home" || event.key === "End") {
                event.preventDefault();
                const weekday = (asDate(day).getUTCDay() + 6) % 7;
                const edge = shift(day, event.key === "Home" ? -weekday : 6 - weekday);
                if (hideOutsideDays && edge < monthStart) focusDate(monthStart);
                else if (hideOutsideDays && edge > monthEnd) focusDate(monthEnd);
                else focusDate(edge);
              }
              if (event.key === "PageUp" || event.key === "PageDown") { event.preventDefault(); const date = asDate(day); focusDate(keyOf(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + (event.key === "PageUp" ? -1 : 1), 1)))); }
            }}>{asDate(day).getUTCDate()}</button>;
        })}</div>)}
      </div>
      {mini && <div className="mt-1.5 flex items-center justify-between">
        <Button type="button" size="icon" variant="ghost" className="h-8 min-h-8 w-8 shrink-0" aria-label={t("calendar.previousDay")} disabled={Boolean(min && initialDay <= min)} onClick={() => moveDay(-1)}><ChevronLeft size={17} /></Button>
        <Button type="button" variant="ghost" size="sm" className="min-h-8" onClick={() => { setMonth(today.slice(0, 7)); setFocusDay(today); select(today); }}>{t("calendar.today")}</Button>
        <Button type="button" size="icon" variant="ghost" className="h-8 min-h-8 w-8 shrink-0" aria-label={t("calendar.nextDay")} disabled={Boolean(max && initialDay >= max)} onClick={() => moveDay(1)}><ChevronRight size={17} /></Button>
      </div>}
      {(range && allowClear) && <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-platforma-border pt-2">
        {range && allowClear && <Button type="button" size="sm" variant="ghost" onClick={() => { onChange({ from: "", to: "" }); setChoosingEnd(false); close(); }}><X size={14} />{t("common.clear")}</Button>}
      </div>}
    </div> : null}
  </div>;
}

export function DatePickerPanel({ anchor, label, value, today, onApply, onClose, range = true, allowClear = false, allowOpenEnded = false, validate, validationMessage, min, max, yearRange, id, testId, hideOutsideDays }: {
  anchor: RefObject<HTMLElement | null>; label: string; value: DateRangeValue; today: string;
  onApply: (value: DateRangeValue) => void; onClose: (restoreFocus?: boolean) => void;
  range?: boolean; allowClear?: boolean; allowOpenEnded?: boolean; validate?: (value: DateRangeValue) => boolean;
  validationMessage?: string;
  min?: string; max?: string; id?: string; testId?: string;
  yearRange?: CalendarYearRange;
  hideOutsideDays?: boolean;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  const empty = !draft.from && !draft.to;
  const validDay = (day: string) => isCalendarDate(day) && (!min || day >= min) && (!max || day <= max);
  const validBounds = (!draft.from || validDay(draft.from)) && (!draft.to || validDay(draft.to));
  const ordered = !draft.from || !draft.to || draft.from <= draft.to;
  const complete = Boolean(draft.from && draft.to);
  const valid = ((allowClear && empty) || (!empty && validBounds && ordered && (complete || allowOpenEnded)))
    && (!validate || validate(draft));
  return <CalendarPopover anchor={anchor} label={label} id={id} testId={testId} onClose={onClose}>
    <DateRangePicker inline compact range={range} allowClear={false} label={label} value={draft} today={today} min={min} max={max} yearRange={yearRange} hideOutsideDays={hideOutsideDays}
      onChange={next => { setDraft(next); if (!range) onApply(next); }} />
    {!valid && validationMessage ? <p role="alert" className="mt-2 text-sm text-platforma-danger">{validationMessage}</p> : null}
    <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-platforma-border pt-3">
      {allowClear && <Button type="button" variant="ghost" className="mr-auto min-h-11" onClick={() => range ? setDraft({ from: "", to: "" }) : onApply({ from: "", to: "" })}>{t("common.clear")}</Button>}
      <Button type="button" variant="secondary" className="min-h-11" onClick={() => onClose()}>{t("common.cancel")}</Button>
      {range && <Button type="button" className="min-h-11" disabled={!valid} onClick={() => { if (valid) onApply(draft); }}>{t("crmFilters.apply")}</Button>}
    </div>
  </CalendarPopover>;
}
