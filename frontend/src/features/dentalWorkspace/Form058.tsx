import { useInfiniteQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, FilePlus2, Info, ArrowUpRight, FileDown } from "lucide-react";
import { lazy, Suspense, useContext, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { medicalDocumentsApi } from "../../api/medicalDocuments";
import type { ClinicalReadScope } from "../../api/medicalClinical";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { documentViewerPath } from "../medical/documents/documentViewerRoute";
import { medicalRoleDenied } from "../medical/roles/useMedicalRolePage";
import { DocumentPanel } from "./DocumentPanels";
import { Field } from "./controls";
import { Banner, Block, Button, Head, LinkBtn, Row } from "./elements";
import { PatientScope } from "./PatientScope";
import { VisitScope } from "./VisitScope";
import { patientURL, useVisitLabels, visitURL } from "./visitContext";

const Exports = lazy(() => import("../medical/documents/RegistryDocumentActions").then(module => ({ default: module.RegistryDocumentActions })));

export type PrintGap = { key: string; label: string; profile?: string; clinical?: string; optional?: boolean };
type Saved = { version_id: number; revision: number };
type FormProps = {
  scope: ClinicalReadScope; version?: number; saved?: Saved | null;
  issues: PrintGap[]; draft?: boolean; pending: boolean; checking: boolean;
  failed?: boolean; failure?: unknown; changed?: boolean; retry: () => void; ready?: boolean;
  download?: () => void; create?: () => void; children: ReactNode;
};

function Versions({ scope, appointment, saved, version }: Pick<FormProps, "scope" | "version" | "saved"> & { appointment: number }) {
  const { businessId, clientId, userId, zone } = useContext(DocumentPanel)!;
  const { date } = useVisitLabels(zone);
  const { t } = useI18n();
  const location = useLocation();
  const [chosen, choose] = useState<number>();
  const list = useInfiniteQuery({
    queryKey: ["page-058-versions", businessId, userId, clientId, appointment, version, saved?.version_id],
    enabled: !!userId && !!clientId, retry: false, gcTime: 0,
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }) => {
      let before = pageParam;
      // The registry is paged by patient. Skip pages for other visits without
      // showing their titles, counts or a misleading empty state.
      while (true) {
        const page = await medicalDocumentsApi.registryList({ business_id: businessId, client_id: clientId!,
          kind: "form_058", limit: 40, before_id: before }, signal);
        const items = page.results.filter(row => row.appointment_id === appointment && row.kind === "form_058");
        const next = page.next_before_id;
        if (!next || before && next >= before || signal.aborted) return { items, next: null };
        if (items.length) return { items, next };
        before = next;
      }
    },
    getNextPageParam: page => page.next ?? undefined,
  });
  const rows = !list.error ? list.data?.pages.flatMap(page => page.items) ?? [] : [];
  const versions: Saved[] = saved && !rows.some(item => item.version_id === saved.version_id) ? [saved, ...rows] : rows;
  const current = versions.find(item => item.version_id === chosen) ?? versions[0];
  const row = rows.find(item => item.version_id === current?.version_id);
  if (list.error && !medicalRoleDenied(list.error)) {
    return <div className="pv-native"><ErrorState error={list.error} inFlow onReadRetry={() => list.refetch()} /></div>;
  }
  return <>
    {current && <div className="stack">
      <Field label={t("dental.page.formReview")} value={String(current.version_id)} onChange={value => choose(Number(value))}
        options={versions.map(item => {
          const source = rows.find(entry => entry.version_id === item.version_id);
          return [item.version_id, t("medical.templates.version", { revision: item.revision }) +
            (source ? " / " + date(source.created_at, true) : "")] as const;
        })} />
      <div className="flex wrap">
        <Link className="act" to={documentViewerPath(row?.scope ?? scope, current.version_id,
          { document: row?.document_id, form058: true })} state={{
          documentReturnTo: location.pathname + location.search + location.hash, documentOriginState: location.state,
        }}><ArrowUpRight size={17} aria-hidden />{t("dental.page.formRecent")}</Link>
        {row && <div className="pv-native"><Suspense fallback={null}><Exports row={row} showAppointment={false} booking /></Suspense></div>}
      </div>
      {list.hasNextPage && <LinkBtn onClick={() => void list.fetchNextPage()} disabled={list.isFetching}>
        {t("dental.page.formPrevious")}</LinkBtn>}
    </div>}
    {list.isFetching && <div className="pv-native"><LoadingState /></div>}
    {!list.isFetching && !current && <p className="hint">{t(list.error || !clientId ? "medical.denied" : "dental.page.formEmpty")}</p>}
  </>;
}

export function Form058(props: FormProps) {
  const patient = useContext(PatientScope);
  const page = useContext(VisitScope);
  const panel = useContext(DocumentPanel)!;
  const { t } = useI18n();
  const d = (key: string) => t(`dental.page.${key}`);
  const { label } = useVisitLabels(panel.zone);
  const navigate = useNavigate();
  const location = useLocation();
  const visit = page?.visit ?? patient?.selected.visit;
  const { issues, draft, pending, checking, failed, changed, saved, scope, ready } = props;
  const [expanded, setExpanded] = useState(false);
  const canProfile = page?.canProfile ?? patient?.canProfile;
  const canOpen = visit && !visit.is_archived && visit.status !== "cancelled" && visit.status !== "no_show";
  const fields = issues.filter(item => !item.optional);
  const toExam = visit && (page ? "/app/appointments/" + visit.id : visitURL(visit, "files"));
  const showDetails = !props.failed || !medicalRoleDenied(props.failure);
  const summary = visit && [t("dental.page.formVisit", { id: visit.id }), label(visit), visit.branch_name].filter(Boolean).join(" / ");
  return <div className="split" data-testid={page ? "completed-visit-form-058" : "patient-form-058"}>
    <Block>
      <Head title={d("form058")} desc={summary || d("formNoVisit")} />
      {!visit ? patient?.tabs.some(option => option.value === "visits") &&
        <Button onClick={() => patient.go("visits")}>{d("formChoose")}</Button> :
        <section aria-label={t("medical.form058.checkTitle")} className="pv-check">
          {checking ? <div className="pv-native"><LoadingState /></div>
            : failed || changed ? <Banner kind="warn" title={d(changed ? "formWrongVersion" : "formUnknown")}>
              <LinkBtn onClick={props.retry} disabled={pending}>{d("formRetry")}</LinkBtn></Banner>
            : fields.length ? <Banner kind="warn" title={d("needForm")} desc={d("formSeparate")} />
            : ready ? <Banner kind="ok" title={d("formReady")} icon={CheckCircle2} />
            : <Banner title={d("formUnknown")} />}
          {!checking && !changed && showDetails && issues.map(issue => {
            const profile = issue.profile && canProfile && panel.clientId;
            const target = profile ? patientURL(profile, "administration", visit,
              !!page || patient?.selected.fromVisit, { from058: page ? "visit" : "patient",
                section: issue.profile === "workplace" ? "job" : issue.profile === "address" ? "address" : "main" }) +
              "#patient-field-" + issue.profile : !issue.profile && canOpen && toExam ?
                toExam + (issue.clinical && draft ? "#clinical-field-" + issue.clinical : "") : null;
            const action = target ? d(profile ? "fixProfile" : "fixVisit") : null;
            return <Row key={issue.key} icon={issue.optional ? Info : AlertCircle} label={issue.label}
              detail={[issue.optional && d("formJobNote"), action].filter(Boolean).join(" / ")}
              onClick={target && !pending ? () => navigate(target, { state: { ...location.state,
                recordReturnTo: location.pathname + location.search } }) : undefined} />;
          })}
          {draft && <p className="hint pad-y">{d("formPending")}</p>}
          {props.create && <Button kind="primary" disabled={pending || !ready || checking} icon={FilePlus2}
            onClick={props.create}>{pending ? t("common.loading") : d("formNew")}</Button>}
          {props.download && <Button icon={FileDown} disabled={pending || !ready || checking}
            onClick={props.download}>{pending ? t("common.loading") : t("medical.form058.downloadDraft")}</Button>}
          {!!props.failure && !medicalRoleDenied(props.failure) && <div className="pv-native">
            <ErrorState error={props.failure} inFlow onReadRetry={props.retry} /></div>}
          {showDetails && <details className="pv-source" onToggle={event => setExpanded(event.currentTarget.open)}>
            <summary>{d("formView")}</summary>
            {expanded && <div className="pv-native">{props.children}</div>}
          </details>}
        </section>}
    </Block>
    <Block>
      <Head title={d("formSaved")} />
      {saved && <p role="status" className="hint pad-y">{t("medical.form058.savedVersion", { revision: saved.revision })}</p>}
      {visit ? <Versions scope={scope} appointment={visit.id} saved={saved} version={props.version} /> :
        <p className="hint">{d("formNoVisit")}</p>}
      {visit && saved && <Link className="act link" to="/app/documents/patients">{t("medical.documents.patientSection")}</Link>}
    </Block>
  </div>;
}
