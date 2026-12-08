import { Link } from "react-router";
import type { MouseEvent } from "react";
import type { PrevisitHistoryEntry, PrevisitSummary } from "../../api/medicalClinical";
import { useI18n } from "../../lib/i18n";
import { formatFormyDate } from "./formyDates";

const sourceClass = "platforma-focus-ring inline-flex min-h-9 items-center break-words underline underline-offset-4";

export function FormyPrevisitSummary({ brief, timeZone, onOpenSource }: {
  brief: PrevisitSummary; timeZone: string; onOpenSource?: () => void;
}) {
  const { t } = useI18n();
  const visit = `/app/appointments/${brief.appointment_id}`;
  const title = t("medical.formy.previsitTitle");
  const sections: { key: "procedures" | "allergies"; items: PrevisitHistoryEntry[] }[] = [
    { key: "procedures", items: brief.procedures }, { key: "allergies", items: brief.allergies },
  ];
  function openSource(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onOpenSource?.();
  }
  return <section aria-label={title} className="space-y-3" data-testid="formy-previsit-summary">
    <div>
      <p className="font-semibold">{title}</p>
      <time className="text-xs text-platforma-subtle" dateTime={brief.appointment_date}>{formatFormyDate(brief.appointment_date, timeZone)}</time>
    </div>
    <div>
      <p className="font-medium">{t("medical.formy.previsitReason")}</p>
      {brief.reason ? <>
        <p className="whitespace-pre-wrap break-words">{brief.reason.text}</p>
        <Link className={sourceClass} onClick={openSource} to={`${visit}${brief.reason.kind === "complaints" ? "#clinical-field-complaints" : "#appointment-booking-note"}`}>
          {t(brief.reason.kind === "complaints" ? "medical.formy.previsitSourceComplaint" : "medical.formy.previsitSourceBooking")}
        </Link>
      </> : <p className="text-platforma-subtle">{t("medical.formy.previsitMissing")}</p>}
    </div>
    {sections.map(section => <div key={section.key}>
      <p className="font-medium">{t(section.key === "procedures" ? "medical.formy.previsitProcedures" : "medical.clinical.allergies")}</p>
      {section.items.length ? <ul className="space-y-2">{section.items.map(row => <li key={row.version_id}>
        <p className="whitespace-pre-wrap break-words">{row.text}</p>
        <Link className={sourceClass} onClick={openSource} to={`${visit}?tab=timeline&source_visit=${row.appointment_id}&exam=${row.version_id}`}>
          {t("medical.history.viewExam")} · {formatFormyDate(row.date, timeZone)}
        </Link>
      </li>)}</ul> : <p className="text-platforma-subtle">{t("medical.formy.previsitHistoryMissing")}</p>}
    </div>)}
    {brief.history_more && <Link className={sourceClass} onClick={openSource} to={`${visit}?tab=timeline&source_visit=all`}>{t("medical.formy.previsitMoreHistory")}</Link>}
    <div>
      <p className="font-medium">{t("medical.formy.previsitPlan")}</p>
      {brief.plan_steps.length ? <ul className="space-y-2">{brief.plan_steps.map(step => <li key={step.step_id}>
        <p className="break-words">{step.text}{step.date && <> · <time dateTime={step.date}>{formatFormyDate(step.date, timeZone)}</time></>}</p>
        <Link className={sourceClass} onClick={openSource} to={`/app/appointments?view=plans&plan=${step.plan_id}`}>{t("plans.plan")} №{step.plan_id}</Link>
      </li>)}</ul> : <p className="text-platforma-subtle">{t("medical.formy.previsitNoPlan")}</p>}
      {brief.plans_more && <p className="text-platforma-subtle">{t("medical.formy.previsitMorePlan")}</p>}
    </div>
  </section>;
}
