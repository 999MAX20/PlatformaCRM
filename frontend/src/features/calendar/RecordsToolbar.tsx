import { calendarText } from "../../components/ui/calendarText";
import { ArrowDownWideNarrow, ArrowUpWideNarrow, CalendarDays, SlidersHorizontal, X } from "lucide-react";
import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { SetURLSearchParams } from "react-router";
import { CrmListToolbar } from "../../components/crm/CrmListWorkspace";
import { Button } from "../../components/ui/Button";
import { RecordsPeriodPanel } from "./RecordsPeriodPanel";
import { RecordsSearch } from "./RecordsSearch";
import { CalendarPopover } from "../../components/ui/CalendarPopover";
import { Select } from "../../components/ui/Select";
import { useI18n } from "../../lib/i18n";
import { patchRecordFilters, recordAdvancedKeys, recordWorkspaceParams, recordWorkflows } from "./recordFilters";

type Option = { value: string | number; label: string };
type Props = {
  today: string;
  dental?: boolean;
  params: URLSearchParams;
  setParams: SetURLSearchParams;
  filters: ReturnType<typeof recordWorkspaceParams>;
  summary?: Partial<Record<typeof recordWorkflows[number], number>>;
  resources: Option[];
  physicalResources: Option[];
  branches: Option[];
  members: Option[];
  periodOpen: boolean;
  setPeriodOpen: Dispatch<SetStateAction<boolean>>;
};

export function RecordsToolbar({ today, dental, params, setParams, filters, summary, resources, physicalResources, branches, members, periodOpen, setPeriodOpen }: Props) {
  const { t } = useI18n();
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const closeFilters = (restoreFocus = true) => { setDialog(null); if (restoreFocus) filterTrigger.current?.focus({ preventScroll: true }); };
  const [dialog, setDialog] = useState<"filters" | null>(null);
  const periodTrigger = useRef<HTMLButtonElement>(null);
  const closePeriod = (restoreFocus = true) => { setPeriodOpen(false); if (restoreFocus) periodTrigger.current?.focus({ preventScroll: true }); };
  const [draft, setDraft] = useState<Record<string, string>>({});
  const update = (patch: Record<string, string>) => setParams(current => patchRecordFilters(current, patch));
  const fields = [
    { key: "resource", label: t("records.specialist"), options: resources },
    { key: "physical_resource", label: t("records.physicalResource"), options: physicalResources },
    { key: "responsible_user", label: t("appointment.responsible"), options: members },
    { key: "confirmed", label: t("records.confirmation"), options: [{ value: "true", label: t("appointments.confirmed") }, { value: "false", label: t("records.unconfirmed") }] },
    { key: "branch", label: t("records.branch"), options: branches },
  ];
  const chips = fields.filter(field => params.get(field.key)).map(field => ({ key: field.key, label: field.label, value: field.options.find(option => String(option.value) === params.get(field.key))?.label || `#${params.get(field.key)}` }));
  if (filters.client) chips.push({ key: "client", label: t("appointment.client"), value: `#${filters.client}` });
  if (filters.attention) chips.push({ key: "attention", label: t("records.pendingResult"), value: "" });
  const timeWindow = filters.from_time && filters.to_time && `${filters.from_time}–${filters.to_time}`;
  const from = filters.start_from || "";
  const to = filters.my_practice ? from : params.get("to") || from;
  const period = from && timeWindow ? `${calendarText(from)} · ${timeWindow}` : from && to ? `${calendarText(from)} – ${calendarText(to)}` : from || to ? `${t(from ? "records.from" : "records.to")} ${calendarText(from || to)}` : t("records.periodAll");
  const openFilters = () => {
    setPeriodOpen(false);
    setDraft(Object.fromEntries([...recordAdvancedKeys, "client", "attention"].map(key => [key, params.get(key) || ""])));
    setDialog("filters");
  };
  const total = summary ? recordWorkflows.reduce((sum, state) => sum + (summary[state] || 0), 0) : undefined;
  return <div className="min-w-0" data-testid="records-toolbar">
    <CrmListToolbar testId="records-toolbar-row">
      <RecordsSearch params={params} setParams={setParams} />
      {dental && <Button type="button" variant={filters.my_practice ? "primary" : "secondary"} aria-pressed={!!filters.my_practice}
        className="h-11 shrink-0 lg:h-10" onClick={() => update(filters.my_practice ? { my_practice: "" }
          : { my_practice: "1", from: today, to: today, resource: "", responsible_user: "" })}>{t("records.myToday")}</Button>}
      <Button ref={periodTrigger} data-calendar-trigger variant="secondary" className="min-h-11 w-56 max-w-full shrink-0 justify-between gap-2 lg:min-h-10 lg:w-[272px]" title={period} aria-label={`${t("analyticsWorkspace.period")}: ${period}`} aria-expanded={periodOpen} aria-controls={periodOpen ? "records-period-panel" : undefined} data-focus-return-id="records-period" onClick={() => setPeriodOpen(current => !current)}><span className="min-w-0 whitespace-normal">{period}</span><CalendarDays size={16} className="shrink-0" /></Button>
      <div className="w-40 shrink-0 lg:w-48"><Select portal aria-label={t("records.pipeline")} density="compact" className="h-11 lg:h-10" value={filters.workflow || ""} onChange={event => update({ workflow: event.target.value })} options={[
        { value: "", label: `${t("crmFilters.allStatuses")}${total !== undefined ? ` · ${total}` : ""}` },
        { value: "not_cancelled", label: `${t("records.notCancelled")}${summary && total !== undefined ? ` · ${total - (summary.cancelled || 0)}` : ""}` },
        ...recordWorkflows.map(state => ({ value: state, label: `${t(`records.${state}`)}${summary ? ` · ${summary[state] ?? 0}` : ""}` })),
      ]} /></div>
      <Button ref={filterTrigger} variant="secondary" className="h-11 shrink-0 gap-2 lg:h-10" title={chips.map(chip => `${chip.label}: ${chip.value}`).join("; ") || undefined} aria-haspopup="dialog" aria-expanded={dialog !== null} aria-controls={dialog ? "records-filter-panel" : undefined} data-focus-return-id="records-filters" onClick={() => dialog ? closeFilters() : openFilters()}><SlidersHorizontal size={16} />{t("crmFilters.filters")}{chips.length ? ` (${chips.length})` : ""}</Button>
      <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 lg:h-10 lg:w-10" aria-label={`${t("records.ordering")}: ${t(filters.ordering === "start_at" ? "records.ascending" : "records.descending")}`} onClick={() => update({ ordering: filters.ordering === "start_at" ? "-start_at" : "start_at" })}>{filters.ordering === "start_at" ? <ArrowDownWideNarrow size={18} /> : <ArrowUpWideNarrow size={18} />}</Button>
    </CrmListToolbar>
    {periodOpen && <RecordsPeriodPanel anchor={periodTrigger} from={from} to={to} today={today} onClose={closePeriod} onApply={range => { update(range); closePeriod(); }} />}
    {dialog && <CalendarPopover anchor={filterTrigger} id="records-filter-panel" label={t("crmFilters.filters")} onClose={closeFilters}>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); setParams(current => patchRecordFilters(current, draft)); closeFilters(); }}>
        {dialog === "filters" ? chips.filter(chip => ["client", "attention"].includes(chip.key) && draft[chip.key]).map(chip => <Button key={chip.key} type="button" variant="secondary" aria-label={`${t("crmFilters.remove")}: ${chip.label}`} onClick={() => setDraft(current => ({ ...current, [chip.key]: "" }))}>{chip.label} {chip.value}<X size={14} /></Button>) : null}
        {fields.filter(field => field.key !== "branch" || branches.length || params.has("branch")).map(field => {
          const value = draft[field.key] || "";
          const unknown = value && !field.options.some(option => String(option.value) === value);
          return <Select portal key={field.key} label={field.label} value={value}
            options={[{ value: "", label: t("records.all") }, ...field.options, ...(unknown ? [{ value, label: `#${value}` }] : [])]}
            onChange={event => setDraft(current => ({ ...current, [field.key]: event.target.value }))} />;
        })}
        <div className="sticky -bottom-3 z-10 -mx-3 -mb-3 flex flex-wrap items-center justify-between gap-2 border-t border-platforma-border bg-surface-card p-3 sm:-bottom-4 sm:-mx-4 sm:-mb-4 sm:p-4">
          {dialog === "filters" ? <Button type="button" variant="ghost" onClick={() => setDraft(Object.fromEntries([...recordAdvancedKeys, "client", "attention"].map(key => [key, ""])))}>{t("common.reset")}</Button> : null}
          <div className="ml-auto flex gap-2"><Button type="button" variant="secondary" onClick={() => closeFilters()}>{t("common.cancel")}</Button><Button type="submit">{t("crmFilters.apply")}</Button></div>
        </div>
      </form>
    </CalendarPopover>}
  </div>;
}
