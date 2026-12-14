import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { useParams } from "react-router";
import { apiClient } from "../../../api/client";
import { normalizeAppError } from "../../../api/appError";
import { paymentsApi } from "../../../api/payments";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { todayInTimeZone } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { ViewerFrame } from "./DocumentViewerPage";
import { NativePdfButton } from "./NativePdfButton";
import { readDocumentId } from "./documentViewerRoute";

const PdfPreview = lazy(() => import("../files/MedicalPdfPreview"));
const titles = {
  chart: "medical.booking.printChart",
  "initial-exam": "medical.booking.printInitialExam",
  "preliminary-receipt": "medical.booking.preliminaryReceipt",
  reconciliation: "medical.booking.reconciliation",
} as const;

export default function BookingPrintablePage() {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const { sourceId, kind } = useParams();
  const source = readDocumentId(sourceId);
  if (!source || !kind || !Object.prototype.hasOwnProperty.call(titles, kind)) {
    return <ViewerFrame title={t("medical.documents.title")} fallback="/app/appointments"><ForbiddenState /></ViewerFrame>;
  }
  if (!business) return <LoadingState />;
  return <BookingPrintable key={`${business.id}:${user?.id}:${kind}:${source}`}
    kind={kind as keyof typeof titles} source={source} businessId={business.id} userId={user?.id}
    today={todayInTimeZone(business.timezone)} initialLanguage={language} />;
}

function BookingPrintable({ kind, source, businessId, userId, today, initialLanguage }: {
  kind: keyof typeof titles; source: number; businessId: number; userId?: number; today: string; initialLanguage: string;
}) {
  const { t } = useI18n();
  const title = t(titles[kind]);
  const [language, setLanguage] = useState(initialLanguage);
  const [period, setPeriod] = useState({ start: `${today.slice(0, 7)}-01`, end: today });
  const [input, setInput] = useState(period);
  const [periodError, setPeriodError] = useState(false);

  async function load(signal: AbortSignal) {
    if (kind === "reconciliation") return paymentsApi.patientReconciliation(businessId, source, period.start, period.end, language, signal);
    if (kind === "preliminary-receipt") return paymentsApi.preliminaryReceipt(businessId, source, language, signal);
    return (await apiClient.post<Blob>("/api/medical/encounters/booking-printable/", {
      business_id: businessId, appointment_id: source, language, kind,
    }, { responseType: "blob", signal })).data;
  }
  const query = useQuery({
    queryKey: ["booking-printable", userId, businessId, kind, source, language, period],
    queryFn: ({ signal }) => load(signal), retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const status = normalizeAppError(query.error).status;
  return <ViewerFrame title={title} fallback="/app/appointments">
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      const days = (Date.parse(input.end) - Date.parse(input.start)) / 86_400_000;
      const valid = Number.isFinite(days) && days >= 0 && days <= 365 && input.end <= today;
      setPeriodError(!valid);
      if (valid) setPeriod(input);
    }}>
      <Select label={t("medical.templates.language")} value={language} onChange={event => setLanguage(event.target.value)}
        options={["ru", "kk", "en"].map(value => ({ value, label: t(`language.${value}`) }))} />
      {kind === "reconciliation" && <>
        <Input type="date" label={t("medical.booking.reconciliationStart")} value={input.start} max={today} required
          onChange={event => setInput({ ...input, start: event.target.value })} />
        <Input type="date" label={t("medical.booking.reconciliationEnd")} value={input.end} max={today} required
          onChange={event => setInput({ ...input, end: event.target.value })} />
        <Button type="submit">{t("medical.registry.apply")}</Button>
      </>}
    </form>
    {periodError && <p role="alert" className="text-sm text-platforma-subtle">{t("medical.booking.reconciliationPeriodError")}</p>}
    {status === 401 || status === 403 ? <ForbiddenState />
      : status === 404 ? <p className="text-sm text-platforma-subtle" role="status">{t("medical.booking.printableUnavailable")}</p>
      : query.error ? <ErrorState error={query.error} inFlow onReadRetry={() => query.refetch()} />
      : query.data ? <div className="space-y-3" data-testid="booking-printable-pdf">
        <NativePdfButton load={load} />
        <div className="flex h-[74dvh] min-w-0"><Suspense fallback={<LoadingState />}>
          <PdfPreview reader blob={query.data} name={title} onRetry={() => void query.refetch()} />
        </Suspense></div>
      </div> : <LoadingState />}
  </ViewerFrame>;
}
