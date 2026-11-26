import { Link } from "react-router";
import type { Branch, BranchConfiguration, Interval } from "../../api/branches";
import { Button } from "../../components/ui/Button";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { ScheduleException, WorkingHours } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { scheduleCell } from "../business/schedule";
import { FormyAvatar } from "./FormyAvatar";
import { outsideOpeningHours } from "./scheduleWarnings";

export function FormyScheduleHint({ branch, config, hours = [], exceptions = [], dates, intervals, canEdit, disabled, onEdit }: {
  branch: Branch; config: BranchConfiguration; hours?: WorkingHours[]; exceptions?: ScheduleException[];
  dates: string[]; intervals: Interval[]; canEdit: boolean; disabled: boolean; onEdit: () => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const rows = dates.map(date => {
    const opening = scheduleCell({ automatic: !!branch.uses_business_defaults, config, hours, exceptions, resource: null, date });
    return { date, opening, outside: outsideOpeningHours(intervals, opening.intervals) };
  }).filter(row => row.outside.length);
  if (!rows.length) return null;
  const display = (values: Interval[]) => values.map(item => `${item.start}–${item.end}`).join(", ");
  const canOpenSettings = canEdit && branch.can_manage && hasPermission(user, branch.business, "settings", "view");
  return <section className="space-y-2 rounded-control border border-platforma-border p-3" aria-label={t("voice.formy")}>
    <div className="flex items-start gap-3"><FormyAvatar portrait /><div className="min-w-0 space-y-1">
      <p className="text-sm font-semibold">{t("voice.formy")}</p>
      <p className="text-sm leading-6">{t("business.formyHoursWarning", { branch: branch.name })}</p>
    </div></div>
    <ul className="space-y-2 text-sm" aria-live="polite">{rows.map(row => <li key={row.date}>
      <p>{row.date} · {t("business.formyOpening", { hours: display(row.opening.intervals) || t(row.opening.configured ? "workingHours.dayOff" : "branches.scheduleMissing") })}</p>
      <p>{t("business.formyOutside", { hours: display(row.outside) })}</p>
    </li>)}</ul>
    <p className="text-sm leading-6">{t("business.formyHoursAdvisory")}</p>
    {canEdit && <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" className="min-h-11" disabled={disabled} onClick={onEdit}>{t("business.formyEditTime")}</Button>
      {canOpenSettings && !disabled && <Link target="_blank" rel="noopener noreferrer" className="platforma-focus-ring inline-flex min-h-11 items-center text-sm text-brand-700 underline"
        to={`/app/business/working-hours?branch=${encodeURIComponent(branch.id)}&view=opening&date=${rows[0].date}`}>{t("business.formyOpenHours")}</Link>}
    </div>}
  </section>;
}
