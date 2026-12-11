import { Plus, Search, SlidersHorizontal } from "lucide-react";
import { useState } from "react";

import type { WorkspaceAudience, WorkspaceChoices } from "../../api/outreach";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardHeader } from "../../components/ui/Card";
import type { DateRangeValue } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { OutreachSourceSelect } from "./OutreachSourceSelect";

export type AudienceFilters = { term: string; branch: string; tag: string; segment: string; source: string; page: number;
  lastVisit: DateRangeValue; lastCampaign: DateRangeValue };
const audienceColumns = "grid-cols-[1.5rem_minmax(0,1fr)] md:grid-cols-[1.5rem_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,.7fr)_minmax(0,1.1fr)]";

function AudienceDateFilter({ label, value, today, onChange }:
  { label: string; value: DateRangeValue; today: string; onChange: (value: DateRangeValue) => void }) {
  const { t } = useI18n();
  const from = t("crmFilters.from");
  const to = t("crmFilters.to");
  return <fieldset className="min-w-0 sm:col-span-2">
    <legend className="mb-1 text-sm font-semibold">{label}</legend>
    <div className="grid grid-cols-2 gap-2">
      <Input type="date" label={from} aria-label={`${label} ${from.toLocaleLowerCase()}`} value={value.from}
        min="0001-01-02" max={value.to || today}
        onChange={(event) => { if (event.target.validity.valid) onChange({ ...value, from: event.target.value }); }} />
      <Input type="date" label={to} aria-label={`${label} ${to.toLocaleLowerCase()}`} value={value.to}
        min={value.from || undefined} max={today}
        onChange={(event) => { if (event.target.validity.valid) onChange({ ...value, to: event.target.value }); }} />
    </div>
  </fieldset>;
}

export function CampaignPager({ page, hasMore, setPage }: { page: number; hasMore: boolean; setPage: (page: number) => void }) {
  const { t } = useI18n();
  if (page === 1 && !hasMore) return null;
  return <div className="flex flex-wrap items-center justify-end gap-2 pt-3">
    <Button variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("common.back")}</Button>
    <span className="px-1 text-sm tabular-nums text-platforma-subtle" aria-label={t("outreach.workspace.page", { page })}>{page}</span>
    <Button variant="secondary" disabled={!hasMore} onClick={() => setPage(page + 1)}>{t("outreach.workspace.next")}</Button>
  </div>;
}

export function OutreachAudience({ filters, setFilters, choices, audience, selected, onSelect, limit, canViewAppointments, today,
  onAddPatient, patientFocus, onClearPatientFocus }:
  { filters: AudienceFilters; setFilters: (value: AudienceFilters) => void; choices?: WorkspaceChoices; audience?: WorkspaceAudience;
    selected: number[]; onSelect: (ids: number[]) => void; limit: number; canViewAppointments: boolean; today: string;
    onAddPatient?: () => void; patientFocus?: { id: number; created: boolean }; onClearPatientFocus: () => void }) {
  const { t } = useI18n();
  const [showFilters, setShowFilters] = useState(false);
  const update = <Key extends Exclude<keyof AudienceFilters, "page">>(key: Key, value: AudienceFilters[Key]) =>
    setFilters({ ...filters, [key]: value, page: 1 });
  const contacts = audience?.clients.filter((contact) => !patientFocus || patientFocus.id === contact.id) ?? [];
  const selectable = contacts.filter(({ reason }) => !reason).map(({ id }) => id);
  const allSelected = selectable.length > 0 && selectable.every((id) => selected.includes(id));
  const isPaginated = Boolean(audience && !patientFocus && (filters.page > 1 || audience.has_more));
  const activeFilterCount = [filters.branch, filters.tag, filters.segment, filters.source,
    canViewAppointments && (filters.lastVisit.from || filters.lastVisit.to), filters.lastCampaign.from || filters.lastCampaign.to,
  ].filter(Boolean).length;
  const options = (choices: Array<{ id: number; name: string }> = [], label: string) => [{ value: "", label },
    ...choices.map(({ id, name }) => ({ value: id, label: name }))];
  const addPatient = onAddPatient ? <Button variant="secondary" onClick={onAddPatient} aria-haspopup="dialog">
    <Plus size={16} aria-hidden="true" />{t("outreach.workspace.addPatient")}
  </Button> : null;
  return <Card variant="outlined" className="min-w-0">
    <CardHeader><h3 className="font-semibold">{t("outreach.workspace.crmSource")}</h3></CardHeader>
    {patientFocus ? <div className="flex flex-wrap items-center justify-between gap-2 p-3">
      <p className="text-sm text-platforma-subtle" role="status">
        {t(patientFocus.created ? "outreach.workspace.patientCreated" : "outreach.workspace.existingPatient")}
      </p>
      <Button variant="ghost" size="sm" onClick={onClearPatientFocus}>{t("outreach.workspace.returnToAudience")}</Button>
      {addPatient}
    </div> : <div className="p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-[1_1_12rem]"><Input aria-label={t("outreach.workspace.searchContacts")} placeholder={t("outreach.workspace.searchContacts")}
          leftIcon={<Search size={17} />} value={filters.term} maxLength={150} onChange={(event) => update("term", event.target.value)} />
        </div>
        <Button variant="secondary" aria-expanded={showFilters} aria-controls="outreach-audience-filters"
          onClick={() => setShowFilters((value) => !value)}>
          <SlidersHorizontal size={17} aria-hidden="true" />{t("outreach.workspace.filters")}
          {activeFilterCount > 0 ? <span className="tabular-nums">{activeFilterCount}</span> : null}
        </Button>
      {addPatient}
      </div>
      <div id="outreach-audience-filters" className={showFilters ? "mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4" : "hidden"}>
        <OutreachSourceSelect value={filters.source} onChange={(source) => update("source", source)} />
        {canViewAppointments ? <Select portal label={t("outreach.workspace.branch")} value={filters.branch} options={options(choices?.branches, t("outreach.workspace.allBranches"))} onChange={(event) => update("branch", event.target.value)} /> : null}
        <Select portal label={t("outreach.workspace.tag")} value={filters.tag} options={options(choices?.tags, t("outreach.workspace.allTags"))} onChange={(event) => update("tag", event.target.value)} />
        <Select portal label={t("outreach.workspace.segment")} value={filters.segment} options={options(choices?.segments, t("outreach.workspace.allSegments"))} onChange={(event) => update("segment", event.target.value)} />
        {canViewAppointments ? <AudienceDateFilter label={t("outreach.workspace.lastVisit")} value={filters.lastVisit}
          today={today} onChange={(value) => update("lastVisit", value)} /> : null}
        <AudienceDateFilter label={t("outreach.workspace.lastCampaign")} value={filters.lastCampaign}
          today={today} onChange={(value) => update("lastCampaign", value)} />
      </div>
    </div>}
    {contacts.length ? (
      <div className={`max-h-[min(16rem,42vh)] overflow-auto divide-y divide-platforma-border border-t border-platforma-border ${isPaginated
        ? "xl:max-h-[clamp(7rem,calc(100dvh-29.5rem),16rem)]"
        : "xl:max-h-[clamp(7rem,calc(100dvh-26rem),16rem)]"}`}
        role="group" aria-label={t("outreach.workspace.audience")}>
        <label className={`sticky top-0 z-[1] grid min-h-10 cursor-pointer items-center gap-2 bg-surface-muted px-4 text-sm text-platforma-subtle ${audienceColumns}`}>
          <input type="checkbox" checked={allSelected} disabled={!selectable.length || (!allSelected && selected.length >= limit)}
            className="platforma-focus-ring h-4 w-4 accent-brand-600" aria-label={t("outreach.workspace.selectPage")}
            onChange={() => onSelect(allSelected ? selected.filter((id) => !selectable.includes(id)) : [...new Set([...selected, ...selectable])].slice(0, limit))} />
          <span className="md:hidden">{t("outreach.workspace.selectPage")}</span>
          <span className="hidden md:block">{t("outreach.workspace.contact")}</span>
          <span className="hidden md:block">{t("outreach.workspace.branch")}</span>
          <span className="hidden md:block">WhatsApp</span>
          <span className="hidden md:block">{t("outreach.workspace.status")}</span>
        </label>
        {contacts.map((contact) => {
          const checked = selected.includes(contact.id);
          const reason = contact.reason;
          return <label key={contact.id} className={`grid min-h-12 cursor-pointer items-center gap-x-2 gap-y-1 px-4 py-2 text-sm ${audienceColumns}`}>
            <input type="checkbox" checked={checked} disabled={!checked && (Boolean(contact.reason) || selected.length >= limit)}
              className="platforma-focus-ring h-4 w-4 accent-brand-600" aria-label={contact.name}
              onChange={() => onSelect(checked ? selected.filter((id) => id !== contact.id) : [...selected, contact.id])} />
            <span className="break-words font-medium">{contact.name}</span>
            <span className="col-start-2 break-words text-platforma-subtle md:col-start-auto">{contact.branch || "–"}</span>
            <span className="col-start-2 tabular-nums text-platforma-subtle md:col-start-auto">
              {contact.whatsapp_tail ? `•••• ${contact.whatsapp_tail}` : "–"}
            </span>
            <span className="col-start-2 md:col-start-auto"><Badge variant={reason === "opted_out" ? "danger" : reason ? "neutral" : "success"} className="whitespace-normal leading-tight">
              {t(reason ? `outreach.workspace.reason.${reason}` : "outreach.workspace.eligible")}
            </Badge></span>
          </label>;
        })}
      </div>
    ) : audience ? <EmptyState title={t(patientFocus ? "outreach.workspace.patientNotInAudience" : "common.noResults")} /> : null}
    {isPaginated && audience ? <div className="border-t border-platforma-border px-3 pb-3">
      <CampaignPager page={filters.page} hasMore={audience.has_more} setPage={(page) => setFilters({ ...filters, page })} />
    </div> : null}
  </Card>;
}
