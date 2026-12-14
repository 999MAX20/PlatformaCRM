import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { medicalDocumentArtifactsApi as api, type DocumentArtifact, type DocumentArtifactScope } from "../../../api/medicalDocumentArtifacts";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { openDocumentPrintWindow } from "./documentPrint";
import { DocumentExportHistory } from "./DocumentExportHistory";
import { NativePdfButton } from "./NativePdfButton";

const PdfPreview = lazy(() => import("../files/MedicalPdfPreview"));

type DocumentPdfProps = {
  scope: DocumentArtifactScope; versionId: number; title: string; onDenied: (cause: unknown) => void;
  compact?: boolean; pdfLanguage?: "ru"; allowPrintWithoutExport?: boolean; autoPreview?: boolean;
};

export function DocumentPdf(props: DocumentPdfProps) {
  const { language: interfaceLanguage } = useI18n();
  const language = props.pdfLanguage ?? interfaceLanguage;
  const { scope, versionId } = props;
  const identity = JSON.stringify([scope.business_id, scope.patient_id, scope.appointment_id,
    scope.participation_id, scope.correction_access_id, scope.head_branch_id, versionId, language]);
  return <DocumentPdfContent key={identity} {...props} />;
}

function DocumentPdfContent({ scope, versionId, title, onDenied, compact, pdfLanguage, allowPrintWithoutExport, autoPreview }: DocumentPdfProps) {
  const { t, language: interfaceLanguage } = useI18n();
  const language = pdfLanguage ?? interfaceLanguage;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [status, setStatus] = useState<DocumentArtifact["scan_status"] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [permissions, setPermissions] = useState<DocumentArtifact | null>(null);
  const canExport = !!permissions?.can_export;
  const canPrint = canExport || !!(allowPrintWithoutExport && permissions?.can_print);
  const canDocx = !!permissions?.can_docx;
  const [docxStatus, setDocxStatus] = useState<DocumentArtifact["scan_status"] | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [failedAction, setFailedAction] = useState<"preview" | "download" | "print" | "docx">("preview");
  const printWindow = useRef<ReturnType<typeof openDocumentPrintWindow>>(null);
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => () => { request.current?.abort(); printWindow.current?.close(); }, []);
  const close = useCallback(() => {
    request.current?.abort(); printWindow.current?.close(); printWindow.current = null;
    setOpen(false); setPending(false); setBlob(null); setError(null); setStatus(null); setPermissions(null);
    setDocxStatus(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }, []);
  const show = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setOpen(true); setPending(true); setError(null); setBlob(null); setStatus(null);
    setFailedAction("preview"); setPermissions(null); setDocxStatus(null);
    try {
      const result = await api.prepare(scope, versionId, language, controller.signal);
      if (controller.signal.aborted) return;
      setStatus(result.scan_status);
      setPermissions(result);
      if (result.scan_status === "clean") {
        const value = await api.preview(scope, versionId, language, controller.signal);
        if (!controller.signal.aborted) setBlob(value);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (medicalRoleDenied(cause) && !autoPreview) { close(); onDenied(cause); }
        else if (axios.isAxiosError(cause) && cause.response?.status === 423) setStatus("pending");
        else setError(cause);
      }
    } finally { if (!controller.signal.aborted) setPending(false); }
  }, [autoPreview, close, language, onDenied, scope, versionId]);
  useEffect(() => { if (autoPreview) void show(); }, [autoPreview, show]);
  async function exportPdf(purpose: "download" | "print" | "docx") {
    if (pending || (purpose === "print" ? !canPrint : !canExport) || purpose === "docx" && !canDocx) return;
    request.current?.abort(); printWindow.current?.close(); printWindow.current = null;
    const controller = new AbortController(); request.current = controller;
    setPending(true); setError(null); setFailedAction(purpose);
    try {
      if (purpose === "print") {
        printWindow.current = openDocumentPrintWindow(title, t("common.loading"));
        if (!printWindow.current) throw new Error(t("medical.documents.popupBlocked"));
      }
      if (purpose === "docx") {
        const prepared = await api.prepareDocx(scope, versionId, language, controller.signal);
        if (controller.signal.aborted) return;
        setDocxStatus(prepared.scan_status);
        if (prepared.scan_status !== "clean") return;
      }
      const file = purpose === "docx" ? await api.downloadDocx(scope, versionId, language, controller.signal)
        : await api.export(scope, versionId, language, purpose, controller.signal);
      if (controller.signal.aborted) return;
      setHistoryRefresh(value => value + 1);
      if (purpose === "print") await printWindow.current?.render(file, controller.signal, t("medical.documents.print"));
      else {
        const url = URL.createObjectURL(file);
        const link = document.createElement("a"); link.href = url; link.download = `document-${versionId}.${purpose === "docx" ? "docx" : "pdf"}`; link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (cause) {
      printWindow.current?.close(); printWindow.current = null;
      if (!controller.signal.aborted) {
        if (medicalRoleDenied(cause)) { close(); onDenied(cause); }
        else if (axios.isAxiosError(cause) && cause.response?.status === 423) {
          if (purpose === "docx") setDocxStatus("pending"); else { setBlob(null); setStatus("pending"); }
        }
        else if (purpose === "docx" && axios.isAxiosError(cause) && cause.response?.status === 409) {
          setPermissions(value => value && { ...value, can_docx: false });
          setDocxStatus(null); setFailedAction("preview"); setError(cause);
        }
        else setError(cause);
      }
    } finally { if (!controller.signal.aborted) setPending(false); }
  }
  return <section className="min-w-0 space-y-3" data-testid="medical-document-pdf">
    <div className="flex flex-wrap gap-2">
      {!autoPreview && <Button ref={trigger} type="button" size="lg" variant="secondary" disabled={pending} onClick={() => void show()}>{t("medical.documents.pdfPreview")}</Button>}
      {open && canExport && status === "clean" && <NativePdfButton
        load={signal => api.export(scope, versionId, language, "download", signal)}
        onOpened={() => setHistoryRefresh(value => value + 1)} />}
      {open && canExport && status === "clean" ?
        <Button type="button" size="lg" variant="secondary" disabled={pending} onClick={() => void exportPdf("download")}>{t("medical.documents.downloadPdf")}</Button>
      : null}
      {open && canPrint && status === "clean" ?
        <Button type="button" size="lg" variant="secondary" disabled={pending} onClick={() => void exportPdf("print")}>{t("medical.documents.print")}</Button>
      : null}
      {open && canDocx ? <Button type="button" size="lg" variant="secondary" disabled={pending}
        onClick={() => void exportPdf("docx")}>{t("medical.documents.downloadDocx")}</Button> : null}
      {open && !autoPreview ? <Button type="button" size="lg" variant="secondary" onClick={close}>{t("common.close")}</Button> : null}
    </div>
    {open && pending ? <LoadingState /> : null}
    {open && docxStatus && docxStatus !== "clean" && !pending && !error ? <div className="space-y-2" role="status">
      <p className="text-sm">DOCX: {t(`medical.files.${docxStatus}`)}</p>
      <Button type="button" size="lg" variant="secondary" onClick={() => void exportPdf("docx")}>{t("common.retry")}</Button>
    </div> : null}
    {open && error ? <ErrorState error={error} message={error instanceof Error && error.message === t("medical.documents.popupBlocked") ? error.message : getApiErrorMessage(error)} action={<Button type="button" size="lg" variant="secondary" onClick={() => void (failedAction === "preview" ? show() : exportPdf(failedAction))}>{t("common.retry")}</Button>} /> : null}
    {open && !pending && !error && status && status !== "clean" ? <div className="space-y-2" role="status">
      <p className="text-sm">PDF: {t(`medical.files.${status}`)}</p>
      <Button type="button" size="lg" variant="secondary" onClick={() => void show()}>{t("common.retry")}</Button>
    </div> : null}
    {!autoPreview && (!compact || open) && <DocumentExportHistory scope={scope} versionId={versionId} refresh={historyRefresh} onDenied={onDenied} />}
    {open && blob ? <Suspense fallback={<LoadingState />}>{autoPreview ?
      <div className="flex h-[76dvh] min-w-0"><PdfPreview reader blob={blob} name={title} onRetry={() => void show()} /></div>
      : <PdfPreview blob={blob} name={title} onRetry={() => void show()} />}</Suspense> : null}
    {autoPreview && open && <DocumentExportHistory scope={scope} versionId={versionId} refresh={historyRefresh} onDenied={onDenied} />}
  </section>;
}
