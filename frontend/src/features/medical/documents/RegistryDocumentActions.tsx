import { CalendarDays, FileDown, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { saveReportFile } from "../../../api/analyticsExports";
import { getApiErrorMessage } from "../../../api/client";
import { medicalDocumentArtifactsApi as artifacts } from "../../../api/medicalDocumentArtifacts";
import type { DocumentRegistryRow } from "../../../api/medicalDocuments";
import { Button } from "../../../components/ui/Button";
import { useI18n } from "../../../lib/i18n";
import { NativePdfButton } from "./NativePdfButton";

export function RegistryDocumentActions({ row, showAppointment = true, booking }: { booking?: boolean; row: DocumentRegistryRow; showAppointment?: boolean }) {
  const { t, language } = useI18n();
  const [wordPending, setWordPending] = useState(false);
  const [wordError, setWordError] = useState("");
  const wordRequest = useRef<AbortController | null>(null);
  useEffect(() => () => wordRequest.current?.abort(), []);

  async function downloadWord() {
    if (wordRequest.current) return;
    const request = new AbortController();
    const { signal } = request;
    wordRequest.current = request;
    setWordPending(true);
    setWordError("");
    try {
      const prepared = await artifacts.prepareDocx(row.scope, row.version_id, language, signal);
      if (signal.aborted) return;
      if (prepared.scan_status !== "clean") {
        setWordError(t(`medical.files.${prepared.scan_status}`));
        return;
      }
      const file = await artifacts.downloadDocx(row.scope, row.version_id, language, signal);
      if (!signal.aborted) saveReportFile(file, `document-${row.document_id}-v${row.revision}.docx`);
    } catch (cause) {
      if (!signal.aborted) setWordError(getApiErrorMessage(cause));
    } finally {
      wordRequest.current = null;
      if (!signal.aborted) setWordPending(false);
    }
  }

  return <div className="col-span-2 min-w-0 lg:col-span-1">
    <div className="flex flex-wrap items-start gap-1 lg:justify-end">
      {row.exports?.pdf && <NativePdfButton icon bookingDownload={booking ? `document-${row.document_id}-v${row.revision}.pdf` : undefined} load={async signal => {
        if (row.state === "finalized") {
          return artifacts.exportSigned(row.scope, row.version_id, language, "download", signal);
        }
        const prepared = await artifacts.prepare(row.scope, row.version_id, language, signal);
        if (prepared.scan_status !== "clean") return;
        return artifacts.export(row.scope, row.version_id, language, "download", signal);
      }} />}
      {row.exports?.docx && <Button type="button" variant="icon" size="icon" className="h-11 w-11 shrink-0"
        aria-label={t("medical.documents.downloadDocx")} title={t("medical.documents.downloadDocx")}
        disabled={wordPending} aria-busy={wordPending} onClick={() => void downloadWord()}>
        {wordPending ? <LoaderCircle size={17} className="motion-safe:animate-spin" aria-hidden /> : <FileDown size={17} aria-hidden />}
      </Button>}
      {showAppointment && <Link to={`/app/appointments/${row.appointment_id}?tab=documents`}
        className="platforma-focus-ring inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-platforma-control bg-surface-card text-platforma-subtle hover:bg-surface-hover"
        title={t("plans.openAppointment")} aria-label={t("plans.openAppointment")}>
        <CalendarDays size={17} aria-hidden />
      </Link>}
    </div>
    {wordError && <p className="mt-1 break-words text-sm" role="alert">{wordError}</p>}
  </div>;
}
