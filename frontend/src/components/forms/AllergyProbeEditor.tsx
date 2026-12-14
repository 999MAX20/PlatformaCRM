import { Plus, X } from "lucide-react";
import { useState } from "react";

import type { AllergyProbeInput, ProbeResult } from "../../api/medicalAllergyProbes";
import { useI18n } from "../../lib/i18n";
import { Button } from "../ui/Button";
import { DateRangePicker } from "../ui/DateRangePicker";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { Textarea } from "../ui/Textarea";

const substances = ["Артикаин", "Ультракаин", "Сканданест", "Убистезин", "Лидокаин", "Хром", "Кобальт", "Септанест"];
const sources = ["report", "patient", "clinic"] as const;
const outcomes = ["positive", "negative", "inconclusive"] as const;
type Row = { substance: string; result: ProbeResult | ""; id: number };

function initialRows(input?: AllergyProbeInput): Row[] {
  const names = Array.from(new Set([...substances, ...(input?.results.map(item => item.substance) ?? [])]));
  return names.map((substance, id) => ({
    id, substance, result: input?.results.find(item => item.substance === substance)?.result ?? "",
  }));
}

export function AllergyProbeEditor({ initial, today, revision, pending, onDirty, onSubmit, formId }: {
  initial?: AllergyProbeInput; today: string; revision: number; pending: boolean;
  onDirty: () => void; onSubmit: (probe: AllergyProbeInput) => void; formId: string;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState(() => initialRows(initial));
  const [date, setDate] = useState(initial?.tested_on || "");
  const [source, setSource] = useState(initial?.source || "");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [error, setError] = useState("");
  const options = [{ value: "", label: t("medical.booking.probe.untested") },
    ...outcomes.map(value => ({ value, label: t(`medical.booking.probe.${value}`) }))];

  function change() {
    onDirty();
    setError("");
  }
  function update(id: number, data: Partial<Row>) {
    change();
    setRows(current => current.map(row => row.id === id ? { ...row, ...data } : row));
  }

  return <form id={formId} data-testid="allergy-probe-editor" onSubmit={event => {
    event.preventDefault();
    event.stopPropagation();
    if (pending) return;
    const selected = rows.filter(row => row.result || row.id >= substances.length);
    const results: AllergyProbeInput["results"] = [];
    const seen = new Set<string>();
    const origin = sources.find(value => value === source);
    if (!date || date > today || !origin) return setError(t("medical.booking.probe.required"));
    for (const row of selected) {
      const substance = row.substance.trim().replace(/\s+/g, " ");
      if (!substance || !row.result) return setError(t("medical.booking.probe.incomplete"));
      if (seen.has(substance.toLowerCase())) return setError(t("medical.booking.probe.duplicate"));
      seen.add(substance.toLowerCase());
      results.push({ substance, result: row.result });
    }
    if (!results.length) return setError(t("medical.booking.probe.missing"));
    if (results.length > 32) return setError(t("medical.booking.probe.maximum"));
    onSubmit({ tested_on: date, source: origin, expected_revision: revision, results, notes: notes.trim() });
  }}>
    <fieldset className="min-w-0 space-y-3" disabled={pending}>
      <div className="grid gap-3 sm:grid-cols-2 [&_[data-calendar-trigger]]:w-full">
        <DateRangePicker range={false} label={t("medical.booking.probe.date")} today={today} max={today}
          value={{ from: date, to: date }} onChange={value => { change(); setDate(value.from); }} />
        <Select portal label={t("medical.booking.probe.source")} value={source} data-testid="allergy-probe-source"
          onChange={e => { change(); setSource(e.target.value); }} options={[{ value: "", label: t("medical.booking.probe.choose") },
            ...sources.map(value => ({ value, label: t(`medical.booking.probe.${value}`) }))]} />
      </div>
      <div className="divide-y divide-platforma-border border-y border-platforma-border">
        {rows.map(row => <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.55fr)] items-center gap-2 py-1.5 text-sm sm:grid-cols-2">
          {row.id < substances.length ? <span className="break-words font-medium">{row.substance}</span> :
            <div className="col-span-2 flex items-center gap-1 sm:col-span-1">
              <div className="min-w-0 flex-1"><Input maxLength={100} value={row.substance} aria-label={t("medical.booking.probe.name")}
                placeholder={t("medical.booking.probe.name")} onChange={e => update(row.id, { substance: e.target.value })} /></div>
              <Button variant="ghost" type="button" className="min-h-11 min-w-11" aria-label={t("medical.booking.probe.removeSubstance")}
                onClick={() => { change(); setRows(current => current.filter(item => item.id !== row.id)); }}><X size={16} aria-hidden /></Button>
            </div>}
          <div className={row.id < substances.length ? "min-w-0" : "col-span-2 min-w-0 sm:col-span-1"}>
            <Select portal aria-label={row.substance || t("medical.booking.probe.result")} value={row.result}
              options={options} onChange={e => update(row.id, { result: outcomes.find(value => value === e.target.value) || "" })} />
          </div>
        </div>)}
      </div>
      <Button variant="ghost" type="button" disabled={rows.length >= 32 + substances.length} onClick={() => {
        change();
        setRows(current => [...current, { id: current[current.length - 1].id + 1, substance: "", result: "" }]);
      }}><Plus size={16} aria-hidden />{t("medical.booking.probe.other")}</Button>
      <Textarea rows={2} maxLength={1500} value={notes} onChange={e => { change(); setNotes(e.target.value); }}
        label={t("medical.booking.probe.note")} />
      {error && <p role="alert" className="text-sm text-platforma-danger"
        ref={node => { node?.scrollIntoView({ block: "nearest" }); }}>{error}</p>}
    </fieldset>
  </form>;
}
