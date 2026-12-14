import { calendarText } from "../../components/ui/calendarText";
import { CalendarDays, RotateCcw, Search } from "lucide-react";
import { categoryConfig } from "../../components/crm/drawers/timelineHelpers";
import { CrmListToolbar } from "../../components/crm/CrmListWorkspace";
import { Button } from "../../components/ui/Button";
import { DatePickerPanel, isCalendarDate, type DateRangeValue } from "../../components/ui/DateRangePicker";
import { dateInTimeZone } from "../../lib/format";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import type { TimelineFilters } from "../../types/timeline";
import { TimelineActorFilter } from "./TimelineActorFilter";
import { useId, useRef, useState } from "react";

export function TimelineToolbar({
  businessId,
  filters,
  onChange,
  onReset,
  onDateChange,
  timeZone,
}: {
  businessId: Id;
  filters: TimelineFilters;
  onChange: (key: keyof TimelineFilters, value: string | number) => void;
  onReset: () => void;
  onDateChange: (range: DateRangeValue) => void;
  timeZone: string;
}) {
  const { t } = useI18n();
  const anchor = useRef<HTMLButtonElement>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const closeCalendar = (restore = true) => { setCalendarOpen(false); if (restore) anchor.current?.focus(); };
  const formatDate = (date: string) => isCalendarDate(date) ? calendarText(date) : date;
  const dateLabel = filters.date_from && filters.date_to ? `${formatDate(filters.date_from)} — ${formatDate(filters.date_to)}` : filters.date_from ? `${t("crmFilters.from")} ${formatDate(filters.date_from)}` : filters.date_to ? `${t("crmFilters.to")} ${formatDate(filters.date_to)}` : t("timeline.chooseDate");
  const [expanded, setExpanded] = useState(false);
  const filterId = useId();
  const filterCount = [filters.category, filters.actor, filters.date_from, filters.date_to].filter(Boolean).length;
  const active = Boolean(
    filters.entity_id || filters.entity_type || filters.search ||
      filters.category ||
      filters.actor ||
      filters.date_from ||
      filters.date_to,
  );
  return (
    <CrmListToolbar testId="timeline-toolbar">
      {filters.entity_id ? <p className="w-full text-sm text-platforma-subtle">{t("timeline.object")} #{filters.entity_id}</p> : null}
      <div className="flex max-w-full items-center gap-2 [&>label]:min-w-0 max-lg:w-full max-lg:[&>label]:grow">
        <Input
          pageSearch className="lg:h-10 lg:min-h-10" aria-label={t("timeline.search")}
          placeholder={t("timeline.searchPlaceholder")}
          leftIcon={<Search size={18} />}
          type="search"
          maxLength={160}
          value={filters.search}
          onChange={(e) => onChange("search", e.target.value)}
        />
        <Button type="button" variant="secondary" className="lg:hidden" aria-expanded={expanded} aria-controls={filterId} onClick={() => setExpanded(value => !value)}>{t("timeline.filters")}{filterCount ? ` (${filterCount})` : ""}</Button>
      </div>
      <div id={filterId} className={`${expanded ? "flex" : "hidden"} w-full flex-wrap items-center gap-2 lg:contents`}>
      <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2 lg:flex lg:w-auto lg:[&>*]:w-32 lg:[&>*:first-child]:w-40">
        <Select
          className="lg:h-10 lg:min-h-10"
          aria-label={t("timeline.category")}
          value={filters.category}
          options={[
            { value: "", label: t("timeline.allCategories") },
            ...Object.entries(categoryConfig).map(([value, config]) => ({
              value,
              label: t(config.labelKey),
            })),
          ]}
          onChange={(e) => onChange("category", e.target.value)}
        />
        <TimelineActorFilter
          businessId={businessId}
          value={filters.actor}
          onChange={(value) => onChange("actor", value)}
        />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 lg:contents">
        <Button ref={anchor} data-calendar-trigger type="button" variant="secondary" className="min-h-11 min-w-0 w-[272px] max-w-full justify-between gap-2 lg:h-10 lg:min-h-10" aria-label={t("timeline.chooseDate")} aria-haspopup="dialog" aria-expanded={calendarOpen} onClick={() => setCalendarOpen(value => !value)}>
          <span className="min-w-0 whitespace-normal">{dateLabel}</span><CalendarDays size={17} className="shrink-0" />
        </Button>
        {calendarOpen && <DatePickerPanel anchor={anchor} label={t("timeline.chooseDate")} value={{ from: filters.date_from, to: filters.date_to }} today={dateInTimeZone(new Date(), timeZone)} allowClear onApply={range => { onDateChange(range); closeCalendar(); }} onClose={closeCalendar} />}
        {active && (
          <Button type="button" variant="ghost" size="icon" aria-label={t("timeline.reset")} title={t("timeline.reset")} onClick={onReset}>
            <RotateCcw size={17} />
          </Button>
        )}
      </div>
      </div>
      {!expanded && active && <Button type="button" variant="ghost" className="lg:hidden" onClick={onReset}>{t("timeline.reset")}</Button>}
    </CrmListToolbar>
  );
}
