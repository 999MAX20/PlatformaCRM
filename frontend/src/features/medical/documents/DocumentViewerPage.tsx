import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useBlocker, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { saveReportFile } from "../../../api/analyticsExports";
import { medicalDocumentsApi as api, type DocumentReadScope, type DocumentVersion } from "../../../api/medicalDocuments";
import { medicalFilesApi } from "../../../api/medicalFiles";
import { openMedicalForm057 } from "../../../api/medicalForm057";
import { paymentsApi } from "../../../api/payments";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { useUnsavedEntryWarning } from "../../auth/useUnsavedEntryWarning";
import type { RoleDraftState } from "../roles/MedicalRoleCommand";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { DocumentEditor } from "./DocumentEditor";
import { DocumentPdf } from "./DocumentPdf";
import { DocumentSavedRules } from "./DocumentSavedRules";
import { SignedDocumentReader } from "./DocumentSigning";
import { NativePdfButton } from "./NativePdfButton";
import { PatientSignatureStatus, waitingForSignature } from "./PatientSignatureStatus";
import { DocumentDetail, documentStateKey } from "./DocumentWorkspace";
import { documentViewerReturn, documentViewerScope, readDocumentId } from "./documentViewerRoute";

const PdfPreview = lazy(() => import("../files/MedicalPdfPreview"));

export function ViewerFrame({ title, fallback, children }: { title: string; fallback: string; children: ReactNode }) {
  const { t } = useI18n();
  const { state } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <article data-testid="document-viewer" className="mx-auto w-full max-w-6xl min-w-0 space-y-4 py-3">
    <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-platforma-border pb-3">
      <Link className="entity-back platforma-focus-ring" to={documentViewerReturn(state?.documentReturnTo, fallback)}
        state={state?.documentOriginState} replace><ArrowLeft size={18} aria-hidden />{t("common.back")}</Link>
      <h1 ref={heading} tabIndex={-1} className="min-w-0 break-words text-xl font-semibold sm:text-2xl">{title}</h1>
    </header>
    {children}
  </article>;
}

export function FileViewerPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const params = useParams();
  const [search] = useSearchParams();
  const file = readDocumentId(params.fileId);
  const version = readDocumentId(params.versionId);
  const scope = business && documentViewerScope(business.id, search);
  const key = [user?.id, scope, file, version];
  const details = useQuery({
    queryKey: ["file-viewer-version", ...key], enabled: !!(scope && file && version), gcTime: 0, retry: false,
    queryFn: ({ signal }) => medicalFilesApi.version(scope!, file!, version!, signal),
    refetchInterval: query => ["pending", "scanning", "error"].includes(query.state.data?.scan_status ?? "") ? 5000 : false,
  });
  const access = useQuery({ queryKey: ["file-viewer-access", ...key], enabled: !!details.data, gcTime: 0, retry: false,
    queryFn: ({ signal }) => medicalFilesApi.access(scope!, signal) });
  const previewable = /^(application\/pdf|image\/(jpeg|png|webp))$/.test(details.data?.content_type ?? "");
  const preview = useQuery({
    queryKey: ["file-viewer-preview", ...key], enabled: details.data?.scan_status === "clean" && previewable, gcTime: 0, retry: false,
    queryFn: ({ signal }) => medicalFilesApi.preview(scope!, file!, version!, signal),
  });
  const download = useQuery({ queryKey: ["file-viewer-download", ...key], enabled: false, gcTime: 0, retry: false,
    queryFn: ({ signal }) => medicalFilesApi.download(scope!, file!, version!, signal) });
  const title = medicalRoleDenied(details.error) ? t("medical.files.title") : details.data?.name ?? t("medical.files.title");
  return <ViewerFrame title={title} fallback="/app/documents">
    {!scope || !file || !version || medicalRoleDenied(details.error) ? <ForbiddenState /> : details.error ?
      <ErrorState error={details.error} inFlow onReadRetry={() => details.refetch()} /> : !details.data ? <LoadingState /> :
      <section className="min-w-0 space-y-3">
        <p className="text-sm text-platforma-subtle">{t("medical.templates.version", { revision: details.data.revision })} · {t(`medical.files.${details.data.scan_status}`)}</p>
        {details.data.description && <p className="whitespace-pre-wrap break-words">{details.data.description}</p>}
        {details.data.scan_status === "clean" && access.data?.actions.export && <Button
          variant="secondary" isLoading={download.isFetching} onClick={async () => {
            const result = await download.refetch();
            if (result.isSuccess) saveReportFile(result.data, title);
          }}>{t("medical.files.download")}</Button>}
        {download.error && <ErrorState error={download.error} inFlow />}
        {preview.error ? <ErrorState error={preview.error} inFlow onReadRetry={() => preview.refetch()} /> :
          preview.isFetching ? <LoadingState /> : preview.data && (details.data.content_type === "application/pdf" ?
            <div className="flex h-[76dvh] min-w-0"><Suspense fallback={<LoadingState />}>
              <PdfPreview reader blob={preview.data} name={title} onRetry={() => void preview.refetch()} />
            </Suspense></div> : <FileImage blob={preview.data} title={title} />)}
      </section>}
  </ViewerFrame>;
}

function FileImage({ blob, title }: { blob: Blob; title: string }) {
  const [source, setSource] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return source ? <img src={source} alt={title} className="mx-auto max-h-[72dvh] max-w-full object-contain" /> : null;
}

export default function DocumentViewerPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const { versionId } = useParams();
  const [search] = useSearchParams();
  const version = readDocumentId(versionId);
  const document = readDocumentId(search.get("document"));
  const form058 = search.get("form") === "058";
  const scope = useMemo(() => business && documentViewerScope(business.id, search), [business, search]);
  const [denied, setDenied] = useState(false);
  useEffect(() => setDenied(false), [user?.id, business?.id, versionId]);
  const onDenied = useCallback(() => setDenied(true), []);
  const registry = useQuery({
    queryKey: ["document-viewer-registry", user?.id, business?.id, document, version],
    enabled: !!(business && document && version), retry: false, gcTime: 0,
    queryFn: ({ signal }) => api.registryMatch({ business_id: business!.id, document_id: document!, version_id: version! }, signal),
    refetchInterval: q => !q.state.error && q.state.data && waitingForSignature(q.state.data) ? 5000 : false,
  });
  const resolved = document ? registry.data?.scope : scope;
  const requested058 = document ? registry.data?.kind === "form_058" : form058;
  const record = useQuery({
    queryKey: ["document-viewer-version", user?.id, resolved, version],
    enabled: !!(resolved && version && !requested058), retry: false, gcTime: 0,
    queryFn: ({ signal }) => api.version(resolved!, version!, signal),
  });
  const is058 = requested058 || record.data?.snapshot.template.code === "dental_form_058";
  const error = document ? registry.error : record.error;
  const forbidden = denied || medicalRoleDenied(error);
  const title = forbidden ? t("medical.documents.title")
    : registry.data?.title ?? record.data?.snapshot.template.title ?? (is058 ? "058/у" : t("medical.documents.title"));
  const fallback = resolved && "appointment_id" in resolved && resolved.appointment_id
    ? `/app/appointments/${resolved.appointment_id}?tab=documents` : "/app/documents";
  return <ViewerFrame title={title} fallback={fallback}>
    {!version || (!scope && !document) || forbidden ? <ForbiddenState />
      : error ? <ErrorState error={error} inFlow onReadRetry={() => document ? registry.refetch() : record.refetch()} />
      : (document && registry.isPending || !is058 && resolved && record.isPending) ? <LoadingState />
      : !resolved ? <ForbiddenState />
      : is058 ? <section className="min-w-0 space-y-3">
        <span className="patient-state inline-flex">{t("medical.clinical.state.draft")}</span>
        <DocumentPdf scope={resolved} versionId={version} title="058/у" compact pdfLanguage="ru" allowPrintWithoutExport autoPreview onDenied={onDenied} />
      </section>
      : record.data ? <VersionWorkspace key={`${user?.id}:${business?.id}:${version}`} scope={resolved} version={record.data} refresh={() => void record.refetch()} onDenied={onDenied} />
      : registry.data ? <section className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2 border-b border-platforma-border pb-3">
          <span className="patient-state">{t(registry.data.state === "finalized" ? "medical.registry.documentFinalized" : documentStateKey(registry.data.state))}</span>
          {registry.data.state !== "finalized" ? <PatientSignatureStatus signature={registry.data.patient_signature} showTime /> : null}
          <p className="text-sm text-platforma-subtle">{t("medical.templates.version", { revision: registry.data.revision })} · {registry.data.author}</p>
        </div>
        {registry.data.state === "finalized"
          ? <SignedDocumentReader scope={resolved} versionId={version} onDenied={onDenied} />
          : <DocumentPdf scope={resolved} versionId={version} title={title} compact autoPreview onDenied={onDenied} />}
        <details className="rounded-control border border-platforma-border px-4">
          <summary className="platforma-focus-ring cursor-pointer py-3 font-semibold">{t("medical.documents.text")}</summary>
          <div data-testid="registry-exact-document" className="whitespace-pre-wrap break-words pb-4 text-sm">{registry.data.text}</div>
          <DocumentSavedRules rules={registry.data.rules} scope={resolved} versionId={version} onDenied={onDenied} />
        </details>
      </section> : <ForbiddenState />}
  </ViewerFrame>;
}

function VersionWorkspace({ scope, version, refresh, onDenied }: {
  scope: DocumentReadScope; version: DocumentVersion; refresh: () => void; onDenied: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const confirm = useCrmConfirm();
  const navigate = useNavigate();
  const location = useLocation();
  const [search] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<RoleDraftState>({ dirty: false, pending: false });
  const guard = useRef(draft);
  const encounter = readDocumentId(search.get("encounter"));
  const clientId = readDocumentId(search.get("client"));
  const branchId = readDocumentId(search.get("branch"));
  const editScope = useMemo(() => encounter && !("head_branch_id" in scope) && !("correction_access_id" in scope)
    ? { ...scope, encounter_id: encounter } : undefined, [encounter, scope]);
  const access = useQuery({ queryKey: ["document-viewer-edit", editScope], enabled: !!editScope, retry: false, gcTime: 0,
    queryFn: ({ signal }) => api.access(editScope!, signal) });
  useUnsavedEntryWarning(draft.dirty || draft.pending);
  const blocker = useBlocker(() => guard.current.dirty || guard.current.pending);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (guard.current.pending) { blocker.reset(); return; }
    let active = true;
    void confirm(t("medical.clinical.discard")).then(allowed => {
      if (active) { if (allowed) blocker.proceed(); else blocker.reset(); }
    });
    return () => { active = false; };
  }, [blocker, confirm, t]);
  const updateDraft = useCallback((next: RoleDraftState) => { guard.current = next; setDraft(next); }, []);
  const canLeave = async () => !guard.current.pending && (!guard.current.dirty || await confirm(t("medical.clinical.discard")));
  const chooseVersion = (next: number) => {
    if (next !== version.version_id) navigate({ pathname: `/app/documents/view/${next}`, search: location.search }, { replace: true, state: location.state });
  };
  async function saved() {
    setEditing(false);
    updateDraft({ dirty: false, pending: false });
    try {
      const history = await api.history(scope, version.document_id);
      const current = history.results.find(item => item.revision === history.current_revision);
      if (current && current.version_id !== version.version_id) {
        chooseVersion(current.version_id);
        return;
      }
    } catch {
      // Reload the visible version if the latest revision could not be resolved.
    }
    refresh();
  }
  if (editing && editScope) return <section className="min-w-0 space-y-4">
    <DocumentEditor scope={editScope} version={version} control={{ guard, onDraft: updateDraft,
      onSaved: () => void saved(), onDenied }} />
    <Button variant="secondary" onClick={async () => { if (await canLeave()) { setEditing(false); updateDraft({ dirty: false, pending: false }); } }}>{t("common.cancel")}</Button>
  </section>;
  return <DocumentDetail scope={scope} initialVersion={version} row={{ ...version, encounter_id: encounter ?? 0, title: version.snapshot.template.title }}
    standalone compact canUpdate={!!access.data?.actions.update} onEdit={() => setEditing(true)}
    onDenied={onDenied} canLeave={canLeave} onVersionChange={chooseVersion}
    issuance={encounter && clientId && branchId ? { encounterId: encounter, clientId, branchId } : undefined}
    onIssuanceOpen={open => updateDraft({ dirty: open, pending: false })}
    reviewControl={{ guard, onDraft: updateDraft, onSaved: refresh, onDenied }} />;
}

export function Form057DocumentViewerPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const draftId = readDocumentId(useParams().draftId);
  const query = useQuery({
    queryKey: ["medical-form-057-viewer", user?.id, business?.id, draftId],
    enabled: !!(business && draftId), retry: false, gcTime: 0,
    queryFn: ({ signal }) => openMedicalForm057(business!.id, draftId!, signal),
  });
  const title = t("medical.registry.form057DraftPdf");
  return <ViewerFrame title={title} fallback="/app/documents/form-057">
    {!draftId || medicalRoleDenied(query.error) ? <ForbiddenState /> : query.error
      ? <ErrorState error={query.error} inFlow onReadRetry={() => query.refetch()} /> : query.data
      ? <div className="space-y-3">
        {business && <NativePdfButton load={signal => openMedicalForm057(business.id, draftId, signal)} />}
        <div className="flex h-[76dvh] min-w-0"><Suspense fallback={<LoadingState />}>
          <PdfPreview reader blob={query.data} name={title} onRetry={() => void query.refetch()} />
        </Suspense></div>
      </div> : <LoadingState />}
  </ViewerFrame>;
}

export function PaymentDocumentViewerPage() {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const payment = readDocumentId(useParams().paymentId);
  const [search] = useSearchParams();
  const requestedLanguage = search.get("lang");
  const requestedLayout = search.get("layout");
  const layout = requestedLayout === "thermal" || requestedLayout === "duplicate" ? requestedLayout : undefined;
  const documentLanguage = requestedLanguage === "kk" || requestedLanguage === "ru" ? requestedLanguage : language;
  const query = useQuery({ queryKey: ["payment-document-viewer", user?.id, business?.id, payment, documentLanguage, layout],
    enabled: !!payment && !!business, retry: false, gcTime: 0,
    queryFn: ({ signal }) => paymentsApi.document(business!.id, payment!, documentLanguage, signal, layout) });
  const title = payment ? `${t("payments.title")} № ${payment}` : t("payments.title");
  return <ViewerFrame title={title} fallback="/app/payments">
    {!payment || medicalRoleDenied(query.error) ? <ForbiddenState /> : query.error ?
      <ErrorState error={query.error} inFlow onReadRetry={() => query.refetch()} /> : query.data ?
      <div className="space-y-3">
        <div className="flex flex-wrap items-start gap-2">
          {business && <NativePdfButton load={signal => paymentsApi.document(business.id, payment, documentLanguage, signal, layout)} />}
          <Button size="lg" variant="secondary" onClick={() => saveReportFile(query.data, `payment-${payment}.pdf`)}>{t("medical.documents.downloadPdf")}</Button>
        </div>
        <div className="flex h-[76dvh] min-w-0"><Suspense fallback={<LoadingState />}>
          <PdfPreview reader blob={query.data} name={title} onRetry={() => void query.refetch()} />
        </Suspense></div>
      </div> : <LoadingState />}
  </ViewerFrame>;
}
