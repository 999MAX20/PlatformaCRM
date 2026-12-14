import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { lazy, useContext, useEffect, useRef, Suspense, useId, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { normalizeAppError } from "../../../api/appError";
import { medicalClinicalApi } from "../../../api/medicalClinical";
import { medicalDocumentsApi } from "../../../api/medicalDocuments";
import type { MedicalFileWorkspaceScope } from "../../../api/medicalFiles";
import { paymentsApi } from "../../../api/payments";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { Tabs } from "../../../components/ui/Tabs";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { Appointment } from "../../../types";
import { BookingDocumentSection } from "../../medical/documents/BookingDocumentCatalog";
import { registryRefreshInterval } from "../../medical/documents/PatientSignatureStatus";
import { BookingDocumentRow, BookingDocumentScope } from "../../medical/documents/BookingDocumentRow";
import "./bookingDocuments.css";
import { NativePdfButton } from "../../medical/documents/NativePdfButton";
import { documentViewerPath } from "../../medical/documents/documentViewerRoute";
import type { MedicalFilesState } from "../../medical/files/MedicalFilesWorkspace";
import { calendarAppointmentPaymentQuery } from "./calendarAppointmentPaymentQuery";

const ignoreFileDenial = () => {};
const MedicalFilesWorkspace = lazy(() => import("../../medical/files/MedicalFilesWorkspace")
  .then(module => ({ default: module.MedicalFilesWorkspace })));
const documentTabLabels = {
  visit: "medical.booking.draft.visitDocuments",
  templates: "medical.booking.draft.templates",
  system: "medical.booking.systemDocuments",
} as const;

type DocumentTab = keyof typeof documentTabLabels;

export function CalendarDocumentTabs({ documents, templates, system, onChange, scope }: {
  documents: ReactNode; templates: ReactNode; system: ReactNode;
  scope?: React.ContextType<typeof BookingDocumentScope>;
  onChange?: (select: () => void) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [active, setActive] = useState<DocumentTab>("visit");
  const inCatalog = active !== "visit";
  const options: { value: DocumentTab; label: string }[] = (Object.keys(documentTabLabels) as DocumentTab[])
    .map(value => ({ value, label: t(documentTabLabels[value]) }));
  const panelId = (tab: DocumentTab) => `${id}-panel-${tab}`;
  const tabId = (tab: DocumentTab) => `${id}-tab-${tab}`;
  return <div className="bk-documents" data-section={active} data-testid="booking-document-tabs">
    <BookingDocumentSection.Provider value={active}>
      <BookingDocumentScope.Provider value={scope}>
        <section className="bd-directory">
          <Tabs value={active} options={options} idPrefix={id} ariaLabel={t("medical.booking.documentSections")}
            onChange={next => {
              if (active === next) return;
              if (onChange) onChange(() => setActive(next));
              else setActive(next);
            }}
            className="bk-document-tabs" />
          <section id={inCatalog ? panelId(active) : undefined} role={inCatalog ? "tabpanel" : "region"}
            aria-label={inCatalog ? undefined : t(documentTabLabels.templates)}
            aria-labelledby={inCatalog ? tabId(active) : undefined} tabIndex={inCatalog ? 0 : undefined}
            className="bk-catalog platforma-focus-ring">
            <div hidden={active === "system"} className="bd-group">
              <h3>{t(active === "templates" ? documentTabLabels.templates : "medical.booking.docs.available")}</h3>
              {templates}
            </div>
            {active !== "templates" && system}
          </section>
        </section>
        <section id={inCatalog ? undefined : panelId("visit")} role={inCatalog ? "region" : "tabpanel"}
          aria-label={inCatalog ? t(documentTabLabels.visit) : undefined}
          aria-labelledby={inCatalog ? undefined : tabId("visit")} tabIndex={inCatalog ? undefined : 0}
          className="bk-doc-history platforma-focus-ring">
          {documents}
        </section>
      </BookingDocumentScope.Provider>
    </BookingDocumentSection.Provider>
    {options.filter(option => option.value !== active).map(({ value: tab }) =>
      <div key={tab} id={panelId(tab)} role="tabpanel" aria-labelledby={tabId(tab)} hidden />)}
  </div>;
}

export function CalendarPatientDocumentHistory({ businessId, userId, clientId, appointmentId, timezone, disabled, openPath }: {
  businessId: number; userId?: number; clientId?: number; appointmentId?: number; timezone: string;
  disabled: boolean; openPath: (path: string) => void;
}) {
  const { t, language } = useI18n();
  const [pages, setPages] = useState<number[]>([]);
  const cursor = pages.at(-1);
  const query = useQuery({
    queryKey: ["booking-patient-documents", userId, businessId, clientId, appointmentId, cursor],
    enabled: !!userId && !!clientId, retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalDocumentsApi.registryList({ business_id: businessId, client_id: clientId!,
      exclude_appointment_id: appointmentId, before_id: cursor, limit: 8 }, signal),
    refetchInterval: q => q.state.error ? false : registryRefreshInterval(q.state.data),
  });
  const next = query.data?.next_before_id;
  return <section className="bd-block" data-testid="booking-patient-document-history">
    <h3>{t(appointmentId ? "medical.booking.docs.other" : "medical.booking.patientDocuments")}</h3>
    {!clientId ? <p className="text-sm text-platforma-subtle">{t("medical.booking.choosePatientForDocuments")}</p>
      : query.isPending ? <LoadingState />
      : query.error && normalizeAppError(query.error).category === "permission" ?
        <p className="text-sm text-platforma-subtle" role="status">{t("medical.booking.patientDocumentsUnavailable")}</p>
      : query.error ? <ErrorState error={query.error} inFlow onReadRetry={() => query.refetch()} />
      : !query.data?.results.length ? <p className="bd-empty" role="status">{t("medical.booking.docs.empty")}</p>
      : <ul>
        {query.data.results.map(row => <li key={row.version_id}>
          <BookingDocumentRow row={row} appointmentId={row.appointment_id} timezone={timezone} disabled={disabled} registry={row}>
            <button type="button" className="platforma-focus-ring" disabled={disabled}
              title={formatDateTime(row.appointment_at, timezone, true, language)}
              onClick={() => openPath(documentViewerPath(row.scope, row.version_id, {
                document: row.document_id, form058: row.kind === "form_058",
              }))}>{row.title}</button>
          </BookingDocumentRow>
        </li>)}
      </ul>}
    {(pages.length > 0 || next) && <nav aria-label={t("pagination.navigation")} className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={disabled || pages.length === 0} onClick={() => setPages(pages.slice(0, -1))}>{t("pagination.previous")}</Button>
      <Button variant="secondary" disabled={disabled || !next} onClick={() => { if (next) setPages([...pages, next]); }}>{t("pagination.next")}</Button>
    </nav>}
  </section>;
}

function CalendarSystemDocumentLink({ children, disabled, onClick, label, print, hint }: {
  children: ReactNode; disabled: boolean; onClick?: () => void; label?: string; hint?: string;
  print?: { label: string; open: () => void };
}) {
  const arrow = <ArrowUpRight size={15} className="shrink-0" aria-hidden />;
  if (print && onClick) return <div className="bd-split">
    <button type="button" className="bd-link platforma-focus-ring" aria-label={label} title={label}
      disabled={disabled} onClick={onClick}>{children}</button>
    <button type="button" className="bd-link platforma-focus-ring" aria-label={print.label} title={print.label}
      disabled={disabled} onClick={print.open}>{arrow}</button>
  </div>;
  return <button type="button" className="bd-link platforma-focus-ring" aria-label={print?.label ?? label}
    title={hint ?? print?.label ?? label} disabled={disabled || !(onClick || print)} onClick={onClick ?? print?.open}>
    {children}{arrow}
  </button>;
}

export function CalendarDraftSystemForms({ patientId, openPath, busy, canViewPayments, canReconcile }: {
  patientId?: number; openPath?: (path: string) => void; busy: boolean; canViewPayments: boolean; canReconcile: boolean;
}) {
  const { t } = useI18n();
  const full = useContext(BookingDocumentSection) === "system";
  return <>
    <h3>{t("medical.booking.systemDocuments")}</h3>
    {!patientId && <small>{t("medical.booking.docs.forPatient")}</small>}
    {openPath && <>
      <CalendarSystemDocumentLink disabled={busy || !patientId} onClick={() => openPath(`/app/clients/${patientId}`)}>
        {t("medical.booking.docs.chart")}
      </CalendarSystemDocumentLink>
      <CalendarSystemDocumentLink disabled>{t("medical.booking.docs.exam")}</CalendarSystemDocumentLink>
      <CalendarSystemDocumentLink disabled>{t("medical.booking.docs.form")}</CalendarSystemDocumentLink>
    </>}
    {canViewPayments && <>
      <CalendarSystemDocumentLink disabled>{t("medical.booking.docs.check")}</CalendarSystemDocumentLink>
      {canReconcile && openPath && <CalendarSystemDocumentLink disabled={busy || !patientId}
        onClick={() => openPath(`/app/documents/booking/reconciliation/${patientId}`)}>{t("medical.booking.docs.statement")}</CalendarSystemDocumentLink>}
      <CalendarSystemDocumentLink disabled>{t("medical.booking.docs.receipt")}</CalendarSystemDocumentLink>
    </>}
    {!openPath && !canViewPayments && <small>{t("medical.booking.noSystemDocuments")}</small>}
    {full && patientId && openPath && <small>{t("medical.booking.draft.dentalFormHint")}</small>}
  </>;
}

export function CalendarVisitSystemForms({ appointment, userId, timezone, patientPath, canOpenExam, form058Path, canViewPayments, canPrintClinical,
  canPrintPreliminary, canReconcile, disabled, openPath }: {
  appointment: Appointment; userId?: number; timezone: string; patientPath?: string; canOpenExam: boolean;
  form058Path?: string; canViewPayments: boolean; canPrintClinical: boolean; canPrintPreliminary: boolean; canReconcile: boolean;
  disabled: boolean; openPath: (path: string) => void;
}) {
  const { t, language } = useI18n();
  const full = useContext(BookingDocumentSection) === "system";
  const [page, setPage] = useState(1);
  const printForm = (form: "chart" | "initial-exam") => full && canPrintClinical ? {
    label: t(form === "chart" ? "medical.booking.printChart" : "medical.booking.printInitialExam"),
    open: () => openPath(`/app/documents/booking/${form}/${appointment.id}`),
  } : undefined;
  const printChart = printForm("chart");
  const printExam = printForm("initial-exam");
  const canListPayments = canViewPayments && !!appointment.client && !!userId;
  const payments = useQuery({ ...calendarAppointmentPaymentQuery(appointment, appointment.client ?? 0, userId ?? 0, page),
    enabled: canListPayments });
  if (!patientPath && !canOpenExam && !form058Path && !canListPayments && !canPrintClinical)
    return <p className="text-sm text-platforma-subtle">{t("medical.booking.noSystemDocuments")}</p>;
  const manual = payments.data?.results.filter(row => row.source === "manual") ?? [];
  const hasPages = !!(payments.data?.previous || payments.data?.next);
  return <div className="bd-group" data-testid="visit-system-documents">
      <h3>{t("medical.booking.systemDocuments")}</h3>
      <div className="bd-group">
        {(patientPath || printChart) && <CalendarSystemDocumentLink label={t("medical.page.patientCard")} disabled={disabled}
          onClick={patientPath ? () => openPath(patientPath) : undefined} print={printChart}>
          {t("medical.booking.docs.chart")}
        </CalendarSystemDocumentLink>}
        {(patientPath || canOpenExam || printExam) && <CalendarSystemDocumentLink label={t("medical.booking.openVisitExam")}
          disabled={disabled} onClick={canOpenExam ? () => openPath(`/app/appointments/${appointment.id}`) : undefined}
          print={printExam}>
          {t("medical.booking.docs.exam")}
        </CalendarSystemDocumentLink>}
        {(form058Path || patientPath) && <CalendarSystemDocumentLink label="058/у" disabled={disabled}
          onClick={form058Path ? () => openPath(form058Path) : undefined}>{t("medical.booking.docs.form")}</CalendarSystemDocumentLink>}
        {canListPayments && <CalendarSystemDocumentLink label={t("medical.booking.preliminaryReceipt")} disabled={disabled || !canPrintPreliminary}
          onClick={() => openPath(`/app/documents/booking/preliminary-receipt/${appointment.id}`)}>{t("medical.booking.docs.check")}</CalendarSystemDocumentLink>}
        {canReconcile && <CalendarSystemDocumentLink label={t("medical.booking.reconciliation")} disabled={disabled}
          onClick={() => openPath(`/app/documents/booking/reconciliation/${appointment.client}`)}>{t("medical.booking.docs.statement")}</CalendarSystemDocumentLink>}
      </div>
      {canListPayments && !manual.length && !hasPages && !payments.error && !payments.isPending ?
        <CalendarSystemDocumentLink disabled hint={t("medical.booking.noPaymentDocuments")}>{t("medical.booking.docs.receipt")}</CalendarSystemDocumentLink>
        : canListPayments && <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t("medical.booking.paymentDocuments")}</h3>
        {payments.isPending ? <LoadingState /> : payments.error
          ? <ErrorState error={payments.error} inFlow onReadRetry={() => payments.refetch()} />
          : manual.length ? <ul className="divide-y divide-platforma-border">
            {manual.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>{t(row.kind === "receipt" ? "payments.receipt" : "payments.refundKind")} · {formatDateTime(row.occurred_at, timezone, true, language)}</span>
              <div className="flex flex-wrap items-center gap-1">
                {row.kind === "receipt" ? <>
                  <Button variant="ghost" disabled={disabled} onClick={() => openPath(`/app/documents/payment/${row.id}?lang=ru`)}>{t("medical.booking.receiptRu")}</Button>
                  <Button variant="ghost" disabled={disabled} onClick={() => openPath(`/app/documents/payment/${row.id}?lang=kk`)}>{t("medical.booking.receiptKk")}</Button>
                  <Button variant="ghost" disabled={disabled} onClick={() => openPath(`/app/documents/payment/${row.id}?layout=thermal`)}>{t("medical.booking.receiptThermal")}</Button>
                  <Button variant="ghost" disabled={disabled} onClick={() => openPath(`/app/documents/payment/${row.id}?layout=duplicate`)}>{t("medical.booking.receiptDuplicate")}</Button>
                </> : <Button variant="ghost" disabled={disabled} onClick={() => openPath(`/app/documents/payment/${row.id}`)}>{t("common.open")}</Button>}
                {!disabled && <NativePdfButton icon load={signal => paymentsApi.document(appointment.business, row.id, language, signal)} />}
              </div>
            </li>)}
          </ul> : <p className="text-sm text-platforma-subtle">{t("medical.booking.noPaymentDocuments")}</p>}
        {hasPages && <div className="flex gap-2">
          <Button variant="secondary" disabled={disabled || !payments.data?.previous} onClick={() => setPage(value => value - 1)}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={disabled || !payments.data?.next} onClick={() => setPage(value => value + 1)}>{t("pagination.next")}</Button>
        </div>}
      </div>}
  </div>;
}

// The viewer replaces this route. Remember the version path only in this tab, without the patient query.
let returnFile: { owner: string; path: string; top: number } | undefined;

export function CalendarVisitFiles({ appointment, userId, onState, actionTarget }: {
  appointment: Appointment; userId?: number; onState: (state: MedicalFilesState) => void; actionTarget: HTMLDivElement | null;
}) {
  const { t } = useI18n();
  const location = useLocation();
  const scope = useQuery({
    queryKey: ["booking-file-scope", userId, appointment.business, appointment.id, appointment.status, appointment.visit_status],
    retry: false, gcTime: 0,
    queryFn: async ({ signal }): Promise<MedicalFileWorkspaceScope | null> => {
      const target = { business_id: appointment.business, appointment_id: appointment.id };
      try {
        const context = await medicalClinicalApi.appointmentContext(target, signal);
        return context.sections?.files && context.encounter
          ? { ...target, patient_id: context.patient.id, encounter_id: context.encounter.id } : null;
      } catch (error) {
        if (appointment.status !== "completed" || !["permission", "not_found"].includes(normalizeAppError(error).category)) throw error;
        const access = await medicalClinicalApi.completedHistoryScope(target, signal);
        const readScope = { business_id: appointment.business, patient_id: access.patient_id, participation_id: access.participation_id };
        const history = await medicalClinicalApi.workspace({ ...readScope, state: "finalized", history_appointment_id: appointment.id }, signal);
        const encounter = history.encounters.find(item => item.appointment_id === appointment.id);
        return encounter ? { ...readScope, encounter_id: encounter.id } : null;
      }
    },
  });
  const section = useRef<HTMLElement>(null);
  const owner = `${userId}:${appointment.business}:${appointment.id}`;
  const returning = location.state?.bookingFilesAppointment === appointment.id;
  useEffect(() => {
    const root = section.current;
    const target = returnFile;
    if (!returning || target?.owner !== owner) {
      returnFile = undefined;
      return;
    }
    if (!root || !scope.data) return;

    // The list loads after the visit. Never take focus back from someone already using the form.
    const restore = () => {
      const link = root.querySelector<HTMLAnchorElement>(`a[href^="${target.path}?"]`);
      if (!link || returnFile !== target) return;
      observer.disconnect();
      returnFile = undefined;
      const active = document.activeElement;
      if (active && active !== document.body && !active.matches(".visit-title, [role=dialog], .booking-dialog header button")) return;
      link.focus({ preventScroll: true });
      const pane = root.closest(".bk-scroll");
      if (pane) pane.scrollTop = target.top;
      link.scrollIntoView({ block: "nearest" });
    };
    const observer = new MutationObserver(restore);
    observer.observe(root, { childList: true, subtree: true });
    restore();
    return () => observer.disconnect();
  }, [owner, returning, scope.data]);

  const returnTo = location.pathname + location.search + location.hash;
  return <section ref={section} onClickCapture={event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link && /^\/app\/documents\/file\/\d+\/\d+$/.test(link.pathname)) {
      returnFile = { owner, path: link.pathname, top: link.closest(".bk-scroll")?.scrollTop ?? 0 };
    }
  }} className="min-w-0 space-y-3 border-t border-platforma-border pt-3" data-testid="visit-document-files">
    <h4 className="sr-only">{t("medical.booking.visitFiles")}</h4>
      {scope.isPending ? <LoadingState /> : scope.error
        ? <ErrorState error={scope.error} inFlow onReadRetry={() => scope.refetch()} />
        : scope.data ? <Suspense fallback={<LoadingState />}>
          <MedicalFilesWorkspace scope={scope.data} active initialCurrentEncounter patientPresentation
            visitPresentation={{ returnTo, appointmentId: appointment.id, actionTarget }} onState={onState} onDenied={ignoreFileDenial} />
        </Suspense>
          : <p className="text-sm text-platforma-subtle">{t("medical.booking.visitFilesUnavailable")}</p>}
  </section>;
}
