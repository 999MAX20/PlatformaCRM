import { AlertTriangle, ArrowRight, CalendarDays, Mail, MessageCircle, Phone, StickyNote } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ClientToothPreview } from "./ClientToothPreview";
import { Link } from "react-router";
import type { Appointment, Client } from "../../../types";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { usePatientRoute } from "../../medical/PatientWorkspaceScope";
import { ErrorState } from "../../../components/ui/StateViews";
import { normalizeAppError } from "../../../api/appError";
import { medicalClinicalApi } from "../../../api/medicalClinical";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { hasPermission } from "../../../lib/permissions";
import { appointmentDisplayStatus, dentalVisitRefreshInterval, hasClinicalAppointmentEntry } from "../../calendar/appointmentDisplayStatus";
import type { useClientMedicalSummary } from "../hooks/useClientMedicalSummary";

export function ClientPatientOverview({ client, appointments, upcoming, medical, summary, timeZone, canBook, showVisits, showMedical, prioritizeContacts, onMedical, onVisits, onOpenBooking, children }: {
  client: Client; appointments: Appointment[]; upcoming?: Appointment; medical: boolean;
  summary: ReturnType<typeof useClientMedicalSummary>; timeZone: string; canBook: boolean; showVisits: boolean; showMedical: boolean; prioritizeContacts?: boolean;
  onMedical: () => void; onVisits: () => void; onOpenBooking?: (appointment: Appointment) => void; children?: ReactNode;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const dental = user?.capabilities?.[String(client.business)]?.business_type === "dentistry";
  const visitInProgress = upcoming?.visit_status === "in_progress";
  const patientPath = usePatientRoute();
  const returnTo = patientPath(`/app/clients/${client.id}`);
  const locale = { ru: "ru-RU", kk: "kk-KZ", en: "en-GB" }[language];
  const date = (value: string, year = false) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}), timeZone }).format(new Date(value));
  const time = (value: string) => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(value));
  const data = !medical || summary.error ? null : summary.data;
  const content = data?.version?.content;
  const completed = appointments.filter(item => item.status === "completed").sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at)).slice(0, 3);
  const birthday = data?.overview.date_of_birth;
  const today = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(new Date());
  const todayVisit = upcoming && new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(new Date(upcoming.start_at)) === today;
  const showPatientVisit = Boolean(prioritizeContacts && dental && showVisits && upcoming);
  const checkPreparation = Boolean(showPatientVisit && todayVisit && upcoming && !visitInProgress && hasClinicalAppointmentEntry(upcoming)
    && user?.capabilities?.[String(client.business)]?.medical_workspace?.patient_data);
  const preparation = useQuery({
    queryKey: ["appointment-patient-preparation", client.business, upcoming?.id, upcoming?.updated_at, user?.id],
    enabled: checkPreparation, retry: false, refetchOnMount: "always", refetchInterval: dentalVisitRefreshInterval,
    queryFn: ({ signal }) => medicalClinicalApi.appointmentPreparation({ business_id: client.business, appointment_id: upcoming!.id }, signal),
  });
  const readiness = checkPreparation && !preparation.error ? preparation.data : null;
  const age = birthday ? Number(today.slice(0, 4)) - Number(birthday.slice(0, 4)) - Number(today.slice(5) < birthday.slice(5)) : null;
  const ageLabel = age !== null && age >= 0 ? new Intl.NumberFormat(locale, { style: "unit", unit: "year", unitDisplay: "long" }).format(age) : "";
  const channels = [client.whatsapp_id && "WhatsApp", client.telegram_id && "Telegram", client.instagram_id && "Instagram"].filter(Boolean);
  const denied = [401, 403, 404].includes(normalizeAppError(summary.error).status ?? 0);
  const safetyNotes = (["allergies", "contraindications"] as const).filter(field => content?.[field] && content.not_applicable?.[field] === undefined);
  const contacts = <aside className="entity-context-panel client-contact-panel"><section><h2>{t("clients.pageContacts")}</h2>
      <div className="entity-contact-row"><Phone size={23} strokeWidth={1.7} />{client.phone ? <a href={`tel:${client.phone.replace(/[^+\d]/g, "")}`}>{client.phone}</a> : <span>{t("clients.phoneMissing")}</span>}</div>
      {birthday && <div className="entity-contact-row"><CalendarDays size={23} strokeWidth={1.7} /><span>{date(`${birthday}T12:00:00Z`, true)}{ageLabel ? ` · ${ageLabel}` : ""}</span></div>}
      {client.email && <div className="entity-contact-row"><Mail size={23} strokeWidth={1.7} /><a href={`mailto:${client.email}`}>{client.email}</a></div>}
      {channels.length > 0 && <div className="entity-contact-row"><MessageCircle size={23} strokeWidth={1.7} /><span>{channels.join(", ")}</span></div>}
    </section>
    {!!safetyNotes.length && <section aria-label={t("medical.clinical.title")} className="patient-safety-notes">
      {safetyNotes.map(field => <div key={field} className="entity-clinical-warning" role="note">
        <AlertTriangle size={18} aria-hidden /><p><strong>{t(`medical.clinical.${field}`)}</strong><br />{content?.[field]}</p>
      </div>)}
    </section>}
    {hasPermission(user, client.business, "clients", "view_notes") && <section><h2>{t("clients.notes")}</h2><div className="client-note-row"><StickyNote size={23} strokeWidth={1.7} /><p className="entity-note">{client.notes || t("clients.pageNoVisibleNotes")}</p></div></section>}</aside>;
  return <div className={`entity-page-columns client-overview-columns${prioritizeContacts ? " patient-overview-priority" : ""}`}>
    {summary.error && !denied && <ErrorState error={summary.error} onReadRetry={() => summary.refetch({ cancelRefetch: false })} retrying={summary.isFetching} />}
      {showVisits && <section className="entity-next-visit">
        <span className="client-next-icon"><CalendarDays size={34} strokeWidth={1.7} /></span>
        <div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p>{t(visitInProgress ? "clients.pageCurrentVisit" : showPatientVisit && todayVisit ? "medical.preparation.todayVisit"
              : medical ? "clients.pageNextVisit" : "clients.card.nextAppointment")}</p>
            {dental && upcoming && <StatusBadge status={appointmentDisplayStatus(upcoming)} size="sm" />}
          </div>
          {upcoming ? <><h2>{date(upcoming.start_at)} · {time(upcoming.start_at)}–{time(upcoming.end_at)}</h2><p>{[upcoming.resource_name, upcoming.service_name, medical && upcoming.branch_name].filter(Boolean).join(" · ")}</p></> : <p className="client-no-visit">{t("clients.card.noUpcoming")}</p>}
          {readiness && <p role="status" className="text-platforma-subtle">{t(readiness.state === "identity_ready"
            ? "medical.preparation.identityVerified" : readiness.state === "identity_required"
              ? "medical.preparation.identityNeeded" : "medical.preparation.profileNeeded")}</p>}
        </div>
        {showPatientVisit && upcoming && <div className="patient-next-visit-actions">
          {readiness?.can_prepare && readiness.state !== "identity_ready" && upcoming.branch && <Link className="entity-primary platforma-focus-ring"
            to={patientPath(`/app/clients/${client.id}/patient-data?branch=${upcoming.branch}`)}
            state={{ patientPreparationAppointment: upcoming.id }}>{t(readiness.state === "profile_required" ? "medical.preparation.enterData" : "medical.pagePatientData")}</Link>}
          {onOpenBooking && <button type="button" className="entity-text-link platforma-focus-ring" onClick={() => onOpenBooking(upcoming)}>
            {t("calendar.card.openDetails")}
          </button>}
        </div>}
        {upcoming && !medical ? <Link className="entity-primary platforma-focus-ring" to={`/app/appointments/${upcoming.id}`} state={{ recordReturnTo: returnTo }}>{t(medical ? "clients.pageOpenAppointment" : "common.open")}</Link> : !upcoming && canBook && !medical && <Link className="entity-primary platforma-focus-ring" to={`/app/appointments?create=1&client=${client.id}`}>{t("appointments.create")}</Link>}
      </section>}
    {contacts}
    <div className="entity-page-main">
      {showVisits && <section className="client-recent-section"><h2>{t("clients.pageRecentVisits")}</h2>
        {completed.length ? <div className="client-recent-table"><table><thead><tr><th>{t("appointment.date")}</th><th>{t("appointment.resource")}</th><th>{t("appointment.service")}</th>{dental && <th>{t("records.status")}</th>}</tr></thead><tbody>{completed.map(item => <tr key={item.id}><td>{onOpenBooking
          ? <button type="button" className="entity-text-link platforma-focus-ring" onClick={() => onOpenBooking(item)}>{date(item.start_at, true)}</button>
          : <Link to={`/app/appointments/${item.id}`} state={{ recordReturnTo: returnTo }}>{date(item.start_at, true)}</Link>}</td><td>{item.resource_name || "—"}</td><td>{item.service_name || "—"}</td>{dental && <td><StatusBadge status={appointmentDisplayStatus(item)} /></td>}</tr>)}</tbody></table></div> : <p className="entity-empty">{t("clients.pageNoCompleted")}</p>}
        {completed.length > 0 && <button type="button" className="client-all-visits platforma-focus-ring" onClick={onVisits}>{t("clients.viewAll")}<ArrowRight size={16} /></button>}
      </section>}
      {showMedical && <section className="client-medical-summary"><header><h2>{t("medical.clinical.title")}</h2><button type="button" className="platforma-focus-ring" onClick={onMedical}>{t("medical.clinical.open")}<ArrowRight size={20} /></button></header>
        {summary.isFetching && !data ? <p role="status" className="entity-empty">{t("common.loading")}</p> : data ? <div className="client-medical-details"><dl>
          <div><dt>{t("medical.clinical.diagnosis")}</dt><dd>{content?.diagnosis || t("medical.clinical.notRecorded")}</dd></div>
          <div><dt>{t("medical.page.plan")}</dt><dd>{content?.plan_steps?.map(step => step.description).join("; ") || content?.plan || t("medical.clinical.notRecorded")}</dd></div>
          <div><dt>{t("clients.pageUpdated")}</dt><dd>{data.version ? [date(data.version.created_at, true), data.version.author_name].filter(Boolean).join(" · ") : "—"}</dd></div>
        </dl><button type="button" className="client-chart-preview platforma-focus-ring" aria-label={t("medical.clinical.open")} onClick={onMedical}><ClientToothPreview observations={data.teeth} /><span>{t("medical.tooth.title")}{data.teeth.length > 0 ? ` · ${new Set(data.teeth.map(item => item.tooth)).size}` : ""}</span></button></div> : <p className="entity-empty">{t("medical.clientEntry.empty")}</p>}
      </section>}
      {children}
    </div>

  </div>;
}
