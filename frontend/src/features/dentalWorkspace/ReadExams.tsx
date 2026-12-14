import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, BookOpen, FileText, History, ListFilter } from "lucide-react";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { readTeeth } from "../../api/clientMedicalSummary";
import { clinicalFields, medicalClinicalApi, type ClinicalField, type ClinicalReadScope, type EncounterSummary,
  type EncounterVersion } from "../../api/medicalClinical";
import type { ToothObservation } from "../../api/medicalTooth";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";
import { VersionSupplement } from "../medical/ClinicalHistory";
import { ClinicalHistoryFilters } from "../medical/ClinicalHistoryFilters";
import { useHistoryNavigation, type HistoryMemory } from "../medical/clinicalHistoryNavigation";
import { EncounterDocumentsEntry } from "../medical/documents/DocumentWorkspace";
import { Form057InstallationSummary } from "../medical/documents/Form057OrthodonticInstallation";
import { Form057ProstheticPlacementSummary } from "../medical/documents/Form057ProstheticFields";
import { Form057SurgerySummary } from "../medical/documents/Form057SurgeryFields";
import { EncounterOrdersEntry } from "../medical/orders/OrderWorkspace";
import { DataPairs, ToothReader } from "./ChartView";
import { Field } from "./controls";
import { DentalChart } from "./DentalChart";
import { Block, Button, Empty, Head, LinkBtn, Row, Sheet, useWidth } from "./elements";
import { VisitScope } from "./VisitScope";
import { Allergy } from "./patientDetails";
import { numericId, useVisitLabels } from "./visitContext";

type ReadBasis = {
  scope: ClinicalReadScope; zone: string; onDenied: (error: unknown) => void;
  onFiles?: (n: number) => void;
};

const firstFields: ClinicalField[] = ["complaints", "anamnesis", "allergies", "contraindications", "examination", "diagnosis"];
const lastFields: ClinicalField[] = ["plan", "recommendations", "epicrisis", "concomitant_conditions", "bite", "oral_tissues", "investigation_results"];

function changes(before: ToothObservation[], now: ToothObservation[]) {
  const numbers = new Set(before.concat(now).map(row => row.tooth));
  const describe = (rows: ToothObservation[], n: number) => rows.filter(r => r.tooth === n)
    .map(r => JSON.stringify([r.tooth_status, r.surface, r.observation, r.diagnosis])).sort().join("|");
  return [...numbers].filter(n => describe(before, n) !== describe(now, n)).sort((a, b) => a - b);
}

export function ReadExam({ scope, zone, onDenied, onFiles, version, at, previous, current = true }: ReadBasis & {
  version: EncounterVersion; at?: string | null; previous?: EncounterSummary; current?: boolean;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { date } = useVisitLabels(zone);
  const [tooth, setTooth] = useState<number>();
  const chart = useQuery({
    queryKey: ["version-teeth", user?.id, scope, at, version.version_id, current], enabled: !!at,
    gcTime: 0, retry: false, queryFn: ({ signal }) => readTeeth(scope, signal, at ?? undefined, current),
  });
  const prior = useQuery({
    queryKey: ["version-teeth-prior", user?.id, scope, previous?.ended_at], enabled: !!previous?.ended_at && !!chart.data && !chart.error,
    gcTime: 0, retry: false, queryFn: ({ signal }) => readTeeth(scope, signal, previous?.ended_at ?? undefined),
  });
  const rows = chart.error ? undefined : chart.data?.teeth;
  const changed = rows && prior.data && !prior.error ? changes(prior.data.teeth, rows) : null;
  const content = version.content;
  const fields = (keys: ClinicalField[]) => <DataPairs rows={keys.map(key => [t(key === "diagnosis" ? "dental.page.examDiagnosis"
      : key === "examination" ? "dental.page.objective" : "medical.clinical." + key),
    content.not_applicable?.[key] !== undefined ? t("medical.clinical.notApplicable") + " · " + content.not_applicable[key] : content[key]])} />;
  return <div className="read-exam" data-testid="clinical-version">
    {fields(firstFields)}
    <h3>{t("dental.page.teeth")}</h3>
    {changed && <p className="hint">{changed.length ? t("medical.history.changes", { date: date(previous!.started_at, true) }) +
      " · " + t("dental.page.changes") + " " + changed.join(", ") : t("medical.history.unchanged")}</p>}
    {chart.error ? <div className="pv-native"><ErrorState error={chart.error} onReadRetry={() => chart.refetch()} /></div> :
      !at ? <p className="hint">{t("medical.history.unavailable")}</p> : !rows ? <LoadingState /> : <>
        <DentalChart rows={rows} overview onSelect={setTooth} />
        {tooth && <ToothReader scope={scope} rows={rows} tooth={tooth} when={date(at, true)} onDenied={onDenied}
          onFiles={onFiles} onClose={() => setTooth(undefined)} />}
      </>}
    {prior.error && <div className="pv-native"><ErrorState error={prior.error} onReadRetry={() => prior.refetch()} /></div>}
    <h3>{t("medical.page.treatment")}</h3>
    {content.procedure_items?.map(item => <div key={item.id}>
      <Row label={item.service_name} detail={[item.teeth.length ? t("medical.plan.teeth") + " " + item.teeth.join(", ") : "",
        item.duration_minutes && t("medical.page.minutes", { count: item.duration_minutes }),
        item.filling_indication && t(`medical.page.filling.${item.filling_indication}`),
        item.surface_observations?.map(row => row.tooth + " · " + row.surface).join(", "), item.description].filter(Boolean).join(" / ")} />
      <div className="pv-native"><Form057SurgerySummary value={item.surgery} />
        <Form057InstallationSummary value={item.orthodontic_installation} />
        <Form057ProstheticPlacementSummary value={item.prosthetic_placement} /></div>
    </div>)}
    {content.not_applicable?.procedures ? fields(["procedures"]) : content.procedures ? <p className="preserve">{content.procedures}</p> :
      !content.procedure_items?.length && <p className="hint">{t("medical.clinical.notRecorded")}</p>}
    {content.plan_steps?.map((step, i) => <div className="line-item" key={step.id}>
      <b className="number">{i + 1}</b><div className="grow"><strong>{step.description}</strong>
        <small>{[step.teeth?.join(", "), step.visit_step?.service_name, step.visit_step && "№ " + step.visit_step.position].filter(Boolean).join(" / ")}</small>
      </div></div>)}
    {fields(lastFields)}
    {version.reason && <DataPairs rows={[[t("medical.reason"), version.reason]]} />}
    <div className="pv-native"><VersionSupplement data={version} plan={false} /></div>
  </div>;
}

function Comparison({ scope, current, other }: {
  scope: ClinicalReadScope; current: EncounterVersion; other: number;
}) {
  const { user } = useAuth();
  const { t } = useI18n();
  const query = useQuery({
    queryKey: ["version-compare", user?.id, scope, current.encounter_id, other], gcTime: 0, retry: false,
    queryFn: ({ signal }) => medicalClinicalApi.version(other, scope, signal),
  });
  if (query.error) return <div className="pv-native"><ErrorState error={query.error} onReadRetry={() => query.refetch()} /></div>;
  if (!query.data) return <LoadingState />;
  if (query.data.encounter_id !== current.encounter_id || query.data.version_id !== other) return <p>{t("dental.page.missingVersion")}</p>;
  const [before, after] = current.revision > query.data.revision ? [query.data, current] : [current, query.data];
  const value = (v: EncounterVersion, key: ClinicalField) => v.content.not_applicable?.[key] !== undefined ?
    t("medical.clinical.notApplicable") + " · " + v.content.not_applicable[key] : v.content[key] || "—";
  const fields = clinicalFields.filter(key => value(before, key) !== value(after, key));
  return <div className="read-exam">
    {fields.map(key => <div key={key}><h3>{t(`medical.clinical.${key}`)}</h3>
      <DataPairs rows={[[t("dental.page.was"), value(before, key)], [t("dental.page.now"), value(after, key)]]} /></div>)}
    {[before, after].map(v => <div key={v.version_id}>
      <h3>{t(v === before ? "dental.page.was" : "dental.page.now")} · {t("medical.clinical.revision")} {v.revision}</h3>
      {v.content.procedure_items?.map(item => <Row key={item.id} label={item.service_name}
        detail={[item.teeth.join(", "), item.duration_minutes && t("medical.page.minutes", { count: item.duration_minutes }), item.description].filter(Boolean).join(" / ")} />)}
      <div className="pv-native"><VersionSupplement data={v} /></div>
      {v.reason && <p>{v.reason}</p>}
    </div>)}
  </div>;
}

type RevisionProps = ReadBasis & {
  encounter: EncounterSummary; version?: number; previous?: EncounterSummary; finished?: boolean;
  choose: (version: number) => void; open?: (visit: number, version: number) => void; actions?: (version: number) => ReactNode;
};

function Revision({ encounter, version = encounter.version_id, previous, finished, choose, open, actions, ...basis }: RevisionProps) {
  const { t } = useI18n();
  const { date, clock } = useVisitLabels(basis.zone);
  const { scope } = basis;
  const { user } = useAuth();
  const page = useContext(VisitScope);
  const [compare, setCompare] = useState<number>();
  const allowedId = Number.isSafeInteger(version) && version > 0;
  const revisions = useInfiniteQuery({
    queryKey: ["read-encounter-history", user?.id, scope, encounter.id, encounter.version_id],
    initialPageParam: undefined as number | undefined, gcTime: 0, retry: false,
    queryFn: ({ pageParam, signal }) => medicalClinicalApi.history(encounter.id, { ...scope, before_revision: pageParam }, signal),
    getNextPageParam: page => page.next_before_revision ?? undefined,
  });
  const value = useQuery({
    queryKey: ["read-encounter", user?.id, scope, encounter.id, version], enabled: allowedId, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const result = await medicalClinicalApi.version(version, scope, signal);
      return result.encounter_id === encounter.id && result.version_id === version && result.revision <= encounter.revision ? result : null;
    },
  });
  const data = !revisions.error && !value.error ? value.data : null;
  const items = revisions.error ? [] : revisions.data?.pages.flatMap(page => page.versions).filter(row => row.revision <= encounter.revision) ?? [];
  if (data && !items.some(item => item.version_id === data.version_id)) items.push(data);
  const options = items.map(row => [row.version_id, t("medical.clinical.revision") + " " + row.revision] as const);
  const older = items.find(row => row.version_id !== version);
  const source = encounter.primary_clinician_name || t("medical.clinical.authorUnknown");
  const title = finished ? t("dental.page.visitEnded") : t("dental.page.examId", { id: encounter.appointment_id });
  const subtitle = finished ? source + " / " + date(encounter.started_at, true) + ", " + clock(encounter.ended_at || encounter.started_at)
    : [source, encounter.branch_name].filter(Boolean).join(" / ");
  const problem = revisions.error ? revisions : value;
  const revisionDate = data && (!encounter.ended_at || (version !== encounter.version_id && Date.parse(data.created_at) < Date.parse(encounter.ended_at)))
    ? data.created_at : encounter.ended_at;
  const showWarning = finished && page?.canChart && page.visit.id === encounter.appointment_id &&
    page.visit.business === scope.business_id && !revisions.isLoading && data && !data.content.not_applicable?.allergies;
  return <>
    {showWarning && <Allergy visit={page.visit} zone={basis.zone} compact text={data.content.allergies}
      allowProbes={version === encounter.version_id} />}
    <Block className={finished ? "completed" : undefined} data-testid="appointment-exam-snapshot">
    <Head title={title} desc={subtitle}>
      {options.length > 0 && <Field label={t("dental.page.examVersion")} hide value={String(version)}
        options={items.some(row => row.version_id === version) ? options : [["", t("dental.page.missingVersion")], ...options]}
        onChange={next => { if (next) { setCompare(undefined); choose(Number(next)); } }} />}
    </Head>
    {revisions.hasNextPage && <LinkBtn disabled={revisions.isFetching} onClick={() => void revisions.fetchNextPage()}>{t("medical.clinical.older")}</LinkBtn>}
    {problem.error ? <div className="pv-native"><ErrorState error={problem.error} onReadRetry={() => problem.refetch()} /></div> :
      value.isLoading || revisions.isLoading ? <LoadingState /> : !data ? <p role="alert">{t("dental.page.missingVersion")}</p> : <>
        <div className="flex wrap">
          {open && <LinkBtn icon={ArrowUpRight} onClick={() => open(encounter.appointment_id, version)}>
            {t("dental.page.examinationNumber", { id: encounter.appointment_id })}</LinkBtn>}
          {actions?.(version)}
          {older && <LinkBtn onClick={() => setCompare(older.version_id)}>{t("dental.page.compare")}</LinkBtn>}
        </div>
        <ReadExam {...basis} version={data} at={revisionDate} previous={previous} key={data.version_id} />
        <p className="hint">{[t("dental.page.readOnly"), t("medical.clinical.revision") + " " + data.revision,
          data.author_name, date(data.created_at, true) + ", " + clock(data.created_at)].filter(Boolean).join(" · ")}</p>
        {version === encounter.version_id && <div className="pv-native flex flex-wrap gap-2">
          <EncounterOrdersEntry scope={scope} encounter={encounter} />
          <EncounterDocumentsEntry scope={scope} encounter={encounter} />
        </div>}
        {compare && <Sheet title={t("dental.page.compare")} kind="wide-sheet" onClose={() => setCompare(undefined)}>
          <Field label={t("dental.page.examVersion")} value={String(compare)}
            options={options.filter(([id]) => id !== version)} onChange={value => setCompare(Number(value))} />
          <Comparison scope={scope} other={compare} current={data} />
        </Sheet>}
      </>}
    </Block>
  </>;
}

export function FinishedExam({ appointment, freshVersion, profile, form, ...basis }: ReadBasis & {
  appointment: number; freshVersion?: number | null;
  profile?: (tab: string, extra: Record<string, string | number>) => void; form?: () => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const publish = useContext(VisitScope)?.completedChart;
  const version = params.has("exam") ? numericId(params.get("exam")) ?? 0 : freshVersion ?? undefined;
  const query = useQuery({
    queryKey: ["dental-completed", user?.id, basis.scope, appointment, freshVersion], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const page = await medicalClinicalApi.workspace({ ...basis.scope, state: "finalized", history_appointment_id: appointment }, signal);
      if (page.patient_id !== basis.scope.patient_id) return null;
      const item = page.encounters.find(row => row.appointment_id === appointment && row.state === "finalized");
      return item ? { ...item, number: page.active_record?.id === item.record_id ? page.active_record.number : undefined } : null;
    },
  });
  const number = !query.error && query.data?.number;
  useEffect(() => {
    if (!publish || !number) return;
    publish({ visit: appointment, business: basis.scope.business_id, number });
    return () => publish(null);
  }, [publish, number, appointment, basis.scope.business_id]);
  if (query.error) return <div className="pv-native"><ErrorState error={query.error} onReadRetry={() => query.refetch()} /></div>;
  if (query.isLoading) return <LoadingState />;
  if (!query.data) return <Block><Empty title={t(version !== undefined ? "dental.page.missingVersion" : "medical.history.empty")} /></Block>;
  return <Revision {...basis} finished encounter={query.data} version={version}
    choose={id => { params.set("exam", String(id)); navigate({ search: params.toString() }, { state: location.state }); }}
    actions={id => <>
      {profile && <LinkBtn icon={BookOpen} onClick={() => profile("medical", { clinical: "history", visit: appointment, exam: id })}>{t("dental.page.toHistory")}</LinkBtn>}
      {form && id === query.data?.version_id && <LinkBtn icon={FileText} onClick={form}>{t("dental.page.form058")}</LinkBtn>}
    </>} />;
}

export function ExamBrowser({ appointment, memory, canOpen = true, ...basis }: ReadBasis & {
  appointment?: number; memory?: HistoryMemory; canOpen?: boolean;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { date, clock, day, today } = useVisitLabels(basis.zone);
  const width = useWidth();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const visitKey = appointment ? "source_visit" : "visit";
  const target = params.get(visitKey);
  const exact = params.has("exam");
  const all = !!appointment && target === "all" && !exact;
  const id = target === null && appointment && exact ? appointment : numericId(target);
  const invalid = (target !== null && !id && !all) || (exact && (!id || !numericId(params.get("exam"))));
  const version = numericId(params.get("exam"));
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [navigation, set] = useHistoryNavigation(basis.scope, memory);
  const { input, filters } = navigation;
  const query = useInfiniteQuery({
    queryKey: ["clinical-exam-list", user?.id, basis.scope, filters], initialPageParam: undefined as number | undefined,
    retry: false, gcTime: 0, enabled: !invalid,
    queryFn: ({ pageParam, signal }) => medicalClinicalApi.workspace({ ...basis.scope, ...filters, state: "finalized", before_id: pageParam }, signal),
    getNextPageParam: page => page.next_before_id ?? undefined,
  });
  const items = query.error ? [] : query.data?.pages.flatMap(page => page.encounters) ?? [];
  const firstMatch = items.find(entry => entry.appointment_id === id);
  const linked = useQuery({
    queryKey: ["clinical-exam-source", user?.id, basis.scope, id, filters], enabled: !!id && !invalid && !!query.data && !query.error && !firstMatch,
    gcTime: 0, retry: false, queryFn: async ({ signal }) => {
      const page = await medicalClinicalApi.workspace({ ...basis.scope, ...filters, state: "finalized", history_appointment_id: id }, signal);
      return page.encounters.find(entry => entry.appointment_id === id) ?? null;
    },
  });
  if (!firstMatch && linked.data && !linked.error && linked.data.appointment_id === id) items.push(linked.data);
  const title = (row: EncounterSummary) => date(row.started_at, true, true) + ", " + clock(row.started_at);
  const needle = search.trim().toLocaleLowerCase();
  const matches = (row: EncounterSummary) => [title(row), row.appointment_id, row.primary_clinician_name,
    row.author_name, row.branch_name, row.started_at.slice(0, 10)].join(" ").toLocaleLowerCase().includes(needle);
  const visible = needle ? items.filter(matches) : items;
  // Search the paginated summaries. Fetch another page only if the current one
  // yields no match. Never fetch individual clinical contents for a search.
  const pages = query.data?.pages;
  const last = pages?.at(-1);
  const scan = !!needle && !!last && !last.encounters.some(matches) && query.hasNextPage &&
    !query.error && !linked.error && !invalid && !query.data?.pageParams.includes(last.next_before_id ?? undefined);
  const { fetchNextPage, isFetching } = query;
  useEffect(() => {
    if (scan && !isFetching) void fetchNextPage({ cancelRefetch: false });
  }, [scan, isFetching, fetchNextPage, last]);
  const current = id ? visible.find(entry => entry.appointment_id === id) : visible[0];
  const previous = current ? items.filter(item => item.ended_at && Date.parse(item.ended_at) < Date.parse(current.started_at))
    .sort((a, b) => Date.parse(b.ended_at!) - Date.parse(a.ended_at!))[0] : undefined;
  const pick = (row?: EncounterSummary, next?: number) => {
    if (row) {
      if (appointment && row.appointment_id === appointment) params.delete(visitKey);
      else params.set(visitKey, String(row.appointment_id));
      params.set("exam", String(next ?? row.version_id));
    } else { params.delete(visitKey); params.delete("exam"); }
    if (appointment) params.set("history", "clinical");
    navigate({ search: params.toString() }, { state: location.state });
  };
  const error = query.error ? query : linked.error ? linked : null;
  const unavailable = invalid || (id && !current && !query.isLoading && !linked.isLoading && !needle);
  const activeFilters = Object.values(filters).filter(Boolean).length + Number(!!needle);
  const options = query.data?.pages[0]?.filter_options ?? { branches: [], authors: [] };
  const source = location.state?.examReturnTo;
  const canReturn = typeof source === "string" && /^\/app\/(?:documents\/(?:form-057|records|patients)|(?:appointments|patients)\/\d+(?:\/medical-record)?)(?:\?|$)/.test(source);
  function show(visit: number, versionId: number) {
    const dest = "/app/appointments/" + visit + "?exam=" + versionId + (appointment ? "" : "&via=medical");
    navigate(dest, { state: { ...location.state, recordReturnTo: location.pathname + location.search } });
  }
  return <section data-testid="clinical-history">
    {canReturn && <LinkBtn onClick={() => navigate(source)}>{t(source.startsWith("/app/documents/form-057") ?
      "medical.documents.clinicSection" : source === "/app/documents/records" ? "medical.colleagues.medical_records" :
        source === "/app/documents/patients" ? "medical.documents.patientSection" : "medical.history.title")}</LinkBtn>}
    {filterOpen && <Block>
      <Head title={t("dental.page.filters")}><LinkBtn onClick={() => { setFilterOpen(false); set({ ...navigation, input: filters }); }}>{t("common.close")}</LinkBtn></Head>
      <Field label={t("dental.page.examSearch")} type="search" value={searchInput} onChange={setSearchInput} />
      <div className="pv-native">
        <ClinicalHistoryFilters value={input} options={options} loading={query.isFetching} finalizedOnly
          onChange={next => set({ ...navigation, input: next })}
          onApply={() => { set({ ...navigation, filters: input }); setSearch(searchInput); pick(); setFilterOpen(false); }}
          onReset={() => { set({ input: {}, filters: {}, revisions: {} }); setSearch(""); pick(); setFilterOpen(false); }} />
      </div>
    </Block>}
    {error ? <div className="pv-native"><ErrorState error={error.error} onReadRetry={() => error.refetch()} /></div> :
      query.isLoading || linked.isLoading || (scan && visible.length === 0) ? <LoadingState /> : unavailable ? <Block>
        <Empty title={t("dental.page.missingVersion")}><Button onClick={() => pick()}>{t("medical.history.backToPatientHistory")}</Button></Empty>
      </Block> : <div className="split chronology">
        <div className={"exam-list" + (width < 920 && visible.length ? " compact-pick" : "")}>
          {width < 920 ? visible.length > 0 && <Field hide label={t("dental.page.exam")} value={String(current?.appointment_id ?? "")}
            options={visible.map(item => [item.appointment_id, date(item.started_at, day(item.started_at).slice(0, 4) !== today.slice(0, 4)) + ", " + clock(item.started_at) + " / № " + item.appointment_id])}
            onChange={key => pick(visible.find(item => item.appointment_id === Number(key)))} /> :
            visible.map(item => <button type="button" key={item.id} onClick={() => pick(item)}
              className={"history-link" + (current === item ? " selected" : "")} aria-pressed={current === item}>
              <strong>{title(item)}</strong><span>{item.primary_clinician_name}</span><small>{item.branch_name} / № {item.appointment_id}</small>
            </button>)}
          {query.hasNextPage && <LinkBtn onClick={() => void query.fetchNextPage()} disabled={query.isFetching}>{t("medical.clinical.older")}</LinkBtn>}
          <Button icon={ListFilter} aria-expanded={filterOpen} aria-label={t("dental.page.filters") + (activeFilters > 0 ? " · " + activeFilters : "")}
            title={t("dental.page.filters")} className="filter-toggle" onClick={() => {
              if (filterOpen) set({ ...navigation, input: filters });
              setSearchInput(search);
              setFilterOpen(!filterOpen);
            }}>
            {(width >= 920 || !visible.length) && t("dental.page.filters")}{activeFilters > 0 && " · " + activeFilters}
          </Button>
        </div>
        {current ? <Revision {...basis} key={current.id} encounter={current} previous={previous} version={version}
          choose={value => pick(current, value)} open={canOpen ? show : undefined} /> :
          <Block><Empty icon={History} title={t(activeFilters ? "common.noResults" : "dental.page.noExams")}
            desc={t(activeFilters ? "dental.page.changeFilter" : "dental.page.noExamsHint")} /></Block>}
      </div>}
  </section>;
}
