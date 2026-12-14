import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { medicalDocumentArtifactsApi } from "../../../api/medicalDocumentArtifacts";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { openDocumentPrintWindow } from "./documentPrint";

type Props = { businessId: number; branchId: number; clientId: number; appointmentId?: number };

export function ReadyForPrint(props: Props) {
  const { user } = useAuth();
  const access = user?.capabilities?.[String(props.businessId)]?.medical_workspace;
  if (!access?.print_ready) return null;
  return <PrintList {...props} key={[user?.id, props.businessId, props.branchId, props.clientId, props.appointmentId].join(":")} />;
}

function PrintList({ businessId, branchId, clientId, appointmentId }: Props) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [page, setPage] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  const popup = useRef<ReturnType<typeof openDocumentPrintWindow>>(null);
  useEffect(() => () => { request.current?.abort(); popup.current?.close(); }, []);
  const query = useQuery({
    queryKey: ["ready-prints", user?.id, businessId, branchId, clientId, appointmentId, page.at(-1)],
    retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalDocumentArtifactsApi.readyPrints({ business_id: businessId,
      branch_id: branchId, client_id: clientId, appointment_id: appointmentId, before_id: page.at(-1) }, signal),
  });
  if (query.isPending) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} onReadRetry={() => query.refetch()} />;
  if (!query.data.results.length && !page.length) return <p className="text-sm text-platforma-subtle">{t("medical.documents.noReady")}</p>;
  const next = query.data.next_before_id;
  return <section className="space-y-3" data-testid="ready-prints">
    <h3 className="font-medium">{t("medical.documents.ready")}</h3>
    {query.data.results.map(row => <div key={row.version_id} className="flex flex-wrap items-center justify-between gap-2">
      <div><p>{row.title}</p><p className="text-sm text-platforma-subtle">{formatDateTime(row.created_at, undefined, true, language)}</p></div>
      <Button type="button" variant="secondary" disabled={busy} onClick={async () => {
        if (busy) return;
        setFailure(undefined);
        popup.current?.close();
        const windowRef = openDocumentPrintWindow(row.title, t("common.loading"));
        if (!windowRef) { setFailure(new Error(t("medical.documents.popupBlocked"))); return; }
        popup.current = windowRef;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        try {
          const pdf = await medicalDocumentArtifactsApi.exportSigned({ business_id: businessId, patient_id: row.patient_id,
            appointment_id: row.appointment_id }, row.version_id, language, "print", controller.signal);
          if (!controller.signal.aborted) await windowRef.render(pdf, controller.signal, t("medical.documents.print"));
        } catch (error) {
          windowRef.close();
          if (!controller.signal.aborted) { setFailure(error); void query.refetch(); }
        } finally { if (!controller.signal.aborted) setBusy(false); }
      }}>{t("medical.documents.print")}</Button>
    </div>)}
    {failure != null && <ErrorState error={failure} />}
    {page.length > 0 && <Button type="button" variant="secondary" onClick={() => setPage(page.slice(0, -1))}>{t("pagination.previous")}</Button>}
    {next != null && <Button type="button" variant="secondary" onClick={() => setPage([...page, next])}>{t("pagination.next")}</Button>}
  </section>;
}
