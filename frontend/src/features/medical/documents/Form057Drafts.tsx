import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listMedicalForm057, openMedicalForm057, type Form057Draft } from "../../../api/medicalForm057";
import { Button } from "../../../components/ui/Button";
import { calendarText } from "../../../components/ui/calendarText";
import { Modal } from "../../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

const PdfPreview = lazy(() => import("../files/MedicalPdfPreview"));

export const form057DraftsKey = (userId: number | undefined, businessId: number) => ["medical-form-057-drafts", userId, businessId];

export function Form057Drafts({ userId, businessId, timezone }: { userId?: number; businessId: number; timezone: string }) {
  const { t, language } = useI18n();
  const [cursors, setCursors] = useState<number[]>([]);
  const [selected, setSelected] = useState<Form057Draft | null>(null);
  const history = useQuery({
    queryKey: [...form057DraftsKey(userId, businessId), cursors.at(-1)], retry: false, gcTime: 0,
    queryFn: ({ signal }) => listMedicalForm057(businessId, cursors.at(-1), signal),
  });
  const pdf = useQuery({
    queryKey: ["medical-form-057-pdf", userId, businessId, selected?.id], retry: false, gcTime: 0,
    enabled: selected !== null && !history.isError,
    queryFn: ({ signal }) => openMedicalForm057(businessId, selected!.id, signal),
  });

  return <section className="space-y-3 border-t border-platforma-border pt-4" aria-labelledby="form-057-drafts-title">
    <h2 id="form-057-drafts-title" className="font-semibold">{t("medical.registry.form057Drafts")}</h2>
    {history.isPending ? <LoadingState /> : history.isError ? <ErrorState error={history.error}
      onReadRetry={() => history.refetch({ cancelRefetch: false })} retrying={history.isFetching} /> : <>
      {history.data.results.length ? <ul className="divide-y divide-platforma-border">
        {history.data.results.map(draft => <li key={draft.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="min-w-0 break-words text-sm">
            <p className="font-semibold">{draft.doctor_name}</p>
            <p>{calendarText(draft.date_from)} – {calendarText(draft.date_to)} · {draft.branch_names.join(", ")}</p>
            <p className="text-xs text-platforma-muted">{formatDateTime(draft.created_at, timezone, true, localeByLanguage[language])}</p>
          </div>
          <Button type="button" variant="secondary" onClick={() => setSelected(draft)}>{t("medical.registry.form057OpenPdf")}</Button>
        </li>)}
      </ul> : <p className="text-sm text-platforma-muted">{t("medical.registry.form057NoDrafts")}</p>}
      {(cursors.length > 0 || history.data.next_before !== null) && <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={!cursors.length}
          onClick={() => setCursors(cursors.slice(0, -1))}>{t("pagination.previous")}</Button>
        <Button type="button" variant="secondary" disabled={history.data.next_before === null}
          onClick={() => setCursors([...cursors, history.data.next_before!])}>{t("pagination.next")}</Button>
      </div>}
    </>}
    {selected && !history.isError && <Modal open title={t("medical.registry.form057DraftPdf")} size="xl" onClose={() => setSelected(null)}>
      {pdf.isError ? <ErrorState error={pdf.error} onReadRetry={() => pdf.refetch({ cancelRefetch: false })} retrying={pdf.isFetching} />
        : pdf.data ? <Suspense fallback={<LoadingState />}><PdfPreview blob={pdf.data}
          name={t("medical.registry.form057DraftPdf")} onRetry={() => void pdf.refetch({ cancelRefetch: false })} /></Suspense>
          : <LoadingState />}
    </Modal>}
  </section>;
}
