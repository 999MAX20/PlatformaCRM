import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import { medicalSigningApi } from "../../../api/medicalSigning";
import { medicalDocumentArtifactsApi } from "../../../api/medicalDocumentArtifacts";
import type { DocumentReadScope } from "../../../api/medicalDocuments";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { openDocumentPrintWindow } from "./documentPrint";
import { NativePdfButton } from "./NativePdfButton";
const PdfPreview = lazy(() => import("../files/MedicalPdfPreview"));

export function SigningPdf({ scope, versionId, artifactId, canExport, onDenied, autoPreview }: {
  canExport: boolean; autoPreview?: boolean;
  scope: DocumentReadScope; versionId: number; artifactId: number; onDenied: (cause: unknown) => void;
}) {
  const { t, language } = useI18n();
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const [lastAction, setLastAction] = useState<"preview" | "download" | "print">("preview");
  const request = useRef<AbortController | null>(null);
  const printWindow = useRef<ReturnType<typeof openDocumentPrintWindow>>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => () => { request.current?.abort(); printWindow.current?.close(); }, []);
  function close() {
    request.current?.abort(); setBlob(null); setError(null); setPending(false);
    printWindow.current?.close(); printWindow.current = null;
    requestAnimationFrame(() => trigger.current?.focus());
  }
  async function show(action: "preview" | "download" | "print" = "preview") {
    if (pending || (action !== "preview" && !canExport)) return;
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    printWindow.current?.close(); printWindow.current = null;
    setPending(true); setError(null); setLastAction(action);
    try {
      if (action === "print") {
        printWindow.current = openDocumentPrintWindow(t("medical.signing.preview"), t("common.loading"));
        if (!printWindow.current) throw new Error(t("medical.documents.popupBlocked"));
      }
      const result = action === "preview" ? await medicalSigningApi.pdf(scope, versionId, artifactId, controller.signal)
        : await medicalDocumentArtifactsApi.exportSigned(scope, versionId, language, action, controller.signal);
      if (controller.signal.aborted) return;
      if (action === "preview") setBlob(result);
      else if (action === "print") await printWindow.current?.render(result, controller.signal, t("medical.documents.print"));
      else {
        const url = URL.createObjectURL(result);
        const link = document.createElement("a");
        link.href = url; link.download = `signed-document-${versionId}.pdf`; link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (cause) {
      printWindow.current?.close(); printWindow.current = null;
      if (!controller.signal.aborted) {
        if (medicalRoleDenied(cause) && !autoPreview) { close(); onDenied(cause); } else setError(cause);
      }
    } finally { if (!controller.signal.aborted) setPending(false); }
  }
  const previewOnOpen = useEffectEvent(() => void show());
  useEffect(() => { if (autoPreview) previewOnOpen(); }, [autoPreview, versionId, artifactId]);
  return <div className="min-w-0 space-y-3" data-testid="signing-pdf">
    <div className="flex flex-wrap gap-2">
      {!autoPreview && <Button ref={trigger} type="button" size="lg" variant="secondary" disabled={pending} onClick={() => void show()}>{t("medical.signing.preview")}</Button>}
      {canExport ? <>
        <NativePdfButton load={signal => medicalDocumentArtifactsApi.exportSigned(scope, versionId, language, "download", signal)} />
        <Button type="button" size="lg" variant="secondary" disabled={pending} onClick={() => void show("download")}>{t("medical.documents.downloadPdf")}</Button>
        <Button type="button" size="lg" variant="secondary" disabled={pending} onClick={() => void show("print")}>{t("medical.documents.print")}</Button>
      </> : null}
      {!autoPreview && (blob || error || pending) ? <Button type="button" size="lg" variant="secondary" onClick={close}>{t("common.close")}</Button> : null}
    </div>
    {pending ? <LoadingState /> : null}
    {error ? <ErrorState message={getApiErrorMessage(error)} action={<Button type="button" size="lg" onClick={() => void show(lastAction)}>{t("common.retry")}</Button>} /> : null}
    {blob ? <Suspense fallback={<LoadingState />}>{autoPreview ?
      <div className="flex h-[76dvh] min-w-0"><PdfPreview reader blob={blob} name={t("medical.signing.preview")} onRetry={() => void show()} /></div>
      : <PdfPreview blob={blob} name={t("medical.signing.preview")} onRetry={() => void show()} />}</Suspense> : null}
  </div>;
}
