import { useId, useState } from "react";
import { Input } from "../../../components/ui/Input";
import { useI18n } from "../../../lib/i18n";
import { memberPosition } from "../../../lib/staffPosition";
import type { Id, TeamMember } from "../../../types";
import type { ColleagueGrant, ColleagueSection } from "../../../types/identity";

const sections = ["appointments", "payments", "medical_records"] as const;

export function ColleagueGrantFields({ employees, directorId, recipient, allowCharts, value, onChange }: {
  directorId: Id;
  allowCharts: boolean;
  employees: TeamMember[];
  recipient?: Id;
  value: ColleagueGrant[];
  onChange: (value: ColleagueGrant[]) => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const hint = useId();
  const selected = new Map(value.map(grant => [String(grant.member_id), grant]));
  const candidates = new Map(employees
    .filter(employee => String(employee.id) !== String(recipient) && employee.is_active
      && (memberPosition(employee) === "doctor" || String(employee.user.id) === String(directorId)))
    .map(employee => [String(employee.id), employee.user.full_name || employee.user.email]));
  const people = new Map(candidates);
  for (const id of selected.keys()) {
    if (!people.has(id)) people.set(id, employees.find(employee => String(employee.id) === id)?.user.full_name || `#${id}`);
  }
  const shown = [...people].filter(([, name]) => name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));

  function toggle(id: string, section: ColleagueSection, checked: boolean) {
    const grant = selected.get(id) ?? { member_id: Number(id), appointments: false, payments: false, medical_records: false };
    const updated = { ...grant, [section]: checked };
    const others = value.filter(item => String(item.member_id) !== id);
    onChange(sections.some(key => updated[key]) ? [...others, updated] : others);
  }

  return <fieldset aria-describedby={hint} className="min-w-0 space-y-3 rounded-control border border-platforma-border p-3">
    <legend className="px-1 font-semibold">{t("medical.colleagues.grant")}</legend>
    <p id={hint} className="text-sm text-platforma-subtle">{t("medical.colleagues.grantHelp")}
      {!allowCharts && <> {t("medical.colleagues.chartRequirement")}</>}
    </p>
    {people.size > 5 && <Input type="search" label={t("medical.colleagues.search")} value={search}
      onChange={event => setSearch(event.target.value)} />}
    {shown.length === 0 && <p className="text-sm text-platforma-subtle">{t("medical.colleagues.noDoctors")}</p>}
    <div className="max-h-60 divide-y divide-platforma-border overflow-y-auto">
      {shown.map(([id, name]) => <fieldset key={id} className="py-2">
        <legend className="break-words pt-2 text-sm font-medium">{name}</legend>
        <div className="flex flex-wrap gap-x-4">
          {sections.map(section => {
            const checked = Boolean(selected.get(id)?.[section]);
            const label = t(`medical.colleagues.${section}`);
            return <label key={section} className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" checked={checked} disabled={!checked && (!candidates.has(id) || (section === "medical_records" && !allowCharts))}
                aria-label={`${name} — ${label}`} className="platforma-focus-ring h-4 w-4 accent-current text-brand-700"
                onChange={event => toggle(id, section, event.target.checked)} />
              {label}
            </label>;
          })}
        </div>
      </fieldset>)}
    </div>
  </fieldset>;
}
