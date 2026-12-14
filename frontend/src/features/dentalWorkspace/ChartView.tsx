import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronDown, ChevronRight, FileImage, FolderHeart, History } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { readTeeth } from "../../api/clientMedicalSummary";
import { medicalClinicalApi, type ClinicalReadScope, type EncounterSummary } from "../../api/medicalClinical";
import type { ToothObservation } from "../../api/medicalTooth";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";
import { Observation } from "../medical/ToothChart";
import { taskDateInput, taskDateISO } from "../tasks/workspaceUtils";
import { Field } from "./controls";
import { DentalChart, observedDentition, tones, toothState, type Dentition } from "./DentalChart";
import { Block, Button, Empty, Head, LinkBtn, Row, Sheet, useWidth } from "./elements";
import { usePatientPage } from "./PatientScope";
import { Allergy } from "./patientDetails";
import { numericId, useVisitLabels } from "./visitContext";

type Basis = { scope: ClinicalReadScope; onDenied: (cause: unknown) => void; onFiles?: (n: number) => void };
type ToothValues = { rows: ToothObservation[]; tooth: number; when?: string; onFiles?: (n: number) => void };

export function DataPairs({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="pairs">{rows.filter(([, value]) => !!value).map(([label, value], i) =>
    <div key={i}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function ToothSummary({ rows, tooth, when, onFiles }: ToothValues) {
  const { t } = useI18n();
  const state = toothState(rows, tooth);
  const markers = rows.filter(row => row.tooth === tooth);
  return <>
    <div className={"tooth-state color-" + tones[state]}><i />{t(`medical.tooth.status.${state}`)}</div>
    {markers.map(row => <DataPairs key={row.history_id} rows={[
      [t("medical.tooth.surface"), row.surface],
      [t("medical.tooth.status"), row.surface && row.tooth_status && t(`medical.tooth.status.${row.tooth_status}`)],
      [t("medical.clinical.diagnosis"), row.diagnosis], [t("dental.page.toothComment"), row.observation],
    ]} />)}
    {when && <DataPairs rows={[[t("dental.page.exam"), when]]} />}
    {onFiles && <Row icon={FileImage} label={t("dental.page.toothFiles")} onClick={() => onFiles(tooth)} />}
  </>;
}

export function ToothReader({ scope, tooth, onDenied, ...props }: ToothValues & Basis & { onClose: () => void }) {
  const { t } = useI18n();
  const items = props.rows.filter(row => row.tooth === tooth);
  return <Sheet kind="drawer" title={t("medical.tooth.tooth") + " " + tooth} desc={t("dental.page.readOnly")} onClose={props.onClose}>
    <ToothSummary {...props} tooth={tooth} />
    <Head title={t("dental.page.historyTooth")} />
    {items.length ? <div className="pv-native">{items.map(item =>
      <Observation key={item.history_id} scope={scope} row={item} onDenied={onDenied} />)}</div> :
      <p className="hint">{t("dental.page.noObservations")}</p>}
  </Sheet>;
}

function SourcePicker({ scope, zone, current, change, dismiss }: {
  scope: ClinicalReadScope; zone: string; current?: string;
  change: (visit?: EncounterSummary, date?: string) => void; dismiss: () => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { date, clock } = useVisitLabels(zone);
  const [input, setInput] = useState(current ? taskDateInput(current, zone) : "");
  const [invalid, setInvalid] = useState(false);
  const visits = useInfiniteQuery({
    queryKey: ["dental-snapshot-visits", user?.id, scope], initialPageParam: undefined as number | undefined, retry: false, gcTime: 0,
    queryFn: ({ pageParam, signal }) => medicalClinicalApi.workspace({ ...scope, before_id: pageParam, state: "finalized" }, signal),
    getNextPageParam: page => page.next_before_id ?? undefined,
  });
  function show() {
    try {
      const instant = taskDateISO(input, zone);
      if (instant) { change(undefined, instant); return; }
    } catch { /* Invalid or ambiguous local time. */ }
    setInvalid(true);
  }
  return <Sheet title={t("dental.page.snapshot")} onClose={dismiss}
    footer={<><Button onClick={() => change()}>{t("medical.tooth.current")}</Button>
      <Button kind="primary" disabled={!input} onClick={show}>{t("medical.tooth.show")}</Button></>}>
    <Field type="datetime-local" label={t("medical.tooth.asOf")} value={input}
      error={invalid ? t("dental.page.wrongDate") : undefined} onChange={s => { setInvalid(false); setInput(s); }} />
    {visits.error ? <div className="pv-native"><ErrorState error={visits.error} inFlow onReadRetry={() => visits.refetch()} /></div> :
      visits.data?.pages.flatMap(page => page.encounters).filter(row => row.ended_at).map(row =>
        <Row key={row.id} icon={CalendarDays} label={date(row.ended_at!, true) + ", " + clock(row.ended_at!)}
          detail={[row.primary_clinician_name, row.branch_name, "№ " + row.appointment_id].filter(Boolean).join(" / ")}
          onClick={() => change(row)} />)}
    {visits.hasNextPage && <LinkBtn onClick={() => void visits.fetchNextPage()} disabled={visits.isFetching}>{t("medical.clinical.older")}</LinkBtn>}
  </Sheet>;
}

export function NoChart() {
  const { t } = useI18n();
  const { canProfile, go, selected, openVisit, summary } = usePatientPage();
  const verified = summary.data?.overview.identity_status === "verified";
  return <Block><Empty icon={FolderHeart} title={t("dental.page.noCard")}
    desc={t(verified ? "dental.page.openAtVisit" : "dental.page.verifyFirst")}>
    {!verified && canProfile ? <Button onClick={() => go("administration")}>{t("dental.page.profile")}</Button>
      : selected.visit && <Button onClick={() => openVisit(selected.visit!)}>{t("dental.page.prepare")}</Button>}
  </Empty></Block>;
}

// A link from the overview pins both the originating appointment and its version.
// The browsing appointment is kept in "v" and is never inferred from this snapshot.
export function ChartView({ scope, onFiles, onDenied }: Basis) {
  const { t } = useI18n();
  const { zone, selected, summary, userId, go } = usePatientPage();
  const { date, clock } = useVisitLabels(zone);
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const explicit = params.has("snapshot") || params.has("version");
  const appointment = numericId(params.get("snapshot"));
  const version = numericId(params.get("version"));
  const instant = numericId(params.get("asOf"));
  const asOf = instant && instant <= 8640000000000000 ? new Date(instant).toISOString() : undefined;
  const invalid = (explicit && !appointment) || (params.has("version") && !version) || (params.has("asOf") && (!asOf || explicit));
  const [picker, setPicker] = useState(false);
  const [detail, setDetail] = useState(false);
  const width = useWidth();
  useEffect(() => { setDetail(false); setPicker(false); }, [scope.patient_id]);
  const base = summary.error ? undefined : summary.data;
  const last = base?.overview.latest_encounter;
  const source = useQuery({
    queryKey: ["patient-tooth-origin", scope, userId, appointment, version], retry: false, gcTime: 0,
    enabled: !!appointment && !invalid && (last?.appointment_id !== appointment || (!!version && last?.version_id !== version)),
    queryFn: async ({ signal }) => {
      const data = await medicalClinicalApi.workspace({ ...scope, state: "finalized", history_appointment_id: appointment }, signal);
      return data.encounters.find(item => item.appointment_id === appointment && (!version || item.version_id === version)) ?? null;
    },
  });
  const origin = asOf ? undefined : !explicit || (last?.appointment_id === appointment && (!version || last?.version_id === version)) ? last : source.data;
  const at = asOf ?? origin?.ended_at ?? undefined;
  const reuse = !!at && at === base?.asOf;
  const chart = useQuery({
    queryKey: ["patient-tooth-at", userId, scope, at], enabled: !!at && !reuse && !invalid,
    gcTime: 0, retry: false, queryFn: ({ signal }) => readTeeth(scope, signal, at),
  });
  const rows = (reuse ? base?.teeth : chart.data?.teeth) ?? [];
  const preferred = params.get("dentition");
  const mode = preferred === "mixed" || preferred === "primary" || preferred === "permanent" ? preferred : observedDentition(rows);
  const choice = numericId(params.get("tooth"));
  const tooth = choice && ((mode !== "primary" && /^[1-4][1-8]$/.test(String(choice))) ||
    (mode !== "permanent" && /^[5-8][1-5]$/.test(String(choice)))) ? choice : mode === "primary" ? 55 : 16;
  const toothValues = { rows, tooth, when: origin ? date(origin.started_at, true) + ", " + clock(origin.started_at) : undefined, onFiles };
  const change = (patch: Record<string, number | string | undefined>, replace = false) => {
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) params.set(key, String(value));
      else params.delete(key);
    }
    navigate({ search: params.toString() }, { state: location.state, replace, preventScrollReset: replace });
  };
  const problem = source.error ? source : chart.error ? chart : undefined;
  const unavailable = invalid || (explicit && !origin && !source.isLoading);
  const openSource = () => origin && go("medical", { clinical: "history", visit: origin.appointment_id, exam: origin.version_id });
  const content = base?.version?.content;
  return <div className="split">
    <Block>
      <Head title={t("dental.page.teeth")}>
        <Button icon={CalendarDays} onClick={() => setPicker(true)}>
          {at ? date(at, true) + ", " + clock(at) : t("dental.page.snapshot")}<ChevronDown size={15} aria-hidden />
        </Button>
      </Head>
      {problem ? <div className="pv-native"><ErrorState error={problem.error} inFlow onReadRetry={() => problem.refetch()} /></div> :
        unavailable ? <Empty title={t("dental.page.missingVersion")} /> :
          source.isLoading || chart.isLoading ? <LoadingState /> : at ? <>
            <DentalChart mode={mode} rows={rows} selected={tooth} onSelect={n => { change({ tooth: n }, true); if (width < 920) setDetail(true); }} />
            {origin && <Row icon={History} label={t("dental.page.examId", { id: origin.appointment_id })}
              detail={[origin.primary_clinician_name, origin.branch_name, t("medical.clinical.revision") + " " + origin.revision].filter(Boolean).join(" / ")}
              onClick={openSource} />}
            <div className="flex wrap">
              <Field hide label={t("dental.page.toothType")} value={mode}
                options={(["permanent", "primary", "mixed"] as Dentition[]).map(value => [value, t(`medical.tooth.${value}`)])}
                onChange={value => change({ dentition: value }, true)} />
            </div>
          </> : <Empty title={t("dental.page.noExams")} desc={t("dental.page.noExamsHint")} />}
    </Block>
    <div className="stack">
      {!problem && !unavailable && !chart.isLoading && at && <Block>
        <Head title={t("medical.tooth.tooth") + " " + tooth} />
        <ToothSummary {...toothValues} />
        <LinkBtn onClick={() => setDetail(true)}>{t("dental.page.historyTooth")} <ChevronRight size={15} aria-hidden /></LinkBtn>
        {detail && <ToothReader {...toothValues} scope={scope} onDenied={onDenied} onClose={() => setDetail(false)} />}
      </Block>}
      <Allergy zone={zone} visit={selected.visit} text={content?.not_applicable?.allergies === undefined ? content?.allergies : undefined} />
    </div>
    {picker && <SourcePicker current={at} scope={scope} zone={zone} change={(row, time) => {
      setPicker(false);
      change({ snapshot: row?.appointment_id, version: row?.version_id, asOf: time ? Date.parse(time) : undefined });
    }} dismiss={() => setPicker(false)} />}
  </div>;
}
