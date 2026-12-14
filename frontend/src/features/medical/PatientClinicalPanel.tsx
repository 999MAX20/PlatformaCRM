import { PatientOrderList, TreatmentPlan } from "../dentalWorkspace/PatientTreatment";
import { ChartView, NoChart } from "../dentalWorkspace/ChartView";
import { ExamBrowser } from "../dentalWorkspace/ReadExams";
import { usePatientPage } from "../dentalWorkspace/PatientScope";
import { Tabs as PageTabs, useWidth } from "../dentalWorkspace/elements";
import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "react-router";
import { medicalClinicalApi, type AppointmentClinicalContext, type ClinicalContent, type ClinicalReadScope, type EncounterSummary, type EncounterVersion } from "../../api/medicalClinical";
import { medicalOrdersApi, type OrderScope, type OrderVersion } from "../../api/medicalOrders";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { Tabs } from "../../components/ui/Tabs";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { formatDateTime } from "../../lib/format";
import { PatientToothChart } from "./ToothChart";
import { HistoryPage } from "./ClinicalHistory";
import type { HistoryMemory } from "./clinicalHistoryNavigation";
import { OrderContentView, OrderHistory } from "./orders/OrderWorkspace";
import { Select } from "../../components/ui/Select";
import { Textarea } from "../../components/ui/Textarea";
import { OrderEditor } from "./orders/OrderEditor";
import { ClinicalPlanBooking } from "./ClinicalPlanBooking";
import { ClinicalPlanTeeth } from "./ClinicalPlanTeeth";
import { ClinicalPlanVisitLink } from "./ClinicalPlanVisitLink";
import { MedicalRoleCommand, type RoleDraftState } from "./roles/MedicalRoleCommand";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import { ClinicalViewNavigationProvider } from "./clinicalViewNavigation";
import { localeByLanguage } from "../calendar/calendarConstants";
import "./appointmentReference.css";

type ClinicalViewProps = { scope: ClinicalReadScope; returnTo: string; onEditor: (open: boolean) => void };
type PatientClinicalPanelProps = ClinicalViewProps & { onFiles?: (tooth: number) => void };

export function PatientClinicalPanel(props: PatientClinicalPanelProps) {
  return <ClinicalViewNavigationProvider><PatientClinicalTabs {...props} /></ClinicalViewNavigationProvider>;
}

function PatientClinicalTabs({ scope, onFiles, returnTo, onEditor }: PatientClinicalPanelProps) {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const patientPage = location.pathname.startsWith("/app/patients/");
  const params = new URLSearchParams(location.search);
  const historyMemory = useRef<HistoryMemory["current"]>(new Map());
  const [localTab, setLocalTab] = useState("teeth");
  const [error, setError] = useState<unknown>(null);
  const prefix = useId();
  const options = [
    { value: "teeth", label: t("medical.tooth.title") },
    ...(patientPage ? [{ value: "history", label: t("medical.history.patientTitle") }] : []),
    { value: "plan", label: t("medical.page.plan") },
    { value: "orders", label: t("medical.orders.title") },
    ...(!patientPage ? [{ value: "history", label: t("medical.history.title") }] : []),
  ];
  const requestedTab = params.get("clinical");
  const tab = patientPage ? options.find(option => option.value === requestedTab)?.value ?? "teeth" : localTab;
  function selectTab(next: string) {
    if (!patientPage) { setLocalTab(next); return; }
    if (next === tab) return;
    for (const key of ["exam", "visit", "asOf", "snapshot", "version", "dentition", "tooth", "planSource"]) params.delete(key);
    if (next === "teeth") params.delete("clinical");
    else params.set("clinical", next);
    navigate({ search: params.toString() }, { state: location.state });
  }
  if (patientPage) return <PatientChartSections {...{ scope, returnTo, onFiles, onEditor, historyMemory, options, tab, selectTab }} />;
  return <>
    <Tabs value={tab} onChange={selectTab} options={options} className="patient-subtabs" idPrefix={prefix} ariaLabel={t("medical.clinical.title")} />
    {options.map(option => <div key={option.value} hidden={tab !== option.value} role="tabpanel"
      id={`${prefix}-panel-${option.value}`} aria-labelledby={`${prefix}-tab-${option.value}`} className="patient-clinical-content">
      {tab === option.value && (tab === "teeth"
        ? error ? <ReadError error={error} retry={() => setError(null)} /> :
          <div className="appointment-exam-card patient-chart-card"><PatientToothChart scope={scope} onDenied={setError} onFiles={onFiles} /></div>
        : tab === "plan" ? <PatientTreatmentPlan scope={scope} returnTo={returnTo} onEditor={onEditor} />
          : tab === "orders" ? <PatientOrders scope={scope} returnTo={returnTo} onEditor={onEditor} />
            : <HistoryPage scope={scope} onDenied={setError} memory={historyMemory} patientPage={patientPage} />)}
    </div>)}
  </>;
}

function PatientChartSections({ scope, returnTo, onEditor, onFiles, historyMemory, options, tab, selectTab }: PatientClinicalPanelProps & {
  options: { label: string; value: string }[]; tab: string; selectTab: (key: string) => void; historyMemory: HistoryMemory;
}) {
  const { t } = useI18n();
  const { summary, zone, tabs } = usePatientPage();
  const width = useWidth();
  const [error, setError] = useState<unknown>(null);
  return <>
    <PageTabs title={t("dental.page.chartTabs")} sub cap={width < 610 ? 2 : 5}
      list={options.map(item => item.value === "teeth" ? { ...item, label: t("dental.page.teeth") } : item)}
      active={tab} choose={selectTab} />
    {summary.error || error ? <div className="pv-native"><ReadError error={error || summary.error}
      retry={() => { setError(null); void summary.refetch(); }} /></div> :
      summary.isPending ? <LoadingState /> :
      !summary.data?.overview.active_record ? <NoChart /> :
      tab === "teeth" ? <ChartView scope={scope} onDenied={setError} onFiles={onFiles} /> :
      tab === "history" ? <ExamBrowser scope={scope} onDenied={setError} zone={zone} onFiles={onFiles}
        canOpen={tabs.some(tab => tab.value === "visits")} memory={historyMemory} /> :
      tab === "plan" ? <TreatmentPlan scope={scope} onEditor={onEditor}
        editor={(initial, version, context, onClose, onSaved) => <PatientPlanStepEditor {...{ initial, version, context, onClose, onSaved }} />} /> :
      <PatientOrders patientPage {...{ scope, returnTo, onEditor }} />}
  </>;
}

function ReadError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  return [401, 403, 404].includes(normalizeAppError(error).status ?? 0)
    ? <p role="status" className="entity-empty">{t("medical.denied")}</p>
    : <ErrorState error={error} action={<Button variant="secondary" onClick={retry}>{t("common.retry")}</Button>} />;
}

function PatientTreatmentPlan({ scope, returnTo, onEditor }: ClinicalViewProps) {
  const { t, language } = useI18n();
  const query = useQuery({
    queryKey: ["patient-current-treatment-plan", scope], retry: false,
    queryFn: async ({ signal }) => {
      const overview = await medicalClinicalApi.overview(scope, signal);
      const encounter = overview.latest_encounter;
      return encounter ? { encounter, version: await medicalClinicalApi.version(encounter.version_id, scope, signal) } : null;
    },
  });
  const [editing, setEditing] = useState<PlanStep>();
  const [editingPlan, setEditingPlan] = useState(false);
  const appointmentId = query.data?.encounter.appointment_id;
  const context = useQuery({
    queryKey: ["patient-plan-context", scope.business_id, appointmentId],
    enabled: !!appointmentId && !!scope.appointment_id, retry: false,
    queryFn: ({ signal }) => medicalClinicalApi.appointmentContext({ business_id: scope.business_id, appointment_id: appointmentId! }, signal),
  });
  const editable = context.data?.actions.save_draft && context.data.patient.id === scope.patient_id &&
    context.data.encounter?.id === query.data?.encounter.id && !context.error && !query.error;
  useEditorNavigationLock(!!editing && !!editable, onEditor);
  const steps = query.data?.version.content.plan_steps ?? [];
  function reload() { void query.refetch(); void context.refetch(); if (steps.some(step => step.visit_step)) void links.refetch(); }
  const links = useQuery({
    queryKey: ["patient-treatment-linked-visits", scope], enabled: steps.some(step => !!step.visit_step), retry: false,
    queryFn: ({ signal }) => medicalClinicalApi.patientPlans({ ...scope, archived: false }, signal),
  });
  const linkedSteps = new Map(links.data?.results.flatMap(plan => plan.steps.map(step => [step.id, step] as const)));
  const complete = steps.filter(step => step.visit_step && linkedSteps.get(step.visit_step.id)?.status === "completed").length;
  const date = (value: string) => formatDateTime(value, undefined, true, localeByLanguage[language]);
  const data = query.data;
  return <section aria-label={t("medical.page.plan")}>
    <div className="patient-workflow-heading">
      <h2>{t("medical.page.plan")}</h2>
      {editable && steps.length > 0 && <Button variant={editingPlan ? "secondary" : "primary"}
        aria-expanded={editingPlan} onClick={() => setEditingPlan(!editingPlan)}>
        {t(editingPlan ? "medical.page.finishPlanEdit" : "medical.page.editPlan")}
      </Button>}
    </div>
    {query.isPending ? <LoadingState /> : query.error ? <ReadError error={query.error} retry={() => void query.refetch()} />
      : !data ? <div className="entity-context-panel space-y-3">
        <p>{t("medical.clinical.noEncounter")}</p>
        {scope.appointment_id && <Link className="entity-text-link platforma-focus-ring"
          to={`/app/appointments/${scope.appointment_id}`} state={{ recordReturnTo: returnTo }}>{t("clients.pageOpenAppointment")}</Link>}
      </div> :
      <div className="patient-treatment-layout">
        <div>
          <p className="patient-source">{date(data.version.created_at)} · {data.version.author_name}</p>
          {steps.length > 0 && !links.error && !links.isFetching && <p className="patient-source">
            {t("medical.page.planProgress", { complete, total: steps.length })}
          </p>}
          {steps.length > 0 ? <div className="patient-visits-table"><table>
            <thead><tr><th scope="col">{t("plans.step")}</th><th scope="col">{t("medical.tooth.tooth")}</th><th scope="col">{t("records.status")}</th><th scope="col">{t("clients.pageVisits")}</th>{editable && <th scope="col">{t("appointments.actions")}</th>}</tr></thead>
            <tbody>{steps.map(step => {
              const linked = step.visit_step && linkedSteps.get(step.visit_step.id);
              return <tr key={step.id}>
                <td>{step.description}</td><td>{step.teeth?.join(", ") || "—"}</td>
                <td>{linked?.removed_at ? t("plans.removed") : linked?.appointment ? t(`status.${linked.status}`) :
                  step.visit_step && !linked ? "—" : t("plans.unscheduled")}</td>
                <td>{linked?.appointment && linked.start_at ?
                  <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${linked.appointment}`} state={{ recordReturnTo: returnTo }}>{date(linked.start_at)}</Link>
                  : step.visit_step && !linked ? step.visit_step.service_name : "—"}</td>
                {editable && <td><div className="flex flex-wrap items-center gap-2">
                  {editingPlan && <Button variant="ghost" onClick={() => setEditing(step)}
                    aria-label={`${t("common.edit")}: ${step.description}`}>{t("common.edit")}</Button>}
                  {!linked?.appointment && context.data && <ClinicalPlanBooking step={step} disabled={false}
                    access={{ context: context.data, revision: data.version.revision, unsaved: false, onReload: reload, onDenied: reload }} />}
                </div></td>}
              </tr>;
            })}</tbody>
          </table></div> : <div className="entity-context-panel space-y-3">
            <p>{t("plans.emptySteps")}</p>
            {editable && <Button onClick={() => setEditing(newPlanStep())}>{t("medical.page.createPlan")}</Button>}
          </div>}
          {editable && editingPlan && steps.length > 0 && <Button variant="secondary" className="mt-3"
            disabled={steps.length >= 100} onClick={() => setEditing(newPlanStep())}>{t("medical.page.addPlanStep")}</Button>}
          {links.error && <ReadError error={links.error} retry={() => void links.refetch()} />}
        </div>
        <section className="entity-context-panel">
          {data.version.content.plan?.trim() && <>
            <h2>{t("medical.clinical.plan")}</h2>
            <p className="whitespace-pre-wrap break-words">{data.version.content.plan}</p>
          </>}
          <h2>{t("medical.clinical.recommendations")}</h2>
          <p className="whitespace-pre-wrap break-words">{data.version.content.recommendations || t("medical.clinical.notRecorded")}</p>
          <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${data.encounter.appointment_id}`} state={{ recordReturnTo: returnTo }}>{t("clients.pageOpenAppointment")}</Link>
        </section>
      </div>}
    {editing && editable && context.data && data && <PatientPlanStepEditor initial={editing} version={data.version}
      context={context.data} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); reload(); }} />}
  </section>;
}

type PlanStep = NonNullable<ClinicalContent["plan_steps"]>[number];
function newPlanStep(): PlanStep {
  return { id: crypto.randomUUID(), description: "" };
}

function PatientPlanStepEditor({ initial, version: initialVersion, context, onClose, onSaved }: {
  initial: PlanStep; version: EncounterVersion; context: AppointmentClinicalContext;
  onClose: () => void; onSaved: () => void;
}) {
  const { t } = useI18n();
  const [step, setStep] = useState(initial);
  const [version] = useState(initialVersion);
  const [denied, setDenied] = useState(false);
  const encounterId = context.encounter!.id;
  const draftScope = { business_id: context.business_id, patient_id: context.patient.id };
  const existing = version.content.plan_steps ?? [];
  const editing = existing.some(item => item.id === initial.id);
  const control = usePatientEditorGuard();
  const planSteps = editing ? existing.map(item => item.id === step.id ? step : item) : [...existing, step];
  const content = { ...version.content, plan_steps: planSteps };
  if (content.not_applicable?.plan) {
    const flags = { ...content.not_applicable };
    delete flags.plan;
    content.not_applicable = flags;
  }
  const dirty = JSON.stringify(step) !== JSON.stringify(initial);
  const refuse = useCallback(() => setDenied(true), []);
  return <Modal open title={t(editing ? "medical.page.editPlanStep" : "medical.page.addPlanStep")} size="md"
    closeOnBackdrop={false} onClose={async () => { if (await control.canClose()) onClose(); }}>
    {denied ? <p role="status">{t("medical.denied")}</p> :
      <MedicalRoleCommand control={{ guard: control.guard, onDraft: control.setDraft, onSaved, onDenied: refuse }}
        dirty={dirty} label={t("common.save")}
        payload={dirty && step.description.trim() ? { ...draftScope, content, expected_revision: version.revision } : null}
        submit={(payload, key) => medicalClinicalApi.saveDraft(encounterId, payload, key)}>
        <Textarea label={t("plans.step")} value={step.description} maxLength={4000} required
          onChange={event => setStep({ ...step, description: event.target.value })} />
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <ClinicalPlanTeeth value={step.teeth} disabled={false} readOnly={false}
            onChange={teeth => setStep({ ...step, teeth })} />
          <ClinicalPlanVisitLink value={step.visit_step} disabled={false} readOnly={false}
            access={{ scope: { ...draftScope, appointment_id: context.appointment.id, encounter_id: encounterId }, onDenied: refuse }}
            onChange={visit_step => setStep({ ...step, visit_step })} />
        </div>
      </MedicalRoleCommand>}
  </Modal>;
}

function usePatientEditorGuard() {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const guard = useRef<RoleDraftState>({ dirty: false, pending: false });
  const [draft, setDraft] = useState(guard.current);
  useUnsavedEntryWarning(draft.dirty || draft.pending);
  return { guard, setDraft, canClose: async () => !guard.current.pending &&
    (!guard.current.dirty || (await confirmCrm(t("medical.clinical.discard")))) };
}

function useEditorNavigationLock(open: boolean, onEditor: (open: boolean) => void) {
  useEffect(() => {
    if (!open) return;
    onEditor(true);
    return () => onEditor(false);
  }, [open, onEditor]);
}

type PatientOrderRow = { order: OrderVersion; appointmentId: number; date: string };
type PatientOrderPage = { rows: PatientOrderRow[]; next?: number; encounters: EncounterSummary[] };

function PatientOrders({ scope, returnTo, onEditor, patientPage }: ClinicalViewProps & { patientPage?: boolean }) {
  const { t, language } = useI18n();
  const [selected, setSelected] = useState<PatientOrderRow>();
  const [history, setHistory] = useState(false);
  const [creating, setCreating] = useState(false);
  const [encounterId, setEncounterId] = useState<number>();
  const [editorError, setEditorError] = useState<unknown>(null);
  const refuse = useCallback((cause: unknown) => setEditorError(cause), []);
  const control = usePatientEditorGuard();
  const query = useInfiniteQuery<PatientOrderPage, Error, InfiniteData<PatientOrderPage>, QueryKey, number | undefined>({
    queryKey: ["patient-order-rows", scope], retry: false, initialPageParam: undefined as number | undefined,
    getNextPageParam: page => page.next,
    queryFn: async ({ pageParam, signal }): Promise<PatientOrderPage> => {
      const page = await medicalClinicalApi.workspace({ ...scope, before_id: pageParam, limit: 6 }, signal);
      const rows: PatientOrderRow[] = [];
      for (const encounter of page.encounters) {
        let cursor: number | undefined;
        do {
          signal.throwIfAborted();
          const orders = await medicalOrdersApi.list({ ...scope, encounter_id: encounter.id }, cursor, signal);
          rows.push(...orders.results.map(order => ({ order, appointmentId: encounter.appointment_id, date: encounter.started_at })));
          cursor = orders.next_before_id ?? undefined;
        } while (cursor !== undefined);
      }
      return { rows, encounters: page.encounters, next: page.next_before_id ?? undefined };
    },
  });
  const encounters = query.data?.pages.flatMap(page => page.encounters) ?? [];
  const orderScope: OrderScope | null = encounterId ? { ...scope, encounter_id: encounterId } : null;
  const stableScope = useMemo(() => orderScope, [scope, encounterId]);
  const historyScope = useMemo(() => selected ? { ...scope, encounter_id: selected.order.encounter_id } : null, [scope, selected]);
  const rows = query.data?.pages.flatMap(page => page.rows) ?? [];
  const { data: writableEncounters, error: accessError, refetch: retryAccess } = useQuery({
    queryKey: ["patient-orders-write-access", scope, encounters.map(encounter => [encounter.id, encounter.state])],
    enabled: encounters.some(encounter => encounter.state === "draft"),
    retry: false,
    queryFn: async ({ signal }) => {
      const writable: EncounterSummary[] = [];
      for (const encounter of encounters) {
        if (encounter.state !== "draft") continue;
        const access = await medicalOrdersApi.access({ ...scope, encounter_id: encounter.id }, signal);
        if (access.actions.create) writable.push(encounter);
      }
      return writable;
    },
  });
  const hasReadError = query.error && (!query.data || [401, 403, 404].includes(normalizeAppError(query.error).status ?? 0));
  useEditorNavigationLock(creating && !hasReadError, onEditor);
  return <section aria-label={t("medical.orders.title")}>
    {patientPage ? <>
      {accessError && !hasReadError && <div className="pv-native"><ReadError error={accessError} retry={() => void retryAccess()} /></div>}
      {query.isPending ? <LoadingState /> : hasReadError ?
        <div className="pv-native"><ReadError error={query.error} retry={() => void query.refetch()} /></div> :
        <PatientOrderList {...{ rows, encounters }} pending={query.isFetchingNextPage} more={query.hasNextPage}
          failure={query.isFetchNextPageError} load={() => void query.fetchNextPage()}
          show={row => { setSelected(row); setHistory(false); setEditorError(null); }}
          create={!accessError && writableEncounters?.length ? () => { setEncounterId(undefined); setEditorError(null); setCreating(true); } : undefined} />}
    </> : <>
    <div className="patient-workflow-heading">
      <h2>{t("medical.orders.title")}</h2>
      {!hasReadError && !accessError && !!writableEncounters?.length &&
        <Button data-focus-return-id="patient-order-create" onClick={() => { setEncounterId(undefined); setEditorError(null); setCreating(true); }}>{t("medical.orders.create")}</Button>}
    </div>
    {accessError && !hasReadError && <ReadError error={accessError} retry={() => void retryAccess()} />}
    {query.isPending ? <LoadingState /> : hasReadError ? <ReadError error={query.error} retry={() => void query.refetch()} />
      : rows.length > 0 ? <div className="patient-visits-table"><table>
        <thead><tr>{["medical.orders.title", "appointment.date", "records.specialist", "clients.pageVisits", "records.status", "common.open"].map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{rows.map(row => { const { order, appointmentId, date } = row; return <tr key={order.order_id}>
          <td>{t(`medical.orders.${order.content.kind}`)}</td>
          <td>{formatDateTime(order.created_at, undefined, true, localeByLanguage[language])}</td>
          <td>{order.author_name}</td>
          <td><Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${appointmentId}`} state={{ recordReturnTo: returnTo }}>{formatDateTime(date, undefined, true, localeByLanguage[language])}</Link></td>
          <td><span className="patient-state">{t("medical.orders.draft")}</span></td>
          <td><Button variant="ghost" aria-label={`${t("common.open")}: ${t(`medical.orders.${order.content.kind}`)}`} onClick={() => { setSelected(row); setHistory(false); setEditorError(null); }}>{t("common.open")}</Button></td>
        </tr>; })}</tbody>
      </table></div> : !query.hasNextPage ? <p className="entity-empty">{t("medical.orders.empty")}</p> : null}
    {query.hasNextPage && <Button variant="secondary" isLoading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t(query.isFetchNextPageError ? "common.retry" : "medical.clinical.older")}</Button>}
    </>}
    <Modal open={creating && !hasReadError} onClose={async () => { if (await control.canClose()) setCreating(false); }}
      title={t("medical.orders.create")} size="md" closeOnBackdrop={false} focusReturnId="patient-order-create">
      <div className="space-y-4">
        <Select label={t("clients.pageVisits")} value={encounterId ? String(encounterId) : ""}
          options={[{ value: "", label: t("medical.page.chooseVisit") }, ...(writableEncounters ?? []).map(item => ({
            value: String(item.id), label: formatDateTime(item.started_at, undefined, true, localeByLanguage[language]),
          }))]} onChange={async event => {
            const next = Number(event.target.value) || undefined;
            if (!(await control.canClose())) return;
            setEditorError(null); setEncounterId(next);
          }} />
        {query.hasNextPage && <Button variant="secondary" isLoading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}>{t("medical.clinical.older")}</Button>}
        {editorError ? <ReadError error={editorError} retry={() => setEditorError(null)} /> :
          stableScope && <OrderEditor key={stableScope.encounter_id} scope={stableScope} version={null}
            control={{ guard: control.guard, onDraft: control.setDraft, onDenied: refuse,
              onSaved: () => { setCreating(false); void query.refetch(); } }} />}
      </div>
    </Modal>
    <Modal open={!!selected && !hasReadError} onClose={() => setSelected(undefined)}
      title={selected ? t(`medical.orders.${selected.order.content.kind}`) : t("medical.orders.title")} size="md">
      {selected && !hasReadError && <div className="space-y-4">
        <p className="patient-source">{t("medical.orders.draft")} · {selected.order.author_name} · {formatDateTime(selected.order.created_at, undefined, true, localeByLanguage[language])}</p>
        <Link className="entity-text-link" to={`/app/appointments/${selected.appointmentId}`} state={{ recordReturnTo: returnTo }}>
          {formatDateTime(selected.date, undefined, true, localeByLanguage[language])}
        </Link>
        <OrderContentView version={selected.order} />
        <Button variant="secondary" onClick={() => setHistory(!history)} aria-expanded={history}>{t("medical.orders.history")}</Button>
        {history && historyScope && (editorError ? <ReadError error={editorError} retry={() => setEditorError(null)} /> :
          <OrderHistory scope={historyScope} orderId={selected.order.order_id} onDenied={refuse} />)}
      </div>}
    </Modal>
  </section>;
}
