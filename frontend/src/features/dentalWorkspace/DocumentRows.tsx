import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Check, FilePlus2, FileText, RefreshCw } from "lucide-react";
import { lazy, Suspense, useContext, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { medicalDocumentsApi, type DocumentRegistryRow, type DocumentRow } from "../../api/medicalDocuments";
import { normalizeAppError } from "../../api/appError";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { PatientSignatureStatus, registryRefreshInterval, signatureFor } from "../medical/documents/PatientSignatureStatus";
import { documentViewerPath } from "../medical/documents/documentViewerRoute";
import { DocumentPanel } from "./DocumentPanels";
import { Badge, Block, Button, Empty, Head, Icon, LinkBtn } from "./elements";
import { Field } from "./controls";
import { useVisitLabels } from "./visitContext";

const Exports = lazy(() => import("../medical/documents/RegistryDocumentActions").then(module => ({ default: module.RegistryDocumentActions })));

type DocumentItem = DocumentRegistryRow | DocumentRow;
type Scope = NonNullable<React.ContextType<typeof DocumentPanel>>;

function Item({ version, view, to, registry, appointment, reference, stateKey }: {
  version: DocumentItem; view: Scope; to: string; registry?: DocumentRegistryRow; appointment?: number;
  reference?: string; stateKey: (state: string) => string;
}) {
  const { t } = useI18n();
  const location = useLocation();
  const { date } = useVisitLabels(view.zone);
  const signature = signatureFor(version);
  const done = signature?.state === "signed" || version.state === "finalized";
  return <div className="doc-row">
    <Link id={"document-open-" + version.version_id} className="doc-link" to={to} state={{
      documentReturnTo: location.pathname + location.search + location.hash,
      documentOriginState: { ...location.state, documentRestoreVersion: version.version_id },
    }} aria-label={t("common.open") + " " + version.title}>
      <FileText size={19} aria-hidden />
      <span className="grow"><strong>{version.title}</strong>
        <small>{[appointment ? t("dental.page.record", { id: appointment }) : reference,
          date(version.created_at, true), t("dental.page.docShortVersion", { rev: version.revision })].filter(Boolean).join(" / ")}</small>
      </span>
    </Link>
    <div className="pv-doc-state">
      <Badge kind={done ? "green" : "plain"} icon={done ? Check : undefined}>{t(stateKey(version.state))}</Badge>
      {signature && <div className="pv-native"><PatientSignatureStatus signature={signature} /></div>}
    </div>
    {registry && (registry.exports?.pdf || registry.exports?.docx) &&
      <div className="pv-native pv-doc-exports"><Suspense fallback={null}>
        <Exports row={registry} showAppointment={false} booking />
      </Suspense></div>}
  </div>;
}

// A visible clinical revision is not an export grant. Resolve each available export
// against the same patient, document, version and lifecycle state, scoped by the server.
function useExports(view: Scope, rows: DocumentRow[]) {
  const { businessId, userId, clientId, appointmentId } = view;
  const result = useQuery({
    queryKey: ["entity-document-exports", businessId, userId, clientId, appointmentId, rows.map(row => [row.version_id, row.state])],
    enabled: !!clientId && !!userId && rows.length > 0, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const matched: Record<number, DocumentRegistryRow> = {};
      let ids = rows.map(row => row.version_id);
      while (ids.length && !signal.aborted) {
        const before = Math.max(...ids) + 1;
        const response = await medicalDocumentsApi.registryList({ business_id: businessId, client_id: clientId!,
          limit: Math.min(40, before - Math.min(...ids)), before_id: before }, signal);
        for (const version of response.results) {
          if (appointmentId && appointmentId !== version.appointment_id) continue;
          if (rows.some(item => item.document_id === version.document_id && item.version_id === version.version_id &&
              item.state === version.state)) matched[version.version_id] = version;
        }
        const next = response.next_before_id;
        if (next === null || next >= before) break;
        ids = ids.filter(id => id < next);
      }
      return matched;
    },
  });
  return result.error ? {} : result.data ?? {};
}

type ListProps = {
  rows: DocumentRow[]; loading: boolean; more: boolean; error?: ReactNode; view: Scope;
  to: (row: DocumentRow) => string; stateKey: (state: string) => string;
  next: () => void; reload: () => void; create?: () => void;
  appointments?: Map<number, number>;
};

export function DocumentRows({ rows, view, loading, more, error, to, stateKey, next, reload, create, appointments }: ListProps) {
  const { t } = useI18n();
  const d = (key: string) => t(`dental.page.${key}`);
  const [query, set] = useState("");
  const matches = useExports(view, rows);
  const appointment = (row: DocumentRow) => view.appointmentId || matches[row.version_id]?.appointment_id || appointments?.get(row.encounter_id);
  const needle = query.trim().toLocaleLowerCase().replace(/^№\s*/, "");
  const list = rows.filter(row => !needle || row.title.toLocaleLowerCase().includes(needle)
    || String(appointment(row) ?? "").includes(needle));
  return <Block data-testid="medical-documents">
    <Head title={view.appointmentId ? t("dental.page.visitDocs", { id: view.appointmentId }) : d("patientDocs")}>
      {(rows.length > 2 || !!query) && <Field type="search" hide value={query} label={d("findDoc")}
        placeholder={d("docQuery")} hint={more ? d("searchVisible") : undefined} onChange={set} />}
      {rows.length > 0 && <Icon icon={RefreshCw} label={t("medical.clinical.reload")} onClick={reload} disabled={loading} />}
    </Head>
    {error && <div className="pv-native">{error}</div>}
    {list.length > 0 ? <div className="doc-list">
      {list.map(row => <Item key={row.version_id} view={view} version={row} to={to(row)} stateKey={stateKey}
        reference={t("dental.page.unknownExam", { id: row.encounter_id })} registry={matches[row.version_id]} appointment={appointment(row)} />)}
    </div> : !loading && !error && <Empty title={d(query ? "emptySearch" : "docEmpty")} desc={d(query ? "emptySearchHint" : "docHint")} />}
    {loading && <div className="pv-native"><LoadingState /></div>}
    {more && !error && <LinkBtn disabled={loading} onClick={next}>{d("moreDocuments")}</LinkBtn>}
    {create && <Button icon={FilePlus2} id="medical-document-create" onClick={create} disabled={loading}>{t("medical.documents.create")}</Button>}
  </Block>;
}

export function OtherVisits({ stateKey }: { stateKey: ListProps["stateKey"] }) {
  const view = useContext(DocumentPanel)!;
  const { appointmentId, businessId, userId, clientId } = view;
  const { t } = useI18n();
  const query = useInfiniteQuery({
    queryKey: ["entity-other-visit-documents", businessId, userId, clientId, appointmentId],
    enabled: !!userId && !!clientId && !!appointmentId, retry: false, gcTime: 0,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ signal, pageParam }) => medicalDocumentsApi.registryList({
      business_id: businessId, client_id: clientId!, exclude_appointment_id: appointmentId, limit: 10, before_id: pageParam,
    }, signal),
    getNextPageParam: (last, _pages, previous) => !last.next_before_id ||
      (previous && last.next_before_id >= previous) ? undefined : last.next_before_id,
    refetchInterval: query => query.state.error ? false : query.state.data?.pages.some(p => registryRefreshInterval(p)) ? 15000 : false,
  });
  if (query.isPending || !clientId || !appointmentId) return null;
  if (query.error) return normalizeAppError(query.error).category === "permission" ? null :
    <div className="pv-native"><ErrorState error={query.error} inFlow onReadRetry={() => query.refetch()} /></div>;
  const rows = query.data?.pages.flatMap(p => p.results).filter(item => item.appointment_id !== appointmentId);
  if (!rows?.length && !query.hasNextPage) return null;
  return <Block><Head title={t("dental.page.othersDocs")} />
    <div className="doc-list">{rows?.map(row => <Item key={row.version_id} version={row}
      registry={row} view={view} stateKey={stateKey} appointment={row.appointment_id}
      to={documentViewerPath(row.scope, row.version_id, { document: row.document_id, form058: row.kind === "form_058" })} />)}</div>
    {query.hasNextPage && <LinkBtn disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>{t("dental.page.moreDocuments")}</LinkBtn>}
  </Block>;
}
