import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import axios from "axios";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { resolveClientClinicalScope } from "../../api/clientMedicalSummary";
import { Link, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthProvider";
import { PatientToothChart } from "./ToothChart";
import "./clinicalHistory.css";
import { clinicalFields, medicalClinicalApi, type AppointmentClinicalContext, type ClinicalReadScope, type ClinicalWorkspace,
  type EncounterHistory, type EncounterVersion, type ClinicalHistoryOptions } from "../../api/medicalClinical";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { CrmDataTable } from "../../components/crm/CrmDataTable";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDateTime } from "../../lib/format";
import { localeByLanguage } from "../calendar/calendarConstants";
import { ClinicalPlanStepsRead } from "./ClinicalPlanSteps";
import { EncounterOrdersEntry } from "./orders/OrderWorkspace";
import { EncounterDocumentsEntry } from "./documents/DocumentWorkspace";
import { Form057VisitFields } from "./documents/Form057VisitFields";
import { Form058ChildExamFields } from "./documents/Form058ChildExamFields";
import { Form057PreventionRead } from "./documents/Form057PreventionFields";
import { Form057CourseRead } from "./documents/Form057CourseFields";
import { Form057OrthodonticFields } from "./documents/Form057OrthodonticFields";
import { Form057InstallationSummary } from "./documents/Form057OrthodonticInstallation";
import { Form057ProstheticFields, Form057ProstheticPlacementSummary } from "./documents/Form057ProstheticFields";
import { Form057SurgerySummary } from "./documents/Form057SurgeryFields";

import { ClinicalHistoryFilters } from "./ClinicalHistoryFilters";
import { historyScopeKey, useHistoryNavigation, type HistoryMemory, type HistoryNavigation } from "./clinicalHistoryNavigation";

type Denied = (cause: unknown) => void;
function isDenied(cause: unknown) {
  return axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0);
}

export function ClinicalHistory({ context, onDenied, memory }: { context: AppointmentClinicalContext; onDenied: Denied; memory?: HistoryMemory }) {
  const scope = useMemo(() => ({ business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id }), [context]);
  return <HistoryPage key={historyScopeKey(scope)} scope={scope} memory={memory} onDenied={onDenied} />;
}

export function AppointmentExamHistory({ businessId, clientId, appointmentId, userId, render }: {
  businessId: number; clientId?: number; appointmentId: number; userId?: number;
  render?: (scope: ClinicalReadScope, onDenied: Denied) => ReactNode;
}) {
  const { t } = useI18n();
  const location = useLocation();
  const queryParams = new URLSearchParams(location.search);
  const snapshot = queryParams.get("exam");
  const sourceVisit = queryParams.get("source_visit");
  const [denial, setDenial] = useState<unknown>(null);
  const query = useQuery({
    queryKey: ["appointment-exam-history-basis", businessId, clientId, appointmentId, userId], retry: false, gcTime: 0,
    queryFn: async ({ signal }): Promise<ClinicalReadScope | null> => {
      try {
        const context = await medicalClinicalApi.appointmentContext({ business_id: businessId, appointment_id: appointmentId }, signal);
        if (context.business_id !== businessId || context.appointment.id !== appointmentId ||
          (clientId !== undefined && context.patient.client_id !== clientId)) return null;
        return { business_id: businessId, patient_id: context.patient.id, appointment_id: appointmentId };
      } catch (error) {
        if (!axios.isAxiosError(error) || ![403, 404].includes(error.response?.status ?? 0)) throw error;
      }
      try {
        const basis = await medicalClinicalApi.completedHistoryScope({ business_id: businessId, appointment_id: appointmentId }, signal);
        return { business_id: businessId, patient_id: basis.patient_id, participation_id: basis.participation_id };
      } catch (error) {
        if (!axios.isAxiosError(error) || ![403, 404].includes(error.response?.status ?? 0)) throw error;
      }
      return clientId === undefined ? null : (await resolveClientClinicalScope(businessId, clientId, signal)) ?? null;
    },
  });
  const error = query.error ?? denial;
  if (error) return <ErrorState message={isDenied(error) ? t("medical.denied") : getApiErrorMessage(error)}
    action={<Button variant="secondary" onClick={() => { setDenial(null); void query.refetch(); }}>{t("common.retry")}</Button>} />;
  if (query.isPending) return <LoadingState />;
  if (!query.data) return <p className="entity-empty">{t("medical.history.accessRequired")}</p>;
  if (render) {
    if (sourceVisit !== null && query.data.appointment_id !== appointmentId) return <p className="entity-empty">{t("medical.denied")}</p>;
    return <>{render(query.data, setDenial)}</>;
  }
  if (sourceVisit !== null) {
    // Historical source links borrow only the currently selected appointment's authority.
    if (query.data.appointment_id !== appointmentId) return <p className="entity-empty">{t("medical.denied")}</p>;
    if (sourceVisit === "all" && snapshot === null) return <HistoryPage key={historyScopeKey(query.data)} scope={query.data} onDenied={setDenial} />;
    const pastVisitId = Number(sourceVisit);
    if (!snapshot || !Number.isSafeInteger(pastVisitId) || pastVisitId <= 0) return <p className="entity-empty">{t("medical.history.empty")}</p>;
    return <AppointmentExamSnapshot key={`${pastVisitId}:${snapshot}`} scope={query.data}
      appointmentId={pastVisitId} versionId={Number(snapshot)} onDenied={setDenial} />;
  }
  if (snapshot !== null) return <AppointmentExamSnapshot key={snapshot} scope={query.data}
    appointmentId={appointmentId} versionId={Number(snapshot)} onDenied={setDenial} />;
  return <HistoryPage key={historyScopeKey(query.data)} scope={query.data} onDenied={setDenial} appointmentFilter={appointmentId} />;
}

export function ParticipationClinicalHistory({ businessId, patientId, participationId, onDenied, memory }: {
  businessId: number; patientId: number; participationId: number; onDenied: Denied; memory?: HistoryMemory;
}) {
  const scope = useMemo(() => ({ business_id: businessId, patient_id: patientId, participation_id: participationId }),
    [businessId, patientId, participationId]);
  return <ParticipationHistoryPage key={historyScopeKey(scope)} scope={scope} memory={memory} onDenied={onDenied} />;
}

function ParticipationHistoryPage({ scope, memory, onDenied }: {
  scope: ClinicalReadScope; memory?: HistoryMemory; onDenied: Denied;
}) {
  const { t, language } = useI18n();
  const [data, setData] = useState<ClinicalWorkspace | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [navigation, change] = useHistoryNavigation(scope, memory);
  const { cursor, selected, filters } = navigation;
  const [options, setOptions] = useState<ClinicalHistoryOptions>({ branches: [], authors: [] });
  const onPage = (value: number | undefined) => change({ ...navigation, cursor: value, selected: undefined });
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(null);
    medicalClinicalApi.workspace({ ...scope, ...filters, before_id: cursor }, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setData(value); setOptions(value.filter_options ?? { branches: [], authors: [] }); } })
      .catch(cause => { if (!controller.signal.aborted) { if (isDenied(cause)) onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [scope, cursor, filters, attempt, onDenied]);
  return <section className="space-y-4" data-testid="clinical-history">
    <h2 className="text-base font-semibold">{t("medical.clinical.history")}</h2>
    <ClinicalHistoryFilters value={navigation.input} options={options} loading={!data && !error}
      onChange={input => change({ ...navigation, input })}
      onApply={() => { change({ ...navigation, filters: { ...navigation.input }, cursor: undefined, selected: undefined }); }}
      onReset={() => change({ filters: {}, input: {}, revisions: {} })} />
    {error ? <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} /> : !data ? <LoadingState /> : <>
    {!data.encounters.length ? <p className="text-sm text-platforma-subtle">{t("medical.clinical.historyEmpty")}</p> : <ul className="divide-y divide-platforma-border">
      {data.encounters.map(item => <li key={item.id}>
        <Button variant="ghost" size="lg" className="w-full justify-start text-left" aria-pressed={selected === item.id} onClick={() => change({ ...navigation, selected: item.id })}>
          <span className="min-w-0 space-y-1">
            <span className="block">{formatDateTime(item.started_at, undefined, true, localeByLanguage[language])}</span>
            <span className="block break-words text-sm font-normal">{item.branch_name} · {item.primary_clinician_name || t("medical.clinical.authorUnknown")}</span>
            <span className="block break-words text-sm font-normal">{t("medical.clinical.currentAuthor")}: {item.author_name || t("medical.clinical.authorUnknown")}</span>
            <span className="block text-sm font-normal">{t(`medical.clinical.state.${item.state}`)}</span>
          </span>
        </Button>
      </li>)}
    </ul>}
    <div className="flex flex-wrap gap-2">
      {cursor !== undefined ? <Button size="lg" variant="secondary" onClick={() => onPage(undefined)}>{t("medical.clinical.newest")}</Button> : null}
      {data.next_before_id !== null ? <Button size="lg" variant="secondary" onClick={() => onPage(data.next_before_id!)}>{t("medical.clinical.older")}</Button> : null}
    </div>
    {selected !== undefined && data.encounters.some(item => item.id === selected) ? <>
      {data.encounters.filter(item => item.id === selected).map(item => <div key={item.id} className="flex flex-wrap gap-2">
        <EncounterOrdersEntry scope={scope} encounter={item} />
        <EncounterDocumentsEntry scope={scope} encounter={item} />
      </div>)}
      <RevisionPage key={`${selected}:${navigation.revisions[selected]?.cursor ?? "first"}`} encounterId={selected} scope={scope} onDenied={onDenied} navigation={navigation} onNavigate={change} />
    </> : null}
    </>}
  </section>;
}

export function HistoryPage({ scope, memory, appointmentFilter, patientPage }: {
  scope: ClinicalReadScope; memory?: HistoryMemory; onDenied: Denied; appointmentFilter?: number; patientPage?: boolean;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const historyPath = useLocation();
  const params = new URLSearchParams(historyPath.search);
  const versionId = patientPage ? params.get("exam") : null;
  const visitId = patientPage ? params.get("visit") : null;
  const snapshot = versionId !== null || visitId !== null;
  const [navigation, change] = useHistoryNavigation(scope, memory);
  const { cursor, filters, input } = navigation;
  const [options, setOptions] = useState<ClinicalHistoryOptions>({ branches: [], authors: [] });
  const query = useQuery<ClinicalWorkspace>({
    queryKey: ["completed-clinical-history", user?.id, scope, cursor, appointmentFilter, filters], enabled: !snapshot, retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalClinicalApi.workspace({ ...scope, ...filters, state: "finalized", before_id: cursor, history_appointment_id: appointmentFilter }, signal),
  });
  const data = query.data;
  useEffect(() => { if (data?.filter_options) setOptions(data.filter_options); }, [data]);
  const sourceContext = scope.appointment_id && new URLSearchParams(historyPath.search).get("source_visit") === "all"
    ? `/app/appointments/${scope.appointment_id}` : null;
  const showPage = (value?: number) => change({ ...navigation, cursor: value, selected: undefined });
  const pageControls = (cursor !== undefined || data?.next_before_id != null) && <div className="exam-history-pages">
    {cursor !== undefined && <Button variant="ghost" onClick={() => showPage()}>{t("medical.clinical.newest")}</Button>}
    {data?.next_before_id != null && <Button variant="ghost" onClick={() => showPage(data.next_before_id!)}>{t("medical.clinical.older")}</Button>}
  </div>;
  if (snapshot) {
    params.delete("exam");
    params.delete("visit");
    return <AppointmentExamSnapshot key={`${visitId}:${versionId}`} scope={scope} appointmentId={Number(visitId)}
      versionId={Number(versionId)} patientBack={`${historyPath.pathname}?${params}`} />;
  }
  const openSnapshot = (appointment: number, version: number) => {
    const search = new URLSearchParams(historyPath.search);
    search.set("clinical", "history");
    search.set("visit", String(appointment));
    search.set("exam", String(version));
    return { pathname: historyPath.pathname, search: search.toString() };
  };
  return <section className="exam-history" data-testid="clinical-history">
    <h2>{t(patientPage ? "medical.history.patientTitle" : "medical.history.title")}</h2>
    {patientPage && !isDenied(query.error) && <ClinicalHistoryFilters value={input} options={options} finalizedOnly loading={query.isPending}
      onChange={next => change({ ...navigation, input: next })}
      onApply={() => change({ ...navigation, filters: input, cursor: undefined })}
      onReset={() => change({ filters: {}, input: {}, revisions: {} })} />}
    {query.error ? <ErrorState message={getApiErrorMessage(query.error)}
      error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} /> :
      !data ? <LoadingState /> : !data.encounters.length ?
        <p className="entity-empty">{t(Object.keys(filters).length ? "common.noResults" : "medical.history.empty")}</p> :
      patientPage ? <CrmDataTable footer={pageControls}>
        <div className="patient-visits-table patient-visit-records patient-exam-history-table"><table role="table">
          <thead role="rowgroup"><tr role="row">{["appointment.date", "medical.page.exam", "records.specialist", "medical.branch", "records.status"].map(column =>
            <th scope="col" key={column}>{t(column)}</th>)}<th scope="col"><span className="sr-only">{t("medical.history.openExam")}</span></th></tr></thead>
          <tbody role="rowgroup">{data.encounters.map(item => <tr key={item.id} role="row">
            <td role="cell" className="patient-visit-date"><time dateTime={item.started_at}>{formatDateTime(item.started_at, business?.timezone, true, localeByLanguage[language])}</time></td>
            <td role="cell" className="patient-visit-service">{t("medical.page.exam")}</td>
            <td role="cell" className="patient-visit-specialist">{item.primary_clinician_name || t("medical.clinical.authorUnknown")}</td>
            <td role="cell" className="patient-visit-branch">{item.branch_name || "—"}</td>
            <td role="cell" className="patient-visit-status"><StatusBadge status="visit_completed" size="sm" /></td>
            <td role="cell" className="patient-visit-action"><Link className="entity-text-link platforma-focus-ring" to={openSnapshot(item.appointment_id, item.version_id)}
              state={historyPath.state}>{t("medical.history.openExam")}<ArrowRight size={16} aria-hidden /></Link></td>
          </tr>)}</tbody>
        </table></div>
      </CrmDataTable> : <>
          <ul className="exam-history-rows divide-y divide-platforma-border">
            {data.encounters.map(item => <li key={item.id}>
              <time dateTime={item.started_at}>{formatDateTime(item.started_at, undefined, true, localeByLanguage[language])}</time>
              <span>{item.primary_clinician_name || t("medical.clinical.authorUnknown")} · {item.branch_name}</span>
              <Link className="entity-text-link platforma-focus-ring"
                to={sourceContext ? `${sourceContext}?tab=timeline&source_visit=${item.appointment_id}&exam=${item.version_id}`
                  : `/app/appointments/${item.appointment_id}?tab=timeline&exam=${item.version_id}`}
                state={{ examReturnTo: historyPath.pathname + historyPath.search }}>{t("medical.history.viewExam")}</Link>
            </li>)}
          </ul>
          {pageControls}
        </>}
  </section>;
}

function AppointmentExamSnapshot({ scope, appointmentId, versionId, onDenied, patientBack }: {
  scope: ClinicalReadScope; appointmentId: number; versionId: number; onDenied?: Denied; patientBack?: string;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const [denial, setDenial] = useState<unknown>(null);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [navigation, change] = useHistoryNavigation(scope);
  const deny = useCallback((cause: unknown) => { setDenial(cause); onDenied?.(cause); }, [onDenied]);
  const returnPath = location.state?.examReturnTo;
  const fromRecords = returnPath === "/app/documents/records";
  const fromRegistry = fromRecords || returnPath === "/app/documents/patients";
  const fromForm057 = typeof returnPath === "string" && /^\/app\/documents\/form-057(?:\?|$)/.test(returnPath);
  const back = fromRegistry || fromForm057 || (typeof returnPath === "string" && /^\/app\/(appointments|patients)\/\d+(?:[/?]|$)/.test(returnPath))
    ? returnPath : scope.appointment_id && scope.appointment_id !== appointmentId
      ? `/app/appointments/${scope.appointment_id}?tab=timeline&source_visit=all` : `/app/appointments/${appointmentId}?tab=timeline`;
  const query = useQuery({
    queryKey: ["appointment-exam-snapshot", user?.id, scope, appointmentId, versionId], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!Number.isSafeInteger(versionId) || versionId <= 0 || !Number.isSafeInteger(appointmentId) || appointmentId <= 0) return null;
      const page = await medicalClinicalApi.workspace({ ...scope, state: "finalized", history_appointment_id: appointmentId }, signal);
      return page.encounters.find(item => item.appointment_id === appointmentId && item.version_id === versionId) ?? null;
    },
  });
  const encounter = query.data;
  useEffect(() => { if (patientBack && encounter) heading.current?.focus(); }, [patientBack, encounter]);
  const chart = encounter?.ended_at
    ? <PatientToothChart scope={scope} initialAsOf={encounter.ended_at} completedOnly onDenied={deny} />
    : <p>{t("medical.history.unavailable")}</p>;
  const error = query.error ?? denial;
  return <section className="exam-history" data-testid="appointment-exam-snapshot">
    <Link className="entity-text-link platforma-focus-ring" to={patientBack ?? back} state={patientBack ? location.state : undefined}>
      {patientBack && <ArrowLeft size={16} aria-hidden />}
      {t(patientBack ? "medical.history.backToPatientHistory" : fromForm057 ? "medical.documents.clinicSection"
        : fromRecords ? "medical.colleagues.medical_records" : fromRegistry ? "medical.documents.patientSection" : "medical.history.title")}
    </Link>
    {query.isPending ? <LoadingState /> : error ? <ErrorState error={error}
      onReadRetry={denial ? undefined : () => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} /> :
      !encounter ? <p className="entity-empty">{t("medical.history.empty")}</p> : <>
        <header className="exam-history-heading">
          <div>
            <div className="exam-history-heading-status"><h2 ref={heading} tabIndex={-1}>{t("medical.history.completedExam")}</h2>
              <StatusBadge status="visit_completed" size="sm" /><span>{t("medical.tooth.readOnly")}</span></div>
            <p><time dateTime={encounter.started_at}>{formatDateTime(encounter.started_at, business?.timezone, true, localeByLanguage[language])}</time>
              {" · "}{encounter.primary_clinician_name || t("medical.clinical.authorUnknown")}{" · "}{encounter.branch_name}</p>
          </div>
          {patientBack && <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${appointmentId}`}
            state={{ recordReturnTo: patientBack }}>{t("medical.history.linkedVisit", { id: appointmentId })}<ArrowRight size={16} aria-hidden /></Link>}
        </header>
        <VersionReader versionId={versionId} scope={scope} onDenied={deny} chart={chart} documentActions={
          <EncounterDocumentsEntry scope={scope} encounter={encounter} />
        } />
        <details className="appointment-summary-card" onToggle={event => setRevisionsOpen(event.currentTarget.open)}>
          <summary className="platforma-focus-ring cursor-pointer font-semibold">{t("medical.clinical.revisions")}</summary>
          {revisionsOpen && <RevisionPage key={navigation.revisions[encounter.id]?.cursor} encounterId={encounter.id} scope={scope}
            onDenied={deny} navigation={navigation} onNavigate={change} />}
        </details>
      </>}
  </section>;
}

export function DraftRevisionHistory({ encounterId, scope, onDenied }: {
  encounterId: number; scope: ClinicalReadScope; onDenied: Denied;
}) {
  const [navigation, change] = useHistoryNavigation(scope);
  return <RevisionPage encounterId={encounterId} scope={scope} navigation={navigation} onNavigate={change} onDenied={onDenied} />;
}

function RevisionPage({ encounterId, scope, onDenied, navigation, onNavigate }: {
  encounterId: number; scope: ClinicalReadScope; onDenied: Denied;
  navigation: HistoryNavigation; onNavigate: (next: HistoryNavigation) => void;
}) {
  const remembered = navigation.revisions[encounterId] ?? {};
  const cursor = remembered.cursor;
  const onPage = (value: number | undefined) => onNavigate({ ...navigation,
    revisions: { ...navigation.revisions, [encounterId]: { cursor: value } } });
  const setSelected = (value: number) => onNavigate({ ...navigation,
    revisions: { ...navigation.revisions, [encounterId]: { ...remembered, selected: value } } });
  const { t, language } = useI18n();
  const [data, setData] = useState<EncounterHistory | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const selected = data?.versions.some(item => item.version_id === remembered.selected) ? remembered.selected! : data?.versions[0]?.version_id ?? null;
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(null);
    medicalClinicalApi.history(encounterId, { ...scope, before_revision: cursor }, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setData(value); } })
      .catch(cause => { if (!controller.signal.aborted) { if (isDenied(cause)) onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [encounterId, scope, cursor, attempt, onDenied]);
  if (error) return <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} />;
  if (!data) return <LoadingState />;
  return <section className="space-y-4 border-t border-platforma-border pt-4" data-testid="clinical-revisions">
    <h3 className="text-base font-semibold">{t("medical.clinical.revisions")}</h3>
    <div className="flex flex-wrap gap-2">
      {data.versions.map(item => <Button key={item.version_id} size="lg" variant={selected === item.version_id ? "secondary" : "ghost"}
        aria-pressed={selected === item.version_id} onClick={() => setSelected(item.version_id)}>
        <span>{t("medical.clinical.revision")} {item.revision}<span className="block text-xs font-normal">{formatDateTime(item.created_at, undefined, true, localeByLanguage[language])}</span></span>
      </Button>)}
    </div>
    <div className="flex flex-wrap gap-2">
      {cursor !== undefined ? <Button size="lg" variant="secondary" onClick={() => onPage(undefined)}>{t("medical.clinical.newest")}</Button> : null}
      {data.next_before_revision !== null ? <Button size="lg" variant="secondary" onClick={() => onPage(data.next_before_revision!)}>{t("medical.clinical.older")}</Button> : null}
    </div>
    {selected !== null ? <VersionReader key={selected} versionId={selected} scope={scope} onDenied={onDenied} /> : <p className="text-sm text-platforma-subtle">{t("medical.clinical.historyEmpty")}</p>}
  </section>;
}

export function VersionReader({ versionId, scope, onDenied, chart, documentActions }: {
  versionId: number; scope: ClinicalReadScope; onDenied: Denied; chart?: ReactNode; documentActions?: ReactNode;
}) {
  const { t, language } = useI18n();
  const [data, setData] = useState<EncounterVersion | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(null);
    medicalClinicalApi.version(versionId, scope, controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(cause => { if (!controller.signal.aborted) { if (isDenied(cause)) onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [versionId, scope, attempt, onDenied]);
  if (error) return <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} />;
  if (!data) return <LoadingState />;
  const fieldRow = (field: typeof clinicalFields[number]) => <div key={field}>
        <dt className="text-sm font-semibold text-platforma-subtle">{t(`medical.clinical.${field}`)}</dt>
        <dd className="mt-1 whitespace-pre-wrap break-words text-sm text-platforma-text">{data.content.not_applicable?.[field] !== undefined
          ? `${t("medical.clinical.notApplicable")}: ${data.content.not_applicable[field]}`
          : field === "procedures" && data.content.procedure_items?.length ? <>
            {data.content.procedures && <p>{data.content.procedures}</p>}
            <ul className="mt-1 space-y-2">
              {data.content.procedure_items.map(item => <li key={item.id}>
                <p className="font-medium">{item.service_name}</p>
                {item.filling_indication && <p>{t(`medical.page.filling.${item.filling_indication}`)}</p>}
                <Form057SurgerySummary value={item.surgery} />
                <Form057InstallationSummary value={item.orthodontic_installation} />
                <Form057ProstheticPlacementSummary value={item.prosthetic_placement} />
                {item.teeth.length > 0 && <p>{t("medical.plan.teeth")} · {item.teeth.join(", ")}</p>}
                {item.surface_observations?.length ? <p>{t("medical.page.treatmentSurfaces")} · {item.surface_observations.map(row => `${row.tooth} · ${row.surface}`).join(", ")}</p> : null}
                {item.description && <p className="text-platforma-muted">{item.description}</p>}
              </li>)}
            </ul>
          </> : data.content[field] || t("medical.clinical.notRecorded")}</dd>
      </div>;
  return <article className={chart ? "exam-snapshot-content" : "space-y-4 rounded-card border border-platforma-border bg-surface-card p-4"} data-testid="clinical-version">
    <div className={chart ? "exam-snapshot-main" : "space-y-4"}>
    <p className="break-words text-sm text-platforma-subtle">
      {!chart && <>{t("medical.clinical.readOnly")} · </>}
      {t("medical.clinical.revision")} {data.revision} · {formatDateTime(data.created_at, undefined, true, localeByLanguage[language])} · {data.author_name || t("medical.clinical.authorUnknown")}
    </p>
    {chart && <>
      <dl className="appointment-summary-card">{fieldRow("complaints")}</dl>
      <div className="appointment-exam-card">{chart}</div>
      <dl className="appointment-summary-card">{fieldRow("diagnosis")}{fieldRow("epicrisis")}</dl>
    </>}
    <dl className="space-y-4">
      {(chart ? clinicalFields.filter(field => !["complaints", "diagnosis", "epicrisis", "procedures"].includes(field)) : clinicalFields).map(fieldRow)}
      {data.reason ? <div><dt className="text-sm font-semibold text-platforma-subtle">{t("medical.reason")}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-sm">{data.reason}</dd></div> : null}
    </dl>
    <VersionSupplement data={data} />
    {!chart && !!data.content.procedure_items?.length && <section className="space-y-2"><h3 className="font-semibold">{t("medical.page.treatment")}</h3>
      <ul className="space-y-2">{data.content.procedure_items.map(item => <li key={item.id} className="break-words border-t border-platforma-border pt-2">
        <strong>{item.service_name}</strong> · {item.teeth.join(", ")} · {t("medical.page.minutes", { count: item.duration_minutes })}
        <Form057InstallationSummary value={item.orthodontic_installation} />
        <p className="whitespace-pre-wrap">{item.description}</p>
      </li>)}</ul>
    </section>}
    </div>
    {chart && <aside className="exam-snapshot-context">
      <dl className="appointment-summary-card">{fieldRow("procedures")}</dl>
      <section className="appointment-summary-card">{documentActions}</section>
    </aside>}
  </article>;
}

export function VersionSupplement({ data, plan = true }: { data: EncounterVersion; plan?: boolean }) {
  return <>
    <Form058ChildExamFields content={data.content} />
    <Form057VisitFields content={data.content} />
    <Form057PreventionRead content={data.content} />
    <Form057CourseRead content={data.content} />
    <Form057OrthodonticFields content={data.content} />
    <Form057ProstheticFields content={data.content} />
    {plan && <ClinicalPlanStepsRead content={data.content} />}
  </>;
}
