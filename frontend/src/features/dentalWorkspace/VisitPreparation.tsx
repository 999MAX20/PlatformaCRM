import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ChevronRight, CircleCheck, Clock3, ContactRound, FilePlus2, Stethoscope, ShieldAlert, UsersRound } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { createPortal } from "react-dom";
import { medicalClinicalApi, type AppointmentClinicalContext, type AppointmentPreparation } from "../../api/medicalClinical";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";
import { ClinicalPageSlots } from "../medical/clinicalPageSlots";
import { Allergy } from "./patientDetails";
import { Banner, Block, Button, Head, LinkBtn, Row, Sheet } from "./elements";
import { usePlanLinks } from "./usePlanLinks";
import { useVisitLabels } from "./visitContext";
import { VisitScope } from "./VisitScope";
import { useVisitProfile } from "./useVisitProfile";

type Props = {
  readiness?: AppointmentPreparation; context?: AppointmentClinicalContext;
  create?: () => void; cancel?: () => void; reload?: () => void; pending?: boolean;
  error?: ReactNode; input?: ReactNode; invalid?: boolean; administration?: ReactNode;
};

export function StartVisit({ create, pending, disabled }: { create: () => void; pending?: boolean; disabled?: boolean }) {
  const { t } = useI18n();
  return <Button kind="primary" data-testid="visit-start" icon={Stethoscope} onClick={create} disabled={pending || disabled}>
    {pending ? t("common.loadingData") : t("medical.clinical.start")}</Button>;
}

export function VisitPreparation({ readiness, context, create, reload, cancel, pending, error, input, invalid, administration }: Props) {
  const page = useContext(VisitScope)!;
  const slots = useContext(ClinicalPageSlots);
  const [opening, setOpening] = useState(false);
  const { user } = useAuth();
  const { t } = useI18n();
  const d = (key: string) => t(`dental.page.${key}`);
  const { visit, zone, profile, select } = page;
  const { date, today, day } = useVisitLabels(zone);
  const identity = context ? context.patient.identity_status === "verified" : readiness?.state === "identity_ready";
  const present = !!context || readiness?.state !== "profile_required";
  const { person, representative, error: detailsError } = useVisitProfile(present, context);
  const basics = present && (person?.complete ?? identity);
  const birth = person?.birth;
  const young = birth && Number(today.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(today.slice(5) < birth.slice(5)) < 18;
  const chart = context?.active_record;
  const reserve = context?.reserved_number;
  const canOpen = !!context?.actions.create_record && !!create && !chart;
  const canStart = !!chart && !!context?.actions.open_encounter && !!create;
  const ready = canStart;
  const review = profile && page.canProfile && (readiness?.can_prepare ?? true) ? () => profile("administration") : undefined;
  const action = !identity && review ? <Button kind="primary" icon={ContactRound} onClick={review}>{d("reviewProfile")}</Button>
    : canOpen ? <Button kind="primary" icon={FilePlus2} onClick={() => setOpening(true)}>{d("openCard")}</Button>
    : canStart ? <StartVisit create={create} pending={pending} /> : null;
  const previous = useQuery({
    queryKey: ["medical", "previous-exam", user?.id, visit.business, visit.id, context?.patient.id, chart?.id],
    enabled: !!chart && !!context && identity, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const scope = { business_id: visit.business, patient_id: context!.patient.id, appointment_id: visit.id };
      const overview = await medicalClinicalApi.overview(scope, signal);
      const source = overview.latest_encounter;
      if (overview.patient_id !== scope.patient_id || !source || !source.ended_at || source.state !== "finalized" ||
        source.appointment_id === visit.id || source.record_id !== chart?.id) return null;
      const version = await medicalClinicalApi.version(source.version_id, scope, signal);
      return version.encounter_id === source.id && version.version_id === source.version_id ? { source, content: version.content } : null;
    },
  });
  const last = chart && !previous.error ? previous.data : null;
  const source = last?.source;
  const clinical = last?.content;
  const navigate = useNavigate();
  const steps = clinical?.plan_steps?.slice(0, 2);
  const { describe, plans } = usePlanLinks(context && steps?.some(step => !!step.visit_step)
    ? { business_id: visit.business, patient_id: context.patient.id, appointment_id: visit.id } : undefined, zone, visit);
  const heading = ready ? day(visit.start_at) > today ? t("dental.page.plannedAt", { date: date(visit.start_at, true) }) : d("ready")
    : !present ? d("checkProfile") : !identity ? d("verifyNeeded") : canOpen ? d("openNeeded") : d("waitDoctor");
  const waiting = !identity ? review ? d("openProfile") : t(present ? "medical.preparation.waitForIdentity" : "medical.preparation.waitForProfile")
    : !chart && !canOpen && context ? d("cardHint") : undefined;
  return <>
    {slots?.completion && action && createPortal(action, slots.completion)}
    {slots?.context && administration && createPortal(<details className="appointment-administration">
      <summary className="platforma-focus-ring">{t("medical.pageAdministration")}</summary>{administration}</details>, slots.context)}
    {page.canChart && present && <Allergy compact visit={visit} zone={zone} text={!clinical?.not_applicable?.allergies ? clinical?.allergies : undefined} />}
    <Block className="prep" data-testid={context ? "clinical-preparation" : "appointment-patient-preparation"}>
      <Head title={d("preparation")}>
        {reload && !canStart && <LinkBtn onClick={reload} disabled={pending}>{t("common.refresh")}</LinkBtn>}
      </Head>
      <Banner title={heading} desc={waiting} kind={ready ? "ok" : "warn"} icon={ready ? CheckCircle2 : ShieldAlert} role="status" />
      <Row label={d("personal")} icon={basics ? CircleCheck : Clock3} className={basics ? "positive" : "attention"}
        detail={d(basics ? person ? "profileReady" : "profileRecorded" : "checkProfile")} onClick={review} />
      <Row label={d("identityCheck")} icon={identity ? CircleCheck : Clock3} className={identity ? "positive" : "attention"}
        detail={d(identity ? "verifiedShort" : "verifyWaiting")} onClick={review} />
      {(context || present && !identity && page.canChart) && <Row label={d("medical")} icon={chart ? CircleCheck : Clock3} className={chart ? "positive" : "attention"}
        detail={chart?.number || (reserve ? t("dental.page.cardReserved", { number: reserve }) : d(identity ? "noCard" : "cardAfterVerification"))}
        onClick={chart && page.canChart ? () => profile?.("medical") : canOpen ? () => setOpening(true) : undefined} />}
      {(representative || young && representative === null) && <Row icon={UsersRound} label={d("representatives")}
        detail={representative ? t("dental.page.repStatus", { name: representative.full_name, status: t(`medical.repStatus.${representative.status}`) }) : d("repReview")}
        onClick={page.canProfile && profile ? () => profile("administration", { section: "reps" }) : undefined} />}
      {detailsError && <div className="pv-native"><ErrorState error={detailsError.error} inFlow onReadRetry={() => detailsError.refetch()} /></div>}
      {!opening && error && <div className="pv-native">{error}</div>}
    </Block>
    {previous.error && <div className="pv-native"><ErrorState error={previous.error} inFlow onReadRetry={() => previous.refetch()} /></div>}
    {source && clinical && <Block className="before">
      <Head title={d("previous")}><LinkBtn onClick={() => select("history")}>{d("history")} <ChevronRight size={16} aria-hidden /></LinkBtn></Head>
      <p className="hint">{[date(source.started_at, true), source.primary_clinician_name, source.branch_name].filter(Boolean).join(" / ")}</p>
      {clinical.diagnosis && <h3>{clinical.diagnosis}</h3>}
      {steps?.length ? steps.map((step, index) => {
        const { target, detail } = describe(step);
        return <div className="line-item" key={step.id}><b className="number">{index + 1}</b>
          <div className="grow"><strong>{step.description}</strong><small>{detail}</small></div>
          {target && <LinkBtn onClick={() => target === visit.id ? document.getElementById("main-title")?.focus()
            : navigate("/app/appointments/" + target)}>{d("intoVisit")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
        </div>;
      }) : clinical.plan && <p>{clinical.plan}</p>}
      {plans.error && <div className="pv-native"><ErrorState error={plans.error} inFlow onReadRetry={() => plans.refetch()} /></div>}
      {plans.hasNextPage && steps?.some(step => step.visit_step && !describe(step).linked) &&
        <LinkBtn disabled={plans.isFetching} onClick={() => void plans.fetchNextPage()}>{d("showNext")}</LinkBtn>}
    </Block>}
    {page.showDocuments && <Block>
      <Head title={d("documentsVisit")}><LinkBtn onClick={() => select("documents")}>{d("allDocuments")} <ChevronRight size={16} aria-hidden /></LinkBtn></Head>
      <small>{d("documentHint")}</small>
    </Block>}
    {opening && canOpen && <Sheet title={d("openCard")} pending={pending} onClose={() => { cancel?.(); setOpening(false); }}
      footer={<Button kind="primary" disabled={pending || invalid} onClick={create}>{d("openCard")}</Button>}>
      <div className="pv-native">{input}{error}</div>
    </Sheet>}
  </>;
}
