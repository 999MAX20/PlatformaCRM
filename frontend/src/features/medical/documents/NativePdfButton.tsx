import { useEffect, useRef, useState } from "react";
import { Download, FileDown, FileText, LoaderCircle } from "lucide-react";
import { saveReportFile } from "../../../api/analyticsExports";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { useI18n } from "../../../lib/i18n";

export function NativePdfButton({ load, onOpened, variant = "secondary", icon = false, bookingDownload }: {
  load: (signal: AbortSignal) => Promise<Blob | undefined>;
  onOpened?: () => void;
  variant?: "secondary" | "ghost";
  icon?: boolean;
  bookingDownload?: string;
}) {
  const { t } = useI18n();
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);

  async function open(download?: string) {
    if (request.current) return;
    setError("");
    // Reserve a tab during the click so async authorization does not trigger the popup blocker.
    const tab = download ? null : window.open("", "_blank");
    if (!tab && !download) {
      setError(t("medical.documents.nativePdfBlocked"));
      return;
    }
    if (tab) {
      tab.opener = null;
      tab.document.title = t("common.loading");
      tab.document.body.textContent = t("common.loading");
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    let navigated = false;
    try {
      const pdf = await load(controller.signal);
      if (controller.signal.aborted || tab?.closed) return;
      if (!pdf || pdf.type !== "application/pdf" || !pdf.size) {
        setError(t("medical.documents.nativePdfUnavailable"));
        return;
      }
      if (download) {
        saveReportFile(pdf, download);
        return;
      }
      if (!tab) return;
      const url = URL.createObjectURL(pdf);
      try {
        tab.location.replace(url);
        navigated = true;
      } catch (cause) {
        URL.revokeObjectURL(url);
        throw cause;
      }
      // Keep the PDF address alive while the viewer can reload or save the document.
      const release = window.setInterval(() => {
        if (!tab.closed) return;
        URL.revokeObjectURL(url);
        window.clearInterval(release);
      }, 5000);
      onOpened?.();
      return;
    } catch (cause) {
      if (!controller.signal.aborted) setError(getApiErrorMessage(cause));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
      if (!navigated && tab && !tab.closed) tab.close();
    }
  }

  const label = t("medical.documents.nativePdf");
  return <div className="min-w-0">
    {bookingDownload ? <div className="bd-pdf">
      <button type="button" className="bd-button" aria-label={label} title={label} disabled={pending} aria-busy={pending} onClick={() => void open()}>
        {pending ? <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden /> : <FileDown size={16} aria-hidden />} PDF
      </button>
      <button type="button" className="bd-download" disabled={pending} aria-label={t("medical.booking.docs.download")}
        title={t("medical.booking.docs.download")} onClick={() => void open(bookingDownload)}><Download size={17} aria-hidden /></button>
    </div> : <Button type="button" size={icon ? "icon" : "lg"} variant={icon ? "icon" : variant}
      className={icon ? "h-11 w-11 shrink-0" : undefined} disabled={pending} aria-busy={pending}
      aria-label={label} title={icon ? label : undefined} onClick={() => void open()}>
      {icon ? pending ? <LoaderCircle size={17} className="motion-safe:animate-spin" aria-hidden /> :
        <FileText size={17} aria-hidden /> : label}
    </Button>}
    {error && <p className="mt-1 break-words text-sm" role="alert">{error}</p>}
  </div>;
}
