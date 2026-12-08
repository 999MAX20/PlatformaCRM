import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Link } from "react-router";
import { clinicalFields, medicalClinicalApi, type ClinicalReadScope } from "../../api/medicalClinical";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";
import { localeByLanguage } from "../calendar/calendarConstants";
import "./patientDiary.css";

export function PatientDiary({ scope, returnTo, onChart, preview = false }: {
  scope: ClinicalReadScope; returnTo: string; onChart?: (asOf: string) => void; preview?: boolean;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const prefix = useId();
  const [cursor, setCursor] = useState<number>();
  const [expanded, setExpanded] = useState<number>();
  const query = useQuery({
    queryKey: ["patient-diary", user?.id, scope, cursor],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const page = await medicalClinicalApi.workspace({ ...scope, state: "finalized", before_id: cursor, limit: 6 }, signal);
      const rows = await Promise.all(page.encounters.map(async encounter => ({
        encounter, version: await medicalClinicalApi.version(encounter.version_id, scope, signal),
      })));
      return { rows, next: page.next_before_id };
    },
  });
  function pageTo(next?: number) {
    setExpanded(undefined);
    setCursor(next);
  }
  const denied = [401, 403, 404].includes(normalizeAppError(query.error).status ?? 0);
  const nextCursor = query.data?.next;
  const date = (value: string) => formatDateTime(value, undefined, true, localeByLanguage[language]);

  return <section className="appointment-summary-card patient-diary" aria-labelledby={`${prefix}-title`}>
    <h2 id={`${prefix}-title`}>{t("medical.diary.title")}</h2>
    {query.isPending ? <LoadingState /> : query.error ?
      <ErrorState error={denied ? undefined : query.error} message={denied ? t("medical.denied") : undefined}
        action={<Button variant="secondary" onClick={() => void query.refetch()}>{t("common.retry")}</Button>} /> :
      query.data?.rows.length ? <>
        <div className="patient-diary-columns" aria-hidden="true">
          <span>{t("medical.page.appointmentTime")}</span><span>{t("records.specialist")}</span>
          <span>{t("medical.diary.diagnosis")}</span><span />
        </div>
        <ul className="patient-diary-list">
          {query.data.rows.map(({ encounter, version }) => {
            const open = preview || expanded === encounter.id;
            const detailsId = `${prefix}-entry-${encounter.id}`;
            const content = version.content;
            const chartAt = encounter.ended_at;
            return <li key={encounter.id}>
              <div className="patient-diary-row">
                <button type="button" disabled={preview} className="patient-diary-toggle platforma-focus-ring"
                  aria-expanded={open} aria-controls={detailsId} onClick={() => setExpanded(open ? undefined : encounter.id)}>
                  <span><ChevronDown size={16} aria-hidden="true" /><time dateTime={encounter.started_at}>{date(encounter.started_at)}</time></span>
                  <span>{encounter.primary_clinician_name || t("medical.clinical.authorUnknown")}</span>
                  <span>{content.diagnosis || "—"}</span>
                </button>
                <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${encounter.appointment_id}`}
                  state={{ recordReturnTo: returnTo }}>{t("clients.pageOpenAppointment")}</Link>
              </div>
              <div id={detailsId} hidden={!open} className="patient-diary-detail">
                {open && <>
                  <dl>
                    {clinicalFields.filter(field => field !== "diagnosis" && (content[field]?.trim() || content.not_applicable?.[field])).map(field =>
                      <div key={field}><dt>{t(`medical.clinical.${field}`)}</dt><dd>{content[field]?.trim()
                        ? content[field] : `${t("medical.clinical.notApplicable")} · ${content.not_applicable?.[field]}`}</dd></div>)}
                    {!!content.procedure_items?.length && <div><dt>{t("medical.page.treatment")}</dt><dd><ul>
                      {content.procedure_items.map(item => <li key={item.id}>
                        {[item.service_name, item.teeth.join(", "), item.description].filter(Boolean).join(" · ")}
                      </li>)}
                    </ul></dd></div>}
                    {!!content.plan_steps?.length && <div><dt>{t("medical.page.plan")}</dt><dd><ul>
                      {content.plan_steps.map(step => <li key={step.id}>{step.description}</li>)}
                    </ul></dd></div>}
                  </dl>
                  {chartAt && onChart && <Button variant="ghost" onClick={() => onChart(chartAt)}>
                    {t("medical.diary.chartAtVisit")}
                  </Button>}
                </>}
              </div>
            </li>;
          })}
        </ul>
      </> : <p className="entity-empty">{t("medical.history.empty")}</p>}
    {(cursor !== undefined || nextCursor != null) && <div className="flex flex-wrap gap-2">
      {cursor !== undefined && <Button variant="secondary" onClick={() => pageTo()}>{t("medical.clinical.newest")}</Button>}
      {nextCursor != null && <Button variant="secondary" onClick={() => pageTo(nextCursor)}>{t("medical.clinical.older")}</Button>}
    </div>}
  </section>;
}
