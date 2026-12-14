import { PatientSignatureStatus, signatureFor } from "./PatientSignatureStatus";
import { useQuery } from "@tanstack/react-query";
import { FileText, RefreshCw } from "lucide-react";
import { createContext, lazy, Suspense, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { medicalDocumentsApi, type DocumentRegistryRow, type DocumentRow } from "../../../api/medicalDocuments";
import { useI18n } from "../../../lib/i18n";

const Actions = lazy(() => import("./RegistryDocumentActions").then(module => ({ default: module.RegistryDocumentActions })));

export const BookingDocumentScope = createContext<{
  businessId: number; userId?: number; clientId?: number; timezone: string; disabled: boolean;
  readOnlyCatalog?: ReactNode; actionTarget?: HTMLDivElement | null;
} | undefined>(undefined);

export function ReadOnlyBookingCatalog() {
  const { t } = useI18n();
  const scope = useContext(BookingDocumentScope);
  return scope?.readOnlyCatalog ?? <small role="status">{t("medical.booking.templatesUnavailable")}</small>;
}

export function BookingDocumentRefresh({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const { t } = useI18n();
  const target = useContext(BookingDocumentScope)?.actionTarget;
  const label = t("medical.booking.refreshDocuments");
  const button = <button type="button" className="bd-refresh platforma-focus-ring" title={label} aria-label={label}
    disabled={disabled} onClick={onClick}><RefreshCw size={16} aria-hidden /></button>;
  return target ? createPortal(button, target) : button;
}

// The clinical list grants read access only. Export controls require a matching registry version.
export function useBookingExports(appointmentId: number | undefined, rows: DocumentRow[]) {
  const scope = useContext(BookingDocumentScope);
  const { businessId, userId, clientId } = scope ?? {};
  const registry = useQuery({
    queryKey: ["booking-current-exports", businessId, userId, clientId, appointmentId, rows.map(row => [row.version_id, row.state])],
    enabled: !!(appointmentId && userId && clientId && businessId && rows.length), retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const result: DocumentRegistryRow[] = [];
      let remaining = rows.map(row => row.version_id);
      // Jump to the next loaded clinical version instead of scanning unrelated visits.
      while (remaining.length) {
        const newest = Math.max(...remaining);
        const page = await medicalDocumentsApi.registryList({
          business_id: businessId!, client_id: clientId!,
          limit: Math.min(40, newest - Math.min(...remaining) + 1), before_id: newest + 1,
        }, signal);
        result.push(...page.results.filter(item => item.appointment_id === appointmentId && remaining.includes(item.version_id)));
        const cursor = page.next_before_id;
        if (!cursor || cursor > newest) break;
        remaining = remaining.filter(version => version < cursor);
      }
      return result;
    },
  });
  return registry.error ? undefined : registry.data;
}

export function BookingDocumentRow({ row, appointmentId, timezone, disabled, registry, children }: {
  row: DocumentRegistryRow | DocumentRow; appointmentId: number; timezone?: string; disabled?: boolean;
  registry?: DocumentRegistryRow; children: ReactNode;
}) {
  const { language, t } = useI18n();
  const scope = useContext(BookingDocumentScope);
  const date = new Intl.DateTimeFormat(language, { timeZone: timezone ?? scope?.timezone, day: "2-digit", month: "2-digit", year: "numeric" });
  const state = row.state === "finalized" ? "medical.signing.finalized"
    : row.state === "reviewed" ? "medical.documents.reviewed" : row.state === "ready_for_review" ? "medical.documents.readyForReview"
    : row.state === "draft" ? "medical.clinical.state.draft" : "medical.documents.recorded";
  const actions = registry && registry.version_id === row.version_id && registry.document_id === row.document_id &&
    registry.appointment_id === appointmentId && registry.state === row.state && !disabled && !scope?.disabled;
  return <div className="bd-item">
    <FileText size={18} aria-hidden />
    <div className="bd-meta">
      {children}
      <PatientSignatureStatus signature={signatureFor(row)} />
      <small>№{appointmentId} / <time dateTime={row.created_at}>{date.format(new Date(row.created_at))}</time> / {t("medical.templates.version", { revision: row.revision })}</small>
    </div>
    <div className="bd-actions">
      <span className="bd-status" data-final={row.state === "finalized"}>{t(state)}</span>
      {actions && (registry.exports?.pdf || registry.exports?.docx) &&
        <Suspense fallback={null}><Actions row={registry} showAppointment={false} booking /></Suspense>}
    </div>
  </div>;
}
