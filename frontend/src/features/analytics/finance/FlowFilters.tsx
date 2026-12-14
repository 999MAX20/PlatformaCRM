import { SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../components/ui/Button";
import { Dialog } from "../../../components/ui/Overlay";
import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";
import type { CashflowFilters, CashflowMethod, CashflowReport } from "../../../types/analyticsWorkspace";
import { presetDates } from "./financeModel";

export type FlowFilterProps = {
  filters: CashflowFilters; data?: CashflowReport; daily: boolean; today: string;
  methods: CashflowMethod[]; method: (value: CashflowMethod) => string;
  saved: CashflowFilters | null; busy: boolean; apply: (next: CashflowFilters) => void;
};

function peopleOptions(people: CashflowReport["registrars"], selected?: string) {
  const options = (people ?? []).map(({ id, name }) => ({
    value: String(id), label: name ? `${name} · #${id}` : `#${id}`,
  }));
  if (selected && !options.some(option => option.value === selected)) {
    options.push({ value: selected, label: `#${selected}` });
  }
  return options;
}

export function FlowFilters({ filters, data, daily, today, method, methods, saved, busy, apply }: FlowFilterProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [draft, update] = useState(filters);
  const choices = [
    { label: t("financeCashflow.method"), key: "method", options: methods.map(value => ({ value, label: method(value) })) },
    { label: t("financeCashflow.doctor"), key: "doctor_id", options: peopleOptions(data?.doctors, draft.doctor_id) },
    ...(data?.registrars || filters.registrar_id ? [{
      label: t("financeCashflow.registrar"), key: "registrar_id" as const,
      options: peopleOptions(data?.registrars, draft.registrar_id),
    }] : []),
  ] as const;
  const count = choices.filter(item => filters[item.key]).length;
  function submit(next: CashflowFilters) {
    if (busy) return;
    setOpen(false);
    apply(next);
  }
  return <>
    <Button className="fin-filters" variant="secondary" disabled={busy} aria-haspopup="dialog"
      onClick={() => { update(filters); setOpen(true); }}>
      <SlidersHorizontal size={17} aria-hidden />{t("fin.filters")}{count > 0 && <span className="fin-count">{count}</span>}
    </Button>
    <Dialog open={open} onClose={() => setOpen(false)} title={t("fin.filters")} size="sm" backdropBlur={false}
      footer={<div className="flex w-full flex-wrap justify-end gap-2">
        <Button variant="ghost" className="mr-auto" onClick={() => update({ ...draft, method: undefined, doctor_id: undefined, registrar_id: undefined })}>
          {t("common.reset")}
        </Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
        <Button disabled={busy} onClick={() => submit(draft)}>{t("crmFilters.apply")}</Button>
      </div>}>
      <div className="space-y-4">
        {!daily && <div className="space-y-1">
          <p className="text-sm font-semibold">{t("analyticsWorkspace.period")}</p>
          <div className="flex flex-wrap gap-2">
            {(["day", "week", "month"] as const).map(key =>
              <Button key={key} variant="secondary" onClick={() => update({ ...draft, ...presetDates(today, key), group_by: key })}>
                {t(key === "day" ? "calendar.today" : `financePilot.${key}`)}
              </Button>)}
          </div>
          <p className="text-sm text-platforma-subtle">{[draft.start, draft.end].map(day => day.split("-").reverse().join(".")).join(" – ")}</p>
        </div>}
        {choices.map(item => <Select key={item.key} label={item.label} value={draft[item.key] ?? ""} portal
          options={[{ value: "", label: t("common.all") }, ...item.options]}
          onChange={event => update({ ...draft, [item.key]: event.target.value || undefined })} />)}
        {!daily && saved && saved.end <= today &&
          <Button variant="secondary" onClick={() => submit(saved)}>{t("financeCashflow.useSavedFilters")}</Button>}
      </div>
    </Dialog>
  </>;
}

export function AppliedFilters({ filters, data, method, apply, busy }: FlowFilterProps) {
  const { t } = useI18n();
  const labels = {
    method: filters.method && method(filters.method),
    doctor_id: filters.doctor_id && (data?.doctors?.find(row => String(row.id) === filters.doctor_id)?.name
      ?? `#${filters.doctor_id}`),
    registrar_id: filters.registrar_id && (data?.registrars?.find(row => String(row.id) === filters.registrar_id)?.name
      ?? `#${filters.registrar_id}`),
  };
  if (!Object.values(labels).some(Boolean)) return null;
  return <div className="fin-chips">
    {Object.entries(labels).map(([key, value]) => value &&
      <button type="button" key={key} disabled={busy} onClick={() => apply({ ...filters, [key]: undefined })}
        aria-label={`${t("common.clear")} ${value}`}>{value}<X size={14} aria-hidden /></button>)}
  </div>;
}
