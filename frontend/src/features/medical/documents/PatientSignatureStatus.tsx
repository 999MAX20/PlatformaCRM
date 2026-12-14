import type { DocumentRow, PatientSignature } from "../../../api/medicalDocuments";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

type Row = Pick<DocumentRow, "egov_state" | "patient_signature">;

export function signatureFor(row: Row): PatientSignature | null {
  return row.patient_signature ?? (row.egov_state ? { method: "egov", state: row.egov_state, signed_at: null } : null);
}

export function waitingForSignature(row: Row) {
  const signature = signatureFor(row);
  return !!signature && ["invited", "starting", "pending", "cancelling"].includes(signature.state);
}

export function registryRefreshInterval(page?: { signature_enabled?: boolean; results: (Row & { state: string })[] }) {
  if (page?.results.some(waitingForSignature)) return 5000;
  return page?.signature_enabled && page.results.some(row => row.state === "reviewed" && !row.patient_signature)
    ? 15000 : false;
}

export function PatientSignatureStatus({ signature, showTime = false }: {
  signature?: PatientSignature | null; showTime?: boolean;
}) {
  const { language, t } = useI18n();
  if (!signature) return null;
  const { state, method, signed_at: date } = signature;
  return <span role="status" data-testid="patient-signature-status" data-method={method} data-state={state}
    className="block min-w-0 whitespace-normal break-words text-sm">
    <span className={state === "signed" ? "font-medium text-platforma-primary" : "text-platforma-text"}>
      {t(state === "signed" ? "medical.egov.state.signed" : state === "pending" ? "medical.egov.state.invited" : `medical.signature.${state}`)}
    </span>
    <span className="block text-platforma-subtle">{method === "sms" ? "SMS" : t("medical.egov.title")} · {t("medical.sms.pilot")}</span>
    {showTime && date ? <time className="block text-platforma-subtle" dateTime={date}>
      {formatDateTime(date, undefined, true, localeByLanguage[language])}
    </time> : null}
  </span>;
}
