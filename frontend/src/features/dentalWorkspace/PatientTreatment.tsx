import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CalendarClock, ChevronRight, Clipboard, Pencil } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { medicalClinicalApi, type ClinicalContent, type ClinicalReadScope, type EncounterSummary, type EncounterVersion } from "../../api/medicalClinical";
import type { OrderVersion } from "../../api/medicalOrders";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { canViewVisitPlans } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { ClinicalPlanBooking } from "../medical/ClinicalPlanBooking";
import { Field } from "./controls";
import { Banner, Badge, Block, Button, Empty, Head, Icon, LinkBtn, Row } from "./elements";
import { usePlanLinks } from "./usePlanLinks";
import { usePatientPage } from "./PatientScope";
import { numericId, useVisitLabels } from "./visitContext";

type Step = NonNullable<ClinicalContent["plan_steps"]>[number];

function useOpenMedicalVisit() {
  const { tabs } = usePatientPage();
  const location = useLocation();
  const navigate = useNavigate();
  return tabs.some(tab => tab.value === "visits") ? (id: number) =>
    navigate("/app/appointments/" + id + "?via=medical", { state: { ...location.state, recordReturnTo: location.pathname + location.search } }) : undefined;
}

export function TreatmentPlan({ scope, editor, onEditor }: {
  scope: ClinicalReadScope;
  onEditor: (open: boolean) => void;
  editor: (step: Step, version: EncounterVersion, context: NonNullable<Awaited<ReturnType<typeof medicalClinicalApi.appointmentContext>>>,
    close: () => void, save: () => void) => ReactNode;
}) {
  const { user } = useAuth();
  const { summary, go, zone, userId, selected } = usePatientPage();
  const open = useOpenMedicalVisit();
  const { date } = useVisitLabels(zone);
  const { t } = useI18n();
  const params = new URLSearchParams(useLocation().search);
  const explicit = params.has("planSource");
  const request = numericId(params.get("planSource"));
  const [step, setStep] = useState<Step>();
  const [editing, setEditing] = useState(false);
  const list = useInfiniteQuery({
    queryKey: ["patient-plan-sources", userId, scope], gcTime: 0, retry: false,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => medicalClinicalApi.workspace({ ...scope, before_id: pageParam }, signal),
    getNextPageParam: data => data.next_before_id ?? undefined,
  });
  const sources = list.error ? [] : list.data?.pages.flatMap(page => page.encounters) ?? [];
  const draft = sources.find(item => item.appointment_id === selected.visit?.id && item.state === "draft");
  const lookup = useQuery({
    queryKey: ["patient-plan-source", userId, scope, request], enabled: !!request && !!list.data && !list.error &&
      !sources.some(item => item.appointment_id === request), retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const data = await medicalClinicalApi.workspace({ ...scope, history_appointment_id: request }, signal);
      return data.encounters.find(item => item.appointment_id === request) ?? null;
    },
  });
  if (!lookup.error && lookup.data && !sources.some(item => item.id === lookup.data?.id)) sources.push(lookup.data);
  const origin = explicit ? sources.find(item => item.appointment_id === request) :
    sources.find(item => item.state === "finalized") ?? draft;
  const saved = summary.data?.version;
  const versionQuery = useQuery({
    queryKey: ["patient-plan-contents", userId, scope, origin?.id, origin?.version_id], gcTime: 0, retry: false,
    enabled: !!origin && saved?.version_id !== origin.version_id,
    queryFn: ({ signal }) => medicalClinicalApi.version(origin!.version_id, scope, signal),
  });
  const value = origin?.version_id === saved?.version_id ? saved : versionQuery.error ? undefined : versionQuery.data;
  const version = origin && value?.version_id === origin.version_id && value.encounter_id === origin.id ? value : undefined;
  const contextQuery = useQuery({
    queryKey: ["patient-plan-editor", userId, scope, origin?.appointment_id, version?.version_id],
    enabled: Boolean(scope.appointment_id && version && origin?.state === "draft" && origin.appointment_id === selected.visit?.id),
    gcTime: 0, retry: false,
    queryFn: ({ signal }) => medicalClinicalApi.appointmentContext({ business_id: scope.business_id, appointment_id: origin!.appointment_id }, signal),
  });
  const candidate = contextQuery.data;
  const editable = !contextQuery.error && candidate?.actions.save_draft && candidate.patient.id === scope.patient_id &&
    candidate.business_id === scope.business_id && candidate.appointment.id === selected.visit?.id && candidate.appointment.id === origin?.appointment_id &&
    candidate.encounter?.id === origin.id && candidate.encounter?.revision === version?.revision ? candidate : undefined;
  const dialogOpen = !!step && !!editable;
  useEffect(() => {
    if (dialogOpen) { onEditor(true); return () => onEditor(false); }
  }, [dialogOpen, onEditor]);
  const steps = version?.content.plan_steps ?? [];
  const displayPlans = !!open && canViewVisitPlans(user, scope.business_id);
  const { plans, rows, links, describe } = usePlanLinks(displayPlans ? scope : undefined, zone, selected.visit);
  const refresh = () => {
    setStep(undefined);
    void list.refetch();
    void summary.refetch();
    if (plans.data) void plans.refetch();
    if (lookup.data) void lookup.refetch();
  };
  const choose = (id: number) => {
    setEditing(false);
    setStep(undefined);
    go("medical", { clinical: "plan", planSource: id });
  };
  const failing = list.error ? list : lookup.error ? lookup : versionQuery.error ? versionQuery : null;
  return <div className={displayPlans ? "split" : undefined}>
    <Block>
      <Head title={t("medical.page.plan")}>
        {origin && sources.length > 1 && <Field label={t("dental.page.planSource")} hide value={String(origin.appointment_id)}
          onChange={id => choose(Number(id))} options={sources.map(item => [item.appointment_id,
            date(item.started_at, true) + " / № " + item.appointment_id + (item.state === "draft" ? " · " + t("dental.page.draft") : "")])} />}
        {list.hasNextPage && <LinkBtn disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>{t("medical.clinical.older")}</LinkBtn>}
      </Head>
      {draft && <Banner title={t("dental.page.activeExam")} desc={t("dental.page.draftAside", { id: draft.appointment_id })}>
        {open && <LinkBtn onClick={() => open(draft.appointment_id)}>{t("dental.page.intoExam")}</LinkBtn>}
      </Banner>}
      {failing ? <div className="pv-native"><ErrorState error={failing.error} inFlow onReadRetry={() => failing.refetch()} /></div> :
        list.isLoading || lookup.isLoading || versionQuery.isLoading ? <LoadingState /> :
        !origin || !version ? <Empty title={t(explicit ? "dental.page.missingVersion" : "dental.page.noPlan")} desc={t("dental.page.nextPlan")} /> : <>
          <p className="hint">{t("dental.page.sourceExam", { id: origin.appointment_id, date: date(origin.started_at, true) })}
            {version.author_name && ", " + version.author_name}</p>
          {version.content.plan && <p className="pad-y preserve">{version.content.plan}</p>}
          {!steps.length && !version.content.plan && <Empty title={t("dental.page.noPlan")} desc={t("dental.page.nextPlan")} />}
          {steps.map((item, index) => {
            const { target, linked, detail } = describe(item, true);
            return <div className="line-item" key={item.id}><b className="number">{index + 1}</b>
              <div className="grow"><strong>{item.description}</strong><small>{detail}</small></div>
              {open && target && <LinkBtn onClick={() => open(target)}>{t("dental.page.intoVisit")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
              {editable && editing && <Icon icon={Pencil} label={t("common.edit") + " " + (index + 1)} onClick={() => setStep(item)} />}
              {editable && !linked?.appointment && <div className="pv-native">
                <ClinicalPlanBooking step={item} disabled={false}
                  access={{ context: editable, revision: version.revision, unsaved: false, onReload: refresh, onDenied: refresh }} />
              </div>}
            </div>;
          })}
          {steps.length > 0 && !plans.error && steps.some(item => item.visit_step) && <small>
            {t("medical.page.planProgress", { complete: steps.filter(s => s.visit_step && links.get(s.visit_step.id)?.status === "completed").length, total: steps.length })}
          </small>}
          {editable && <div className="flex wrap">
            {!!steps.length && <Button aria-expanded={editing} onClick={() => setEditing(!editing)}>{t(editing ? "medical.page.finishPlanEdit" : "medical.page.editPlan")}</Button>}
            {(editing || !steps.length) && <Button onClick={() => setStep({ id: crypto.randomUUID(), description: "" })} disabled={steps.length >= 100}>
              {t(steps.length ? "medical.page.addPlanStep" : "medical.page.createPlan")}</Button>}
          </div>}
          {version.content.recommendations && <div className="pad-y">
            <strong>{t("medical.clinical.recommendations")}</strong><p className="preserve">{version.content.recommendations}</p>
          </div>}
          {open && <LinkBtn onClick={() => open(origin.appointment_id)}>{t("dental.page.intoExam")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
          {step && editable && <div className="pv-native">{editor(step, version, editable, () => setStep(undefined), refresh)}</div>}
        </>}
      {contextQuery.error && <div className="pv-native"><ErrorState error={contextQuery.error} inFlow onReadRetry={() => contextQuery.refetch()} /></div>}
      {plans.error && <div className="pv-native"><ErrorState error={plans.error} inFlow onReadRetry={() => plans.refetch()} /></div>}
    </Block>
    {displayPlans && <Block>
      <Head title={t("dental.page.plans")} />
      {plans.isLoading ? <LoadingState /> : !rows.length && !plans.error ? <p className="hint">{t("dental.page.noActivePlans")}</p> :
        rows.map(plan => {
          const available = plan.steps.filter(s => !s.removed_at);
          return <Row key={plan.id} icon={CalendarClock} label={available[0]?.service_name || t("plans.title") + " № " + plan.id}
            detail={t("medical.page.planProgress", { complete: available.filter(s => s.status === "completed").length, total: available.length })}
            onClick={() => go("visits", { visitScope: "plans", plan: plan.id })} />;
        })}
      {plans.hasNextPage && <LinkBtn disabled={plans.isFetching} onClick={() => void plans.fetchNextPage()}>{t("dental.page.showNext")}</LinkBtn>}
      <LinkBtn onClick={() => go("visits", { visitScope: "plans" })}>{t("dental.page.morePlans")} <ChevronRight size={15} aria-hidden /></LinkBtn>
    </Block>}
  </div>;
}

type OrderRow = { order: OrderVersion; appointmentId: number; date: string };

export function PatientOrderList({ rows, encounters, create, show, pending, more, failure, load }: {
  rows: OrderRow[]; encounters: EncounterSummary[]; create?: () => void; show: (item: OrderRow) => void;
  pending: boolean; more: boolean; failure: boolean; load: () => void;
}) {
  const { zone, selected } = usePatientPage();
  const { date } = useVisitLabels(zone);
  const open = useOpenMedicalVisit();
  const { t } = useI18n();
  const current = encounters.find(item => item.state === "draft" && item.appointment_id === selected.visit?.id);
  const sections = [rows.filter(item => item.order.encounter_id === current?.id), rows.filter(item => item.order.encounter_id !== current?.id)];
  return <Block>
    <Head title={t("medical.orders.title")}>
      {current && open && <LinkBtn onClick={() => open(current.appointment_id)}>{t("dental.page.nowExam")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
      {create && <Button data-focus-return-id="patient-order-create" onClick={create}>{t("medical.orders.create")}</Button>}
    </Head>
    {sections.map((group, i) => group.length > 0 && <section key={i}>
      {sections.every(array => array.length) && <h3>{t(i === 0 ? "dental.page.nowExam" : "dental.page.pastOrders")}</h3>}
      {group.map(item => {
        const { order, appointmentId } = item;
        const kind = t(`medical.orders.${order.content.kind}`);
        const title = order.content.medication?.name || order.content.text || kind;
        return <Row key={order.order_id} icon={Clipboard} label={title} onClick={() => show(item)}
          detail={[kind !== title && kind, "№ " + appointmentId, date(order.created_at, true), order.author_name].filter(Boolean).join(" / ")}>
          <Badge kind="warn">{t(`medical.orders.${order.state}`)}</Badge>
        </Row>;
      })}
    </section>)}
    {!rows.length && !more && <Empty title={t("dental.page.noOrders")} desc={t("medical.orders.empty")} />}
    {more && <Button disabled={pending} onClick={load}>{t(failure ? "common.retry" : "medical.clinical.older")}</Button>}
  </Block>;
}
